"""Trading dal grafico sul conto OANDA collegato.

Per sicurezza Kairos opera solo sui conti demo (practice): il conto reale resta bloccato
finche' non si attiva 'Ordini sui conti reali' in Impostazioni → Broker ("trading": {"allow_live": true}).
Ogni 2 secondi conto, posizioni e ordini vengono inviati all'app; i trade chiusi finiscono nel journal.
"""
from __future__ import annotations

import asyncio
import time

import httpx
from fastapi import HTTPException

from .feeds.oanda import REST, instrument
from .ibmarkets import MarketsIB


class Trading:
    def __init__(self, core, cfg: dict):
        self.core = core
        self.cfg = cfg or {}
        self.snapshot: dict = {"connected": False}
        self.known: set[str] = set()
        self.precision: dict[str, int] = {}
        self._synced_for: str | None = None
        self.ib = MarketsIB(core, self.cfg)

    @property
    def broker(self) -> str:
        """Broker della modalita' mercati scelto nelle impostazioni: 'oanda' (predefinito) o 'ibkr'."""
        return "ibkr" if self.cfg.get("broker") == "ibkr" else "oanda"

    # -------------------------------------------------------------- accesso
    def client(self):
        spot = self.core.feeds.get("spot")
        return getattr(spot, "oanda", None)

    def _check(self, write: bool = True):
        cli = self.client()
        if cli is None:
            raise HTTPException(400, "Collega prima un conto OANDA dal pannello Feed e dati")
        if write and cli.env != "practice" and not self.cfg.get("allow_live"):
            raise HTTPException(403, "Conto OANDA reale: per sicurezza Kairos opera solo sul demo finche' non attivi 'Ordini sui conti reali' in Impostazioni → Broker")
        return cli

    async def _req(self, method: str, path: str, body: dict | None = None, write: bool = False) -> dict:
        cli = self._check(write)
        acc = await cli.ensure_account()
        url = f"{REST[cli.env]}/v3/accounts/{acc}{path}"
        async with httpx.AsyncClient(timeout=15, headers={**cli.headers, "Content-Type": "application/json"}) as http:
            r = await http.request(method, url, json=body)
        try:
            data = r.json()
        except ValueError:
            data = {}
        if r.status_code >= 400:
            msg = data.get("errorMessage") or data.get("orderRejectTransaction", {}).get("rejectReason") or r.text[:200]
            raise HTTPException(r.status_code if r.status_code < 500 else 502, f"OANDA: {msg}")
        return data

    async def _prec(self, sym: str) -> int:
        inst = instrument(sym)
        if inst not in self.precision:
            try:
                d = await self._req("GET", f"/instruments?instruments={inst}")
                self.precision[inst] = int(d["instruments"][0]["displayPrecision"])
            except Exception:
                self.precision[inst] = 3 if sym.startswith("XA") or "JPY" in sym else 5
        return self.precision[inst]

    async def _px(self, sym: str, v) -> str | None:
        if v is None or v == "":
            return None
        return f"{float(v):.{await self._prec(sym)}f}"

    # ------------------------------------------------------------- comandi
    async def order(self, d: dict) -> dict:
        """d: sym, side (buy|sell), units, type (market|limit|stop), price, sl, tp"""
        if self.broker == "ibkr":
            return await self.ib.order(d)
        sym = d.get("sym", "XAUUSD")
        units = abs(float(d.get("units") or 0))
        if units <= 0:
            raise HTTPException(400, "quantità non valida")
        signed = units if d.get("side") == "buy" else -units
        kind = (d.get("type") or "market").upper()
        order: dict = {"instrument": instrument(sym), "units": f"{signed:.0f}" if units >= 1 else f"{signed}", "positionFill": "DEFAULT"}
        if kind == "MARKET":
            order.update(type="MARKET", timeInForce="FOK")
        elif kind in ("LIMIT", "STOP"):
            if not d.get("price"):
                raise HTTPException(400, "prezzo mancante")
            order.update(type=kind, price=await self._px(sym, d["price"]), timeInForce="GTC")
        else:
            raise HTTPException(400, "tipo di ordine non valido")
        if d.get("sl"):
            order["stopLossOnFill"] = {"price": await self._px(sym, d["sl"]), "timeInForce": "GTC"}
        if d.get("tp"):
            order["takeProfitOnFill"] = {"price": await self._px(sym, d["tp"]), "timeInForce": "GTC"}
        res = await self._req("POST", "/orders", {"order": order}, write=True)
        if "orderCancelTransaction" in res:
            raise HTTPException(400, f"OANDA ha annullato l'ordine: {res['orderCancelTransaction'].get('reason')}")
        asyncio.create_task(self.refresh())
        return res

    async def modify_trade(self, tid: str, d: dict) -> dict:
        if self.broker == "ibkr":
            return await self.ib.modify_trade(tid, d)
        sym = d.get("sym", "XAUUSD")
        body: dict = {}
        for k, name in (("sl", "stopLoss"), ("tp", "takeProfit")):
            if k in d:
                body[name] = None if d[k] in (None, "", 0) else {"price": await self._px(sym, d[k]), "timeInForce": "GTC"}
        res = await self._req("PUT", f"/trades/{tid}/orders", body, write=True)
        asyncio.create_task(self.refresh())
        return res

    async def close_trade(self, tid: str, units: str = "ALL") -> dict:
        if self.broker == "ibkr":
            return await self.ib.close_trade(tid, units)
        res = await self._req("PUT", f"/trades/{tid}/close", {"units": units}, write=True)
        asyncio.create_task(self.refresh())
        return res

    async def cancel_order(self, oid: str) -> dict:
        if self.broker == "ibkr":
            return await self.ib.cancel_order(oid)
        res = await self._req("PUT", f"/orders/{oid}/cancel", None, write=True)
        asyncio.create_task(self.refresh())
        return res

    async def replace_order(self, oid: str, d: dict) -> dict:
        if self.broker == "ibkr":
            return await self.ib.replace_order(oid, d)
        cur = (await self._req("GET", f"/orders/{oid}")).get("order", {})
        if cur.get("type") not in ("LIMIT", "STOP", "MARKET_IF_TOUCHED"):
            raise HTTPException(400, "si possono spostare solo ordini limit e stop")
        sym = cur["instrument"].replace("_", "")
        spec = {k: cur[k] for k in ("type", "instrument", "units", "timeInForce", "positionFill") if k in cur}
        spec["price"] = await self._px(sym, d.get("price", cur.get("price")))
        for k in ("stopLossOnFill", "takeProfitOnFill"):
            if cur.get(k):
                spec[k] = {"price": cur[k]["price"], "timeInForce": cur[k].get("timeInForce", "GTC")}
        if "sl" in d:
            spec.pop("stopLossOnFill", None)
            if d["sl"]:
                spec["stopLossOnFill"] = {"price": await self._px(sym, d["sl"]), "timeInForce": "GTC"}
        if "tp" in d:
            spec.pop("takeProfitOnFill", None)
            if d["tp"]:
                spec["takeProfitOnFill"] = {"price": await self._px(sym, d["tp"]), "timeInForce": "GTC"}
        res = await self._req("PUT", f"/orders/{oid}", {"order": spec}, write=True)
        asyncio.create_task(self.refresh())
        return res

    # --------------------------------------------------------- sincronizzazione
    async def refresh(self) -> dict:
        if self.broker == "ibkr":
            self.snapshot = await self.ib.refresh()
            return self.snapshot
        cli = self.client()
        if cli is None:
            self.snapshot = {"connected": False}
            return self.snapshot
        summ, trades, orders = await asyncio.gather(
            self._req("GET", "/summary"), self._req("GET", "/openTrades"), self._req("GET", "/pendingOrders"))
        acc = summ.get("account", {})
        tr = []
        for t in trades.get("trades", []):
            tr.append({
                "id": t["id"], "sym": t["instrument"].replace("_", ""), "units": float(t["currentUnits"]),
                "price": float(t["price"]), "open_t": int(float(t["openTime"]) * 1000), "upl": float(t.get("unrealizedPL", 0)),
                "sl": float(t["stopLossOrder"]["price"]) if t.get("stopLossOrder") else None,
                "tp": float(t["takeProfitOrder"]["price"]) if t.get("takeProfitOrder") else None,
            })
        od = []
        for o in orders.get("orders", []):
            if o.get("type") not in ("LIMIT", "STOP", "MARKET_IF_TOUCHED"):
                continue
            od.append({
                "id": o["id"], "sym": o["instrument"].replace("_", ""), "type": o["type"].lower(), "units": float(o["units"]),
                "price": float(o["price"]),
                "sl": float(o["stopLossOnFill"]["price"]) if o.get("stopLossOnFill") else None,
                "tp": float(o["takeProfitOnFill"]["price"]) if o.get("takeProfitOnFill") else None,
            })
        self.snapshot = {
            "connected": True, "broker": "oanda", "env": cli.env, "account": cli.account_id, "currency": acc.get("currency"),
            "balance": float(acc.get("balance", 0)), "nav": float(acc.get("NAV", 0)), "upl": float(acc.get("unrealizedPL", 0)),
            "margin_used": float(acc.get("marginUsed", 0)), "margin_avail": float(acc.get("marginAvailable", 0)),
            "trades": tr, "orders": od, "live_allowed": bool(self.cfg.get("allow_live")), "t": int(time.time() * 1000),
        }
        ids = {t["id"] for t in tr}
        closed = self.known - ids
        self.known = ids
        for tid in closed:
            await self._journal_closed(tid)
        return self.snapshot

    async def _journal_closed(self, tid: str) -> None:
        try:
            t = (await self._req("GET", f"/trades/{tid}")).get("trade", {})
        except Exception:
            return
        if t.get("state") == "CLOSED":
            entry = self.core.journal.add_oanda(t)
            if entry:
                self.core.hub.broadcast(["j", entry])

    async def sync_history(self) -> None:
        """Al collegamento: porta nel journal gli ultimi trade chiusi che non ci sono ancora."""
        try:
            d = await self._req("GET", "/trades?state=CLOSED&count=100")
        except Exception:
            return
        for t in reversed(d.get("trades", [])):
            self.core.journal.add_oanda(t)

    async def run(self) -> None:
        ib = self.cfg.get("ibkr") or {}
        if ib.get("auto") and self.broker == "ibkr":
            try:
                await self.ib.connect(ib.get("host", "127.0.0.1"), int(ib.get("port", 7497)), int(ib.get("client_id", 27)))
            except Exception as exc:
                self.ib.message = str(getattr(exc, "detail", exc))
        while True:
            if self.broker == "ibkr":
                try:
                    snap = await self.ib.refresh()
                except Exception as exc:
                    snap = {"connected": self.ib.connected(), "broker": "ibkr", "error": str(getattr(exc, "detail", exc))}
                if snap.get("connected") or self.snapshot.get("connected") or snap.get("error"):
                    self.snapshot = snap
                    self.core.hub.broadcast(["x", self.snapshot])
                await asyncio.sleep(1)
                continue
            cli = self.client()
            if cli is not None:
                try:
                    if self._synced_for != cli.token:
                        self._synced_for = cli.token
                        await self.sync_history()
                    await self.refresh()
                except Exception as exc:
                    self.snapshot = {"connected": True, "error": str(getattr(exc, "detail", exc))}
                self.core.hub.broadcast(["x", self.snapshot])
            elif self.snapshot.get("connected"):
                self.snapshot = {"connected": False}
                self.core.hub.broadcast(["x", self.snapshot])
            await asyncio.sleep(2)
