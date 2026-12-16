"""Sierra Chart e qualsiasi server DTC (Data and Trading Communications Protocol, aperto e documentato).
Collega Kairos al server DTC di Sierra Chart: dati Denali/Teton/Rithmic/CQG di Sierra, book, trade e ordini.
Codifica JSON, un messaggio per volta terminato da un byte zero."""
from __future__ import annotations

import asyncio
import json
import struct
import time

from .base import Connector, OrderError
from .model import Account, Contract, front_months, make_contract, split_symbol

OT = {"market": 1, "limit": 2, "stop": 3, "stoplimit": 4, "mit": 5}
OT_BACK = {v: k for k, v in OT.items()}
ST = {1: "pending", 2: "pending", 3: "pending", 4: "working", 5: "working", 6: "working", 7: "filled", 8: "cancelled", 9: "rejected", 10: "partial"}
TIF = {"day": 1, "gtc": 2, "ioc": 4, "fok": 6}


class _Link:
    """Connessione DTC: richiesta di codifica JSON in binario, poi messaggi JSON terminati da \\0."""

    def __init__(self, host: str, port: int):
        self.host, self.port = host, port
        self.r: asyncio.StreamReader | None = None
        self.w: asyncio.StreamWriter | None = None

    async def open(self) -> None:
        self.r, self.w = await asyncio.wait_for(asyncio.open_connection(self.host, self.port), timeout=10)
        # ENCODING_REQUEST binario: Size, Type=6, ProtocolVersion=8, Encoding=2 (JSON), "DTC\0"
        self.w.write(struct.pack("<HHii4s", 16, 6, 8, 2, b"DTC\x00"))
        await self.w.drain()
        head = await asyncio.wait_for(self.r.readexactly(4), timeout=10)
        size, typ = struct.unpack("<HH", head)
        if typ != 7:
            # il server puo' gia' rispondere in JSON se e' impostato cosi'
            rest = await self.r.readuntil(b"\x00")
            msg = json.loads((head + rest)[:-1].decode(errors="ignore") or "{}")
            if msg.get("Type") != 7:
                raise ConnectionError("risposta DTC inattesa alla richiesta di codifica")
        else:
            await self.r.readexactly(size - 4)

    async def send(self, msg: dict) -> None:
        if self.w is None:
            raise ConnectionError("DTC non connesso")
        self.w.write(json.dumps(msg, separators=(",", ":")).encode() + b"\x00")
        await self.w.drain()

    async def recv(self) -> dict:
        raw = await self.r.readuntil(b"\x00")
        return json.loads(raw[:-1].decode(errors="ignore") or "{}")

    async def logon(self, user: str, pw: str, hb: int = 10, trade_account: str = "") -> dict:
        await self.send({"Type": 1, "ProtocolVersion": 8, "Username": user, "Password": pw, "HeartbeatIntervalInSeconds": hb, "ClientName": "Kairos",
                         "TradeAccount": trade_account})
        for _ in range(20):
            m = await asyncio.wait_for(self.recv(), timeout=15)
            if m.get("Type") == 2:
                if m.get("Result") != 1:
                    raise OrderError(m.get("ResultText") or "accesso DTC rifiutato")
                return m
        raise OrderError("nessuna risposta di accesso dal server DTC")

    def close(self) -> None:
        if self.w:
            try:
                self.w.close()
            except Exception:
                pass


def _t(v) -> float:
    try:
        v = float(v)
    except (TypeError, ValueError):
        return time.time() * 1000
    return v * 1000 if v < 1e11 else v


