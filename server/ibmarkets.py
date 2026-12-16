"""Interactive Brokers come broker della modalita' mercati (forex, oro e argento, azioni USA) tramite TWS o IB Gateway.
Stessa interfaccia del trading OANDA: ticket, posizioni con stop e target, ordini pendenti, linee sul grafico.
Kairos opera solo sui conti paper (porte 7497/4002) finche' "trading.allow_live" non e' attivo."""
from __future__ import annotations

import asyncio
import math
import time

from fastapi import HTTPException

PAPER_PORTS = (7497, 4002)
METALS = {"XAUUSD", "XAGUSD"}


def _ok(v) -> bool:
    return v is not None and not (isinstance(v, float) and math.isnan(v)) and v != 1.7976931348623157e308


class MarketsIB:
    def __init__(self, core, cfg: dict):
        self.core = core
        self.cfg = cfg                 # sezione "trading" della configurazione
        self.ib = None
        self.state, self.message = "off", ""
        self.contracts: dict[str, object] = {}
        self.ref = 0

    # ---------------------------------------------------------- connessione
    @property
    def params(self) -> dict:
        return self.cfg.get("ibkr") or {}

    def connected(self) -> bool:
        return self.ib is not None and self.ib.isConnected()

    def paper(self) -> bool:
        return int(self.params.get("port") or 7497) in PAPER_PORTS

    async def connect(self, host: str, port: int, client_id: int) -> dict:
        try:
            from ib_async import IB
        except ImportError:
            raise HTTPException(500, "manca il pacchetto ib_async: aggiorna Kairos dal launcher")
        await self.close()
        ib = IB()
        try:
            await ib.connectAsync(host, int(port), clientId=int(client_id), timeout=10)
        except Exception:
            raise HTTPException(400, f"TWS o IB Gateway non risponde su {host}:{port}: aprilo e abilita le API (Global Configuration → API → Settings)")
        self.ib = ib
        self.state, self.message = "live", ""
        ib.disconnectedEvent += lambda: setattr(self, "state", "error")
        return {"ok": True, "accounts": ib.managedAccounts(), "paper": int(port) in PAPER_PORTS}

    async def close(self) -> None:
        if self.ib is not None:
            try:
                self.ib.disconnect()
            except Exception:
                pass
        self.ib = None
        self.state = "off"

    def _check(self, write: bool = True):
        if not self.connected():
            raise HTTPException(400, "Interactive Brokers non collegato: aprilo in Impostazioni → Broker")
        if write and not self.paper() and not self.cfg.get("allow_live"):
            raise HTTPException(403, "Conto IB reale: per sicurezza Kairos opera solo sul paper finche' non attivi 'Ordini sui conti reali' nelle impostazioni")
        return self.ib

    @property
    def account(self) -> str:
        accs = self.ib.managedAccounts() if self.ib else []
        want = self.params.get("account") or ""
        return want if want in accs else (accs[0] if accs else "")

    # ---------------------------------------------------------- contratti
    async def contract(self, sym: str):
        """XAUUSD/XAGUSD -> CMDTY, coppie forex -> CASH IDEALPRO, 'STK:AAPL' o simboli azionari -> STK SMART."""
        from ib_async import Contract, Forex, Stock
        sym = sym.upper()
        if sym in self.contracts:
            return self.contracts[sym]
        if sym in METALS:
            c = Contract(secType="CMDTY", symbol=sym, exchange="SMART", currency="USD")
        elif sym.startswith("STK:"):
            c = Stock(sym[4:], "SMART", "USD")
        elif len(sym) == 6 and sym.isalpha():
            c = Forex(sym)
        else:
            c = Stock(sym, "SMART", "USD")
        q = await self.ib.qualifyContractsAsync(c)
        if not q or not getattr(q[0], "conId", 0):
            raise HTTPException(400, f"{sym}: strumento non disponibile su Interactive Brokers")
        self.contracts[sym] = q[0]
        return q[0]

    @staticmethod
    def _sym_of(c) -> str:
        if c.secType == "CASH":
            return c.symbol + c.currency
        if c.secType == "CMDTY":
            return c.symbol
        return c.symbol

    def _ticks(self, c) -> int:
        return 3 if c.secType == "CASH" and c.currency == "JPY" else 5 if c.secType == "CASH" else 2

    def _px(self, c, v):
        return None if v in (None, "", 0) else round(float(v), self._ticks(c))

    # ---------------------------------------------------------- comandi (stessa forma di OANDA)
    async def order(self, d: dict) -> dict:
        from ib_async import LimitOrder, MarketOrder, Order, StopOrder
        ib = self._check()
        c = await self.contract(d.get("sym", "XAUUSD"))
        qty = abs(float(d.get("units") or 0))
        if qty <= 0:
            raise HTTPException(400, "quantità non valida")
        action = "BUY" if d.get("side") == "buy" else "SELL"
        exit_ = "SELL" if action == "BUY" else "BUY"
        kind = (d.get("type") or "market").lower()
        self.ref += 1
        tag = f"K{int(time.time())}{self.ref}"
        if kind == "market":
            parent = MarketOrder(action, qty)
        elif kind == "limit":
            parent = LimitOrder(action, qty, self._px(c, d.get("price")))
        elif kind == "stop":
            parent = StopOrder(action, qty, self._px(c, d.get("price")))
        else:
            raise HTTPException(400, "tipo di ordine non valido")
        if kind != "market" and not d.get("price"):
            raise HTTPException(400, "prezzo mancante")
        parent.account, parent.orderRef, parent.tif = self.account, tag, "GTC" if kind != "market" else "DAY"
        parent.orderId = ib.client.getReqId()
        legs = []
        oca = f"OCA{tag}"
        if d.get("sl"):
            legs.append(StopOrder(exit_, qty, self._px(c, d["sl"]), parentId=parent.orderId, ocaGroup=oca, ocaType=1, tif="GTC", account=self.account, orderRef=tag + "SL"))
        if d.get("tp"):
            legs.append(LimitOrder(exit_, qty, self._px(c, d["tp"]), parentId=parent.orderId, ocaGroup=oca, ocaType=1, tif="GTC", account=self.account, orderRef=tag + "TP"))
        parent.transmit = not legs
        for i, lg in enumerate(legs):
            lg.transmit = i == len(legs) - 1
        trades = [ib.placeOrder(c, parent)] + [ib.placeOrder(c, lg) for lg in legs]
        await asyncio.sleep(0.25)
        st = trades[0].orderStatus.status
        if st in ("Cancelled", "ApiCancelled", "Inactive"):
            why = trades[0].log[-1].message if trades[0].log else st
            raise HTTPException(400, f"IB ha rifiutato l'ordine: {why}")
        self.core.hub.broadcast(["x", await self.refresh()])
        return {"ok": True, "id": str(parent.orderId)}

    def _pos_orders(self, conid: int):
        out = []
        for t in self.ib.openTrades():
            if t.contract.conId == conid and t.order.orderType in ("STP", "LMT") and t.orderStatus.status in ("Submitted", "PreSubmitted"):
                out.append(t)
        return out

    def _exit_legs(self, conid: int, qty: float):
        """Stop e target che chiudono la posizione (verso opposto)."""
        sl = tp = None
        for t in self._pos_orders(conid):
            closing = (t.order.action == "SELL") == (qty > 0)
            if not closing:
                continue
            if t.order.orderType == "STP" and sl is None:
                sl = t
            elif t.order.orderType == "LMT" and tp is None and (t.order.parentId or t.order.ocaGroup):
                tp = t
        return sl, tp

    async def modify_trade(self, tid: str, d: dict) -> dict:
        from ib_async import LimitOrder, StopOrder
        ib = self._check()
        conid = int(tid.split(":")[1])
        pos = next((p for p in ib.positions(self.account) if p.contract.conId == conid), None)
        if pos is None:
            raise HTTPException(404, "posizione non trovata")
        c = (await ib.qualifyContractsAsync(pos.contract))[0]
        sl, tp = self._exit_legs(conid, pos.position)
        exit_ = "SELL" if pos.position > 0 else "BUY"
        oca = (sl or tp).order.ocaGroup if (sl or tp) and (sl or tp).order.ocaGroup else f"OCA{conid}{int(time.time())}"
        for k, cur, mk in (("sl", sl, lambda p: StopOrder(exit_, abs(pos.position), p)), ("tp", tp, lambda p: LimitOrder(exit_, abs(pos.position), p))):
            if k not in d:
                continue
            val = self._px(c, d[k])
            if val is None:
                if cur:
                    ib.cancelOrder(cur.order)
            elif cur:
                if k == "sl":
                    cur.order.auxPrice = val
                else:
                    cur.order.lmtPrice = val
                ib.placeOrder(c, cur.order)
            else:
                o = mk(val)
                o.ocaGroup, o.ocaType, o.tif, o.account, o.transmit = oca, 1, "GTC", self.account, True
                ib.placeOrder(c, o)
        await asyncio.sleep(0.2)
        return {"ok": True}

    async def close_trade(self, tid: str, units: str = "ALL") -> dict:
        from ib_async import MarketOrder
        ib = self._check()
        conid = int(tid.split(":")[1])
        pos = next((p for p in ib.positions(self.account) if p.contract.conId == conid), None)
        if pos is None or not pos.position:
            raise HTTPException(404, "posizione non trovata")
        c = (await ib.qualifyContractsAsync(pos.contract))[0]
        for t in self._pos_orders(conid):
            ib.cancelOrder(t.order)
        q = abs(pos.position) if units == "ALL" else min(abs(pos.position), abs(float(units)))
        o = MarketOrder("SELL" if pos.position > 0 else "BUY", q)
        o.account = self.account
        ib.placeOrder(c, o)
        await asyncio.sleep(0.25)
        return {"ok": True}

    def _find(self, oid: str):
        for t in self.ib.openTrades():
            if str(t.order.orderId) == str(oid) or str(t.order.permId) == str(oid):
                return t
        raise HTTPException(404, "ordine non trovato")

    async def cancel_order(self, oid: str) -> dict:
        ib = self._check()
        t = self._find(oid)
        ib.cancelOrder(t.order)
        for x in ib.openTrades():          # stop e target agganciati all'ordine
            if x.order.parentId == t.order.orderId:
                ib.cancelOrder(x.order)
        return {"ok": True}

    async def replace_order(self, oid: str, d: dict) -> dict:
        ib = self._check()
        t = self._find(oid)
        c = t.contract
        if d.get("price") is not None:
            if t.order.orderType == "LMT":
                t.order.lmtPrice = self._px(c, d["price"])
            elif t.order.orderType == "STP":
                t.order.auxPrice = self._px(c, d["price"])
            ib.placeOrder(c, t.order)
        return {"ok": True}

    # ---------------------------------------------------------- stato
    async def refresh(self) -> dict:
        if not self.connected():
            return {"connected": False, "broker": "ibkr", "error": self.message or None}
        ib = self.ib
        acc = self.account
        vals = {v.tag: v for v in ib.accountValues(acc) if v.currency in ("USD", "BASE", "EUR")}
        num = lambda tag: float(vals[tag].value) if tag in vals else 0.0  # noqa: E731
        trades = []
        pf = {p.contract.conId: p for p in ib.portfolio(acc)}
        for p in ib.positions(acc):
            if not p.position:
                continue
            c = p.contract
            sl, tp = self._exit_legs(c.conId, p.position)
            item = pf.get(c.conId)
            mult = float(c.multiplier or 1) or 1
            trades.append({"id": f"P:{c.conId}", "sym": self._sym_of(c), "units": float(p.position), "price": float(p.avgCost) / mult,
                           "open_t": 0, "upl": float(item.unrealizedPNL) if item and _ok(item.unrealizedPNL) else 0.0,
                           "sl": float(sl.order.auxPrice) if sl else None, "tp": float(tp.order.lmtPrice) if tp else None})
        exits = {id(x) for tr in trades for x in self._exit_legs(int(tr["id"].split(":")[1]), tr["units"]) if x}
        orders = []
        for t in ib.openTrades():
            if id(t) in exits or t.order.parentId or t.orderStatus.status not in ("Submitted", "PreSubmitted"):
                continue
            if t.order.orderType not in ("LMT", "STP"):
                continue
            kids = [x for x in ib.openTrades() if x.order.parentId == t.order.orderId]
            sl = next((k for k in kids if k.order.orderType == "STP"), None)
            tp = next((k for k in kids if k.order.orderType == "LMT"), None)
            orders.append({"id": str(t.order.orderId), "sym": self._sym_of(t.contract), "type": "limit" if t.order.orderType == "LMT" else "stop",
                           "units": t.order.totalQuantity * (1 if t.order.action == "BUY" else -1),
                           "price": float(t.order.lmtPrice if t.order.orderType == "LMT" else t.order.auxPrice),
                           "sl": float(sl.order.auxPrice) if sl else None, "tp": float(tp.order.lmtPrice) if tp else None})
        return {"connected": True, "broker": "ibkr", "env": "practice" if self.paper() else "live", "account": acc, "currency": vals.get("NetLiquidation").currency if "NetLiquidation" in vals else "USD",
                "balance": num("TotalCashValue"), "nav": num("NetLiquidation"), "upl": num("UnrealizedPnL"), "margin_used": num("MaintMarginReq"),
                "margin_avail": num("AvailableFunds"), "trades": trades, "orders": orders, "live_allowed": bool(self.cfg.get("allow_live")), "t": int(time.time() * 1000)}
