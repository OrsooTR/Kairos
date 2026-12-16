"""Interactive Brokers tramite TWS o IB Gateway (API socket locale, libreria ib_async).
Futures CME/CBOT/NYMEX/COMEX/EUREX con book di livello 2 (se hai l'abbonamento ai dati di profondita') e ordini."""
from __future__ import annotations

import asyncio
import math
import time
from datetime import datetime, timezone

from .base import Connector, OrderError
from .model import Account, Contract, SPECS, front_months, make_contract, split_symbol

TIF = {"day": "DAY", "gtc": "GTC", "ioc": "IOC", "fok": "FOK"}
ST = {"PendingSubmit": "pending", "PreSubmitted": "working", "Submitted": "working", "ApiPending": "pending", "PendingCancel": "working",
      "Cancelled": "cancelled", "ApiCancelled": "cancelled", "Filled": "filled", "Inactive": "rejected"}
EXCH = {"CME": "CME", "CBOT": "CBOT", "NYMEX": "NYMEX", "COMEX": "COMEX", "EUREX": "EUREX", "ICE": "ICEUS"}


def _ok(v) -> bool:
    return v is not None and not (isinstance(v, float) and math.isnan(v))


class IBKR(Connector):
    kind = "ibkr"
    label = "Interactive Brokers"
    native_types = {"market", "limit", "stop", "stoplimit", "mit", "lit", "trail"}
    pushes_positions = True

    @staticmethod
    def info() -> dict:
        return {"label": "Interactive Brokers", "desc": "TWS o IB Gateway sul tuo PC: futures di tutte le borse con book L2 e ordini.",
                "fields": [{"k": "host", "l": "Indirizzo", "def": "127.0.0.1"}, {"k": "port", "l": "Porta (7497 paper TWS, 7496 live TWS, 4002/4001 Gateway)", "def": "7497"},
                           {"k": "client_id", "l": "Client ID", "def": "17", "adv": True}, {"k": "depth_rows", "l": "Livelli del book", "def": "20", "adv": True}],
                "note": "In TWS: File → Global Configuration → API → Settings → abilita 'Enable ActiveX and Socket Clients' e togli 'Read-Only API' per poter inviare ordini. TWS o Gateway devono restare aperti."}

    def __init__(self, mgr, cid, cfg):
        super().__init__(mgr, cid, cfg)
        self.label = cfg.get("label") or "Interactive Brokers"
        self.ib = None
        self.tickers: dict[str, object] = {}
        self.depth: dict[str, object] = {}
        self.ib_contract: dict[str, object] = {}
        self.by_conid: dict[int, str] = {}
        self.trades: dict[str, object] = {}     # id Kairos -> Trade di ib_async

    async def connect(self) -> None:
        try:
            from ib_async import IB
        except ImportError:
            raise OrderError("manca il pacchetto ib_async: aggiorna Kairos dal launcher")
        self.state = "connecting"
        self.ib = IB()
        port = int(self.cfg.get("port") or 7497)
        try:
            await self.ib.connectAsync(self.cfg.get("host") or "127.0.0.1", port, clientId=int(self.cfg.get("client_id") or 17), timeout=10)
        except (ConnectionRefusedError, OSError, asyncio.TimeoutError, TimeoutError):
            raise OrderError(f"TWS o IB Gateway non risponde sulla porta {port}: aprilo e abilita le API (Global Configuration → API → Settings)")
        ib = self.ib
        ib.pendingTickersEvent += self._on_tickers
        ib.orderStatusEvent += self._on_status
        ib.execDetailsEvent += self._on_exec
        ib.positionEvent += self._on_pos
        ib.accountValueEvent += self._on_accval
        ib.errorEvent += self._on_error
        ib.disconnectedEvent += self._on_disc
        paper = port in (7497, 4002)
        for a in ib.managedAccounts():
            kind = "demo" if paper or a.upper().startswith("D") else "live"
            self.mgr.account(Account(id=f"{self.id}:{a}", conn=self.id, native=a, name=a, kind=kind))
        for p in ib.positions():
            self._on_pos(p)
        for t in ib.openTrades():
            self._on_status(t)
        self.state = "live"

    async def close(self) -> None:
        if self.ib is not None:
            try:
                self.ib.disconnect()
            except Exception:
                pass
        await super().close()

    def _on_disc(self) -> None:
        self.state, self.message = "error", "TWS / Gateway disconnesso"

    def _on_error(self, reqId, code, msg, contract=None, *a) -> None:
        if code in (2104, 2106, 2107, 2108, 2158, 2119, 2100, 2150, 10167):   # messaggi informativi
            return
        if code in (354, 10089, 10090, 10168, 10186, 2152):
            self.message = f"dati non abbonati: {msg}"
            return
        if code == 309:
            self.has_depth = False
            self.message = "massimo di book L2 contemporanei raggiunto"
            return
        for oid, tr in self.trades.items():
            if getattr(tr.order, "orderId", None) == reqId:
                self.mgr.order_update(self.id, oid, status="rejected", reason=f"{code}: {msg}")
                return
        self.message = f"{code}: {msg}"

    # ---------------------------------------------------------- contratti
    def _ib_future(self, sym: str):
        from ib_async import Future
        sp = split_symbol(sym)
        root, mon, year = sp
        spec = SPECS.get(root)
        ex = EXCH.get(spec[1], spec[1]) if spec else ""
        return Future(localSymbol=None, symbol=root, lastTradeDateOrContractMonth=f"{year}{'FGHJKMNQUVXZ'.index(mon) + 1:02d}", exchange=ex, currency="USD")

    async def _resolve_ib(self, sym: str):
        sym = sym.upper()
        if sym in self.ib_contract:
            return self.ib_contract[sym]
        sp = split_symbol(sym)
        if not sp:
            return None
        cds = await self.ib.reqContractDetailsAsync(self._ib_future(sym))
        if not cds:
            return None
        con = cds[0].contract
        self.ib_contract[sym] = con
        return con, cds[0]

    async def search(self, q: str) -> list[Contract]:
        q = (q or "NQ").upper().strip()
        syms = [q] if split_symbol(q) else front_months(q, 3)
        out = []
        for s in syms:
            try:
                r = await self._resolve_ib(s)
            except Exception:
                r = None
            if not r:
                continue
            con, det = r if isinstance(r, tuple) else (r, None)
            c = make_contract(s, self.id, native=con.conId, name=getattr(det, "longName", "") if det else "", exchange=con.exchange,
                              tick=float(getattr(det, "minTick", 0) or 0) if det else 0.0, depth=self.has_depth)
            self.ib_contract[c.sym] = con
            self.by_conid[con.conId] = c.key
            out.append(c)
        return out

    def _con(self, c: Contract):
        con = self.ib_contract.get(c.sym)
        if isinstance(con, tuple):
            con = con[0]
        if con is None:
            raise OrderError(f"contratto {c.sym} non risolto su IB")
        return con

    async def subscribe(self, c: Contract) -> None:
        if c.sym not in self.ib_contract:
            await self.search(c.sym)
        con = self._con(c)
        if c.key not in self.tickers:
            self.tickers[c.key] = self.ib.reqTickByTickData(con, "AllLast")
            t2 = self.ib.reqMktData(con, "", False, False)
            self.tickers[c.key + "#q"] = t2
        if self.has_depth and c.key not in self.depth:
            try:
                self.depth[c.key] = self.ib.reqMktDepth(con, int(self.cfg.get("depth_rows") or 20), isSmartDepth=False)
            except Exception as exc:
                self.message = f"book: {exc}"

    async def unsubscribe(self, c: Contract) -> None:
        con = self.ib_contract.get(c.sym)
        if isinstance(con, tuple):
            con = con[0]
        if con is None:
            return
        for k, fn in ((c.key, self.ib.cancelTickByTickData), (c.key + "#q", self.ib.cancelMktData)):
            if self.tickers.pop(k, None) is not None:
                try:
                    fn(con, "AllLast") if fn == self.ib.cancelTickByTickData else fn(con)
                except Exception:
                    pass
        if self.depth.pop(c.key, None) is not None:
            try:
                self.ib.cancelMktDepth(con, isSmartDepth=False)
            except Exception:
                pass

    def _on_tickers(self, tickers) -> None:
        for tk in tickers:
            key = self.by_conid.get(getattr(tk.contract, "conId", 0))
            if not key:
                continue
            self.mark()
            for tbt in tk.tickByTicks or []:
                if getattr(tbt, "price", None) is None:
                    continue
                last = self.mgr.last.get(key, {})
                bid, ask = last.get("bid"), last.get("ask")
                side = 1 if ask is not None and tbt.price >= ask else -1 if bid is not None and tbt.price <= bid else 0
                t = tbt.time.timestamp() * 1000 if getattr(tbt, "time", None) else time.time() * 1000
                self.mgr.md_trade(key, t, float(tbt.price), float(tbt.size or 0), side)
            if _ok(tk.bid) or _ok(tk.ask):
                self.mgr.md_quote(key, time.time() * 1000, tk.bid if _ok(tk.bid) else None, tk.ask if _ok(tk.ask) else None,
                                  tk.bidSize if _ok(tk.bidSize) else None, tk.askSize if _ok(tk.askSize) else None)
            if tk.domBids or tk.domAsks:
                self.mgr.md_book(key, 1, [(d.price, d.size) for d in tk.domBids], replace=True)
                self.mgr.md_book(key, -1, [(d.price, d.size) for d in tk.domAsks], replace=True)

    async def bars(self, c: Contract, tf: int, limit: int, end: int | None) -> list[dict] | None:
        if c.sym not in self.ib_contract:
            await self.search(c.sym)
        con = self._con(c)
        sizes = [(1, "1 secs"), (5, "5 secs"), (15, "15 secs"), (30, "30 secs"), (60, "1 min"), (120, "2 mins"), (180, "3 mins"), (300, "5 mins"),
                 (900, "15 mins"), (1800, "30 mins"), (3600, "1 hour"), (7200, "2 hours"), (14400, "4 hours"), (86400, "1 day"), (604800, "1 week")]
        base, bs = max([s for s in sizes if s[0] <= tf and tf % s[0] == 0] or [sizes[4]])
        secs = base * limit * (tf // base) * 2
        if secs <= 86400:
            dur = f"{max(60, int(secs))} S"
        elif secs <= 86400 * 365:
            dur = f"{max(1, int(secs // 86400) + 1)} D"
        else:
            dur = f"{max(1, int(secs // (86400 * 365)) + 1)} Y"
        endt = datetime.fromtimestamp(end / 1000, timezone.utc) if end else ""
        bl = await self.ib.reqHistoricalDataAsync(con, endt, dur, bs, "TRADES", False, formatDate=2, timeout=40)
        rows = []
        for b in bl or []:
            d = b.date if isinstance(b.date, datetime) else datetime(b.date.year, b.date.month, b.date.day, tzinfo=timezone.utc)
            if d.tzinfo is None:
                d = d.replace(tzinfo=timezone.utc)
            rows.append({"t": int(d.timestamp() * 1000), "o": b.open, "h": b.high, "l": b.low, "c": b.close, "v": float(b.volume or 0)})
        if base != tf:
            from ..bars import resample
            rows = resample(rows, tf)
        return rows[-limit:]

    # ---------------------------------------------------------- conto e ordini
    def _on_accval(self, v) -> None:
        acc = self.mgr.accounts.get(f"{self.id}:{v.account}")
        if not acc or v.currency not in ("USD", "BASE", ""):
            return
        try:
            val = float(v.value)
        except (TypeError, ValueError):
            return
        if v.tag == "NetLiquidation":
            acc.balance = val
        elif v.tag == "UnrealizedPnL":
            acc.upl = val
        elif v.tag == "RealizedPnL":
            acc.rpl = val
        else:
            return
        self.mgr.dirty = True

    def _on_pos(self, p) -> None:
        if getattr(p.contract, "secType", "") != "FUT":
            return
        key = self.by_conid.get(p.contract.conId)
        if not key:
            sym = (p.contract.localSymbol or "").replace(" ", "")
            sp = split_symbol(sym) or split_symbol(p.contract.symbol + (p.contract.localSymbol or "")[-2:])
            if not sp:
                return
            c = make_contract(f"{sp[0]}{sp[1]}{sp[2] % 10}", self.id, native=p.contract.conId)
            self.ib_contract[c.sym] = p.contract
            self.by_conid[p.contract.conId] = c.key
            self.mgr.add_contract(c)
            key = c.key
        mult = float(p.contract.multiplier or 1) or 1
        self.mgr.position(self.id, f"{self.id}:{p.account}", key, int(p.position), float(p.avgCost) / mult if p.avgCost else 0.0)

    def _kid(self, tr) -> str | None:
        ref = getattr(tr.order, "orderRef", "")
        if ref and ref in self.mgr.orders:
            return ref
        for k, t in self.trades.items():
            if t is tr or getattr(t.order, "orderId", -1) == tr.order.orderId:
                return k
        return None

    def _on_status(self, tr) -> None:
        kid = self._kid(tr)
        native = kid or f"ib{tr.order.permId or tr.order.orderId}"
        st = ST.get(tr.orderStatus.status, "working")
        reason = ""
        if st == "rejected" and tr.log:
            reason = tr.log[-1].message
        key = self.by_conid.get(getattr(tr.contract, "conId", 0))
        self.mgr.order_update(self.id, native, status=st, filled=int(tr.orderStatus.filled or 0), avg=tr.orderStatus.avgFillPrice or None, reason=reason,
                              account=f"{self.id}:{tr.order.account}" if tr.order.account else None, key=key, qty=int(tr.order.totalQuantity or 0) or None,
                              side=1 if tr.order.action == "BUY" else -1)

    def _on_exec(self, tr, fill) -> None:
        kid = self._kid(tr)
        native = kid or f"ib{tr.order.permId or tr.order.orderId}"
        ex = fill.execution
        self.mgr.fill(self.id, native, int(ex.shares), float(ex.price), ex.time.timestamp() * 1000 if ex.time else time.time() * 1000, ex.execId)

    def _ib_order(self, o, acc):
        from ib_async import Order as IBOrder
        io = IBOrder(action="BUY" if o.side > 0 else "SELL", totalQuantity=o.qty, account=acc.native, orderRef=o.id, tif=TIF.get(o.tif, "DAY"),
                     outsideRth=True, transmit=True)
        io.orderType = {"market": "MKT", "limit": "LMT", "stop": "STP", "stoplimit": "STP LMT", "mit": "MIT", "lit": "LIT", "trail": "TRAIL"}[o.type]
        if o.type in ("limit", "stoplimit", "lit"):
            io.lmtPrice = o.price
        if o.type in ("stop", "stoplimit", "mit", "lit"):
            io.auxPrice = o.stop
        if o.type == "trail":
            io.auxPrice = o.trail
            if o.stop:
                io.trailStopPrice = o.stop
        if o.type == "market":
            io.outsideRth = False
        return io

    async def place(self, o, c, acc) -> None:
        if c.sym not in self.ib_contract:
            await self.search(c.sym)
        tr = self.ib.placeOrder(self._con(c), self._ib_order(o, acc))
        self.trades[o.id] = tr
        o.native = o.id
        self.mgr.bind_native(self.id, o.id, o.id)

    async def cancel(self, o, c, acc) -> None:
        tr = self.trades.get(o.id)
        if tr is None:
            raise OrderError("ordine non trovato su IB")
        self.ib.cancelOrder(tr.order)

    async def modify(self, o, c, acc, qty, price, stop) -> None:
        tr = self.trades.get(o.id)
        if tr is None:
            raise OrderError("ordine non trovato su IB")
        io = tr.order
        io.totalQuantity = qty
        if o.type in ("limit", "stoplimit", "lit") and price is not None:
            io.lmtPrice = price
        if o.type in ("stop", "stoplimit", "mit", "lit") and stop is not None:
            io.auxPrice = stop
        if o.type == "trail" and stop is not None:
            io.trailStopPrice = stop
        self.ib.placeOrder(self._con(c), io)