class DTC(Connector):
    kind = "dtc"
    label = "Sierra Chart (DTC)"
    native_types = {"market", "limit", "stop", "stoplimit", "mit"}
    pushes_positions = True

    @staticmethod
    def info() -> dict:
        return {"label": "Sierra Chart / server DTC", "desc": "Dati e ordini dal server DTC di Sierra Chart: Denali, Teton, Rithmic o CQG configurati in Sierra.",
                "fields": [{"k": "host", "l": "Indirizzo", "def": "127.0.0.1"}, {"k": "port", "l": "Porta dati e ordini", "def": "11099"},
                           {"k": "hist_port", "l": "Porta storico", "def": "11098"}, {"k": "user", "l": "Utente (se richiesto)"},
                           {"k": "password", "l": "Password (se richiesta)", "secret": True}, {"k": "exchange", "l": "Exchange predefinito", "def": "CME", "adv": True}],
                "note": "In Sierra Chart: Global Settings → SC Server Settings → abilita il DTC Protocol Server con codifica JSON. Sierra deve restare aperto."}

    def __init__(self, mgr, cid, cfg):
        super().__init__(mgr, cid, cfg)
        self.label = cfg.get("label") or "Sierra Chart"
        self.host = cfg.get("host") or "127.0.0.1"
        self.port = int(cfg.get("port") or 11099)
        self.hist_port = int(cfg.get("hist_port") or 11098)
        self.link: _Link | None = None
        self.sid = 0
        self.by_sid: dict[int, str] = {}
        self.sid_of: dict[str, int] = {}
        self.depth_batch: dict[int, dict] = {}
        self.req = 100
        self.secdef: dict[int, asyncio.Future] = {}
        self.server = {}
        self.accs: list[str] = []

    async def connect(self) -> None:
        self.state = "connecting"
        self.link = _Link(self.host, self.port)
        await self.link.open()
        self.server = await self.link.logon(self.cfg.get("user", ""), self.cfg.get("password", ""))
        self.can_trade = bool(self.server.get("TradingIsSupported", 1))
        self.has_depth = bool(self.server.get("MarketDepthIsSupported", 1))
        self.spawn(self._read())
        self.spawn(self._hb())
        await self.link.send({"Type": 400, "RequestID": 1})
        await self.link.send({"Type": 300, "RequestID": 2, "RequestAllOrders": 1})
        await self.link.send({"Type": 305, "RequestID": 3})
        await self.link.send({"Type": 601, "RequestID": 4})
        self.state = "live"

    async def close(self) -> None:
        if self.link:
            try:
                await self.link.send({"Type": 5, "Reason": "chiuso da Kairos"})
            except Exception:
                pass
            self.link.close()
        await super().close()

    async def _hb(self) -> None:
        while True:
            await asyncio.sleep(10)
            try:
                await self.link.send({"Type": 3})
            except Exception:
                return

    async def _read(self) -> None:
        try:
            while True:
                m = await self.link.recv()
                self.last_msg = time.time()
                try:
                    self._on(m)
                except Exception as exc:
                    self.message = f"messaggio {m.get('Type')}: {type(exc).__name__}: {exc}"
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.state, self.message = "error", f"connessione DTC persa: {type(exc).__name__}"

    # ---------------------------------------------------------- messaggi
    def _on(self, m: dict) -> None:
        t = m.get("Type")
        if t in (104, 107, 108, 112, 106, 122, 140, 145, 141):
            key = self.by_sid.get(m.get("SymbolID"))
            if key is None:
                return
            if t == 104:
                self.mgr.md_quote(key, time.time() * 1000, m.get("BidPrice"), m.get("AskPrice"), m.get("BidQuantity"), m.get("AskQuantity"))
            elif t in (107, 112):
                tm = _t(m.get("DateTime"))
                self.mark(tm)
                self.mgr.md_trade(key, tm, float(m["Price"]), float(m.get("Volume") or 0), 1 if m.get("AtBidOrAsk") == 2 else -1 if m.get("AtBidOrAsk") == 1 else 0)
            elif t == 108:
                self.mgr.md_quote(key, _t(m.get("DateTime")), m.get("BidPrice"), m.get("AskPrice"), m.get("BidQuantity"), m.get("AskQuantity"))
            elif t in (122, 145):
                b = self.depth_batch.setdefault(m["SymbolID"], {1: [], 2: []})
                if m.get("IsFirstMessageInBatch"):
                    b[1], b[2] = [], []
                if m.get("Price"):
                    b.setdefault(m.get("Side"), []).append((m["Price"], m.get("Quantity", 0)))
                if m.get("IsLastMessageInBatch"):
                    self.mgr.md_book(key, 1, b.get(1, []), replace=True)
                    self.mgr.md_book(key, -1, b.get(2, []), replace=True)
            elif t in (106, 140, 141):
                q = 0.0 if m.get("UpdateType") == 2 else float(m.get("Quantity") or 0)
                self.mgr.md_book(key, 1 if m.get("Side") == 1 else -1, [(m["Price"], q)])
        elif t == 401:
            a = m.get("TradeAccount")
            if a and a not in self.accs:
                self.accs.append(a)
                kind = "sim" if a.upper().startswith("SIM") else "live"
                self.mgr.account(Account(id=f"{self.id}:{a}", conn=self.id, native=a, name=a, kind=kind, can_trade=self.can_trade))
        elif t == 600:
            acc = self.mgr.accounts.get(f"{self.id}:{m.get('TradeAccount')}")
            if acc:
                acc.balance = float(m.get("CashBalance") or acc.balance)
                acc.upl = float(m.get("OpenPositionsProfitLoss") or 0)
                acc.rpl = float(m.get("DailyProfitLoss") or acc.rpl)
                self.mgr.dirty = True
        elif t == 301:
            if m.get("NoOrders"):
                return
            coid, soid = m.get("ClientOrderID"), m.get("ServerOrderID")
            if coid in self.mgr.orders and soid:
                self.mgr.bind_native(self.id, soid, coid)
            key = self._key_for(m.get("Symbol", ""))
            st = ST.get(m.get("OrderStatus"), "working")
            o = self.mgr.order_update(self.id, soid, status=st, filled=int(m.get("FilledQuantity") or 0), avg=m.get("AverageFillPrice"),
                                      reason=m.get("InfoText", "") if st == "rejected" else "", qty=int(m.get("OrderQuantity") or 0) or None,
                                      account=f"{self.id}:{m.get('TradeAccount')}", key=key, side=1 if m.get("BuySell") == 1 else -1,
                                      otype=OT_BACK.get(m.get("OrderType"), "limit"))
            if o is not None and m.get("OrderUpdateReason") in (7, 8) and m.get("LastFillQuantity"):   # ORDER_FILLED / PARTIALLY_FILLED
                self.mgr.fill(self.id, soid, int(m["LastFillQuantity"]), float(m.get("LastFillPrice") or 0), _t(m.get("LastFillDateTime")), m.get("LastFillExecutionID"))
        elif t == 306:
            if m.get("NoPositions"):
                return
            key = self._key_for(m.get("Symbol", ""))
            if key:
                self.mgr.position(self.id, f"{self.id}:{m.get('TradeAccount')}", key, int(m.get("Quantity") or 0), float(m.get("AveragePrice") or 0))
        elif t in (507, 509):         # definizione del contratto o rifiuto
            f = self.secdef.pop(m.get("RequestID"), None)
            if f and not f.done():
                f.set_result(m)
        elif t in (103, 121):
            self.message = m.get("RejectText") or "richiesta dati rifiutata"
        elif t == 5:
            self.state, self.message = "error", m.get("Reason") or "disconnesso dal server DTC"

    def _key_for(self, sierra_sym: str) -> str | None:
        for c in self.contracts.values():
            if c.native == sierra_sym:
                return c.key
        if not sierra_sym:
            return None
        c = self._make(sierra_sym)
        self.mgr.add_contract(c)
        return c.key

    def _make(self, sierra_sym: str, d: dict | None = None) -> Contract:
        base = sierra_sym.split("-")[0].split("_")[0]
        sp = split_symbol(base)
        std = f"{sp[0]}{sp[1]}{sp[2] % 10}" if sp else base
        d = d or {}
        return make_contract(std, self.id, native=sierra_sym, name=d.get("Description", ""), tick=float(d.get("MinPriceIncrement") or 0),
                             tick_value=float(d.get("CurrencyValuePerIncrement") or 0), depth=self.has_depth)

    # ---------------------------------------------------------- dati
    async def _secdef(self, sym: str) -> dict | None:
        self.req += 1
        rid = self.req
        f = asyncio.get_running_loop().create_future()
        self.secdef[rid] = f
        await self.link.send({"Type": 506, "RequestID": rid, "Symbol": sym, "Exchange": self.cfg.get("exchange", "")})
        try:
            return await asyncio.wait_for(f, timeout=4)
        except asyncio.TimeoutError:
            return None

    async def search(self, q: str) -> list[Contract]:
        q = (q or "NQ").upper().strip()
        cands = [q] if split_symbol(q.split("-")[0]) else []
        root = q.split("-")[0]
        if not cands:
            for s in front_months(root, 3):
                sp = split_symbol(s)
                ex = self.cfg.get("exchange", "CME")
                cands.append(f"{root}{sp[1]}{sp[2] % 100:02d}-{ex}" if sp else s)
        out = []
        for s in cands:
            d = await self._secdef(s)
            if d and not d.get("RejectText"):
                c = self._make(d.get("Symbol") or s, d)
                out.append(c)
        if not out and cands and not self.server.get("SecurityDefinitionsSupported", 1):
            out = [self._make(cands[0])]      # server senza definizioni dei contratti: uso il simbolo cosi' com'e'
        return out

    async def subscribe(self, c: Contract) -> None:
        if c.key in self.sid_of:
            return
        self.sid += 1
        sid = self.sid
        self.sid_of[c.key], self.by_sid[sid] = sid, c.key
        ex = self.cfg.get("exchange", "")
        await self.link.send({"Type": 101, "RequestAction": 1, "SymbolID": sid, "Symbol": c.native, "Exchange": ex})
        if self.has_depth:
            await self.link.send({"Type": 102, "RequestAction": 1, "SymbolID": sid, "Symbol": c.native, "Exchange": ex, "NumLevels": 40})

    async def unsubscribe(self, c: Contract) -> None:
        sid = self.sid_of.pop(c.key, None)
        if sid is None:
            return
        self.by_sid.pop(sid, None)
        for ty in (101, 102):
            try:
                await self.link.send({"Type": ty, "RequestAction": 2, "SymbolID": sid, "Symbol": c.native})
            except Exception:
                pass

    async def bars(self, c: Contract, tf: int, limit: int, end: int | None) -> list[dict] | None:
        """Storico dal server dati storici di Sierra (porta separata), barre al minuto o al giorno poi raggruppate."""
        base = 86400 if tf >= 86400 else 60 if tf >= 60 else 1
        link = _Link(self.host, self.hist_port)
        try:
            await link.open()
            await link.logon(self.cfg.get("user", ""), self.cfg.get("password", ""))
            t1 = (end or time.time() * 1000) / 1000
            t0 = t1 - tf * limit * 1.6
            await link.send({"Type": 800, "RequestID": 1, "Symbol": c.native, "Exchange": self.cfg.get("exchange", ""), "RecordInterval": base,
                             "StartDateTime": int(t0), "EndDateTime": int(t1), "UseZLibCompression": 0})
            rows = []
            while True:
                m = await asyncio.wait_for(link.recv(), timeout=30)
                ty = m.get("Type")
                if ty == 802:
                    raise OrderError(m.get("RejectText") or "storico rifiutato")
                if ty == 801 and m.get("NoRecordsToReturn"):
                    break
                if ty == 803:
                    if m.get("StartDateTime"):
                        rows.append({"t": int(_t(m["StartDateTime"])), "o": m["OpenPrice"], "h": m["HighPrice"], "l": m["LowPrice"], "c": m["LastPrice"],
                                     "v": float(m.get("Volume") or 0), "d": float(m.get("AskVolume") or 0) - float(m.get("BidVolume") or 0)})
                    if m.get("IsFinalRecord"):
                        break
                if ty == 807:
                    break
        finally:
            link.close()
        if base == tf:
            return rows[-limit:]
        from ..bars import resample
        try:
            return resample(rows, tf)[-limit:]
        except Exception:
            return rows[-limit:]

    # ---------------------------------------------------------- ordini
    async def place(self, o, c, acc) -> None:
        msg = {"Type": 208, "Symbol": c.native, "Exchange": self.cfg.get("exchange", ""), "TradeAccount": acc.native, "ClientOrderID": o.id,
               "OrderType": OT[o.type], "BuySell": 1 if o.side > 0 else 2, "Quantity": o.qty, "TimeInForce": TIF.get(o.tif, 1), "IsAutomatedOrder": 0}
        if o.type == "limit":
            msg["Price1"] = o.price
        elif o.type in ("stop", "mit"):
            msg["Price1"] = o.stop
        elif o.type == "stoplimit":
            msg["Price1"], msg["Price2"] = o.stop, o.price
        await self.link.send(msg)
        # il numero del server arriva con ORDER_UPDATE; intanto vale l'id di Kairos
        self.mgr.by_native.setdefault((self.id, o.id), o.id)
        if o.native is None:          # l'id del broker puo' essere gia' arrivato con le notifiche
            o.native = o.id

    async def cancel(self, o, c, acc) -> None:
        await self.link.send({"Type": 203, "ServerOrderID": str(o.native) if o.native else "", "ClientOrderID": o.id, "TradeAccount": acc.native})

    async def modify(self, o, c, acc, qty, price, stop) -> None:
        msg = {"Type": 204, "ServerOrderID": str(o.native) if o.native else "", "ClientOrderID": o.id, "Quantity": qty, "TradeAccount": acc.native}
        if o.type == "limit" and price is not None:
            msg.update(Price1=price, Price1IsSet=1)
        elif o.type in ("stop", "mit") and stop is not None:
            msg.update(Price1=stop, Price1IsSet=1)
        elif o.type == "stoplimit":
            msg.update(Price1=stop, Price1IsSet=1, Price2=price, Price2IsSet=1)
        await self.link.send(msg)

    async def flatten(self, acc, c) -> bool:
        from .model import new_id
        await self.link.send({"Type": 209, "Symbol": c.native, "Exchange": self.cfg.get("exchange", ""), "TradeAccount": acc.native, "ClientOrderID": new_id(), "IsAutomatedOrder": 0})
        return True
