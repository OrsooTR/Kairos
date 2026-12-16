"""Tradovate / NinjaTrader (API Tradovate): token REST, WebSocket di trading (conti, ordini, posizioni, eseguiti)
e WebSocket dei dati (quote, book, tick e barre). Servono le credenziali API (CID e Secret) che Tradovate rilascia
con l'abbonamento API Access."""
from __future__ import annotations

import asyncio
import json
import time
import uuid

import httpx
import websockets

from .base import Connector, OrderError
from .model import Account, Contract, make_contract
from .projectx import _iso_ms

OTYPE = {"market": "Market", "limit": "Limit", "stop": "Stop", "stoplimit": "StopLimit", "trail": "TrailingStop", "mit": "MIT"}
OTYPE_BACK = {v: k for k, v in OTYPE.items()}
OSTATUS = {"PendingNew": "pending", "Working": "working", "Filled": "filled", "Canceled": "cancelled", "Rejected": "rejected", "Expired": "cancelled",
           "Suspended": "working", "PendingCancel": "working", "PendingReplace": "working", "Completed": "filled"}
TIF = {"day": "Day", "gtc": "GTC", "ioc": "IOC", "fok": "FOK"}


class _Sock:
    """WebSocket Tradovate: frame o/h/a/c, richieste 'endpoint\\nid\\n\\nbody', heartbeat '[]' ogni 2,5 s."""

    def __init__(self, url: str, token_fn, on_event, on_open, name: str):
        self.url, self.token_fn, self.on_event, self.on_open, self.name = url, token_fn, on_event, on_open, name
        self.ws = None
        self.rid = 0
        self.pending: dict[int, asyncio.Future] = {}
        self.state, self.message = "off", ""
        self.stop = False

    async def run(self) -> None:
        delay = 1.0
        while not self.stop:
            self.state = "connecting"
            try:
                async with websockets.connect(self.url, ping_interval=None, max_size=2**24, open_timeout=15) as ws:
                    self.ws = ws
                    hb = asyncio.create_task(self._hb(ws))
                    try:
                        async for raw in ws:
                            raw = raw.decode() if isinstance(raw, bytes) else raw
                            if not raw:
                                continue
                            k = raw[0]
                            if k == "o":
                                asyncio.create_task(self._auth())
                            elif k == "a":
                                for m in json.loads(raw[1:]):
                                    self._handle(m)
                            elif k == "c":
                                break
                    finally:
                        hb.cancel()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.state, self.message = "error", f"{self.name}: {type(exc).__name__}: {exc}"
            self.ws = None
            for f in self.pending.values():
                if not f.done():
                    f.add_done_callback(lambda x: x.exception())
                    f.set_exception(ConnectionError(f"{self.name} disconnesso"))
            self.pending.clear()
            if self.stop:
                break
            await asyncio.sleep(delay)
            delay = min(delay * 2, 20)

    async def _auth(self) -> None:
        try:
            await self.request("authorize", self.token_fn(), raw_body=True)
            self.state, self.message = "live", ""
            if self.on_open:
                await self.on_open()
        except Exception as exc:
            self.state, self.message = "error", f"{self.name}: autorizzazione rifiutata ({exc})"

    async def _hb(self, ws) -> None:
        while True:
            await asyncio.sleep(2.5)
            await ws.send("[]")

    def _handle(self, m: dict) -> None:
        if "i" in m and m.get("i") in self.pending:
            f = self.pending.pop(m["i"])
            if not f.done():
                if m.get("s") == 200:
                    f.set_result(m.get("d"))
                else:
                    f.set_exception(OrderError(str(m.get("d") or m.get("s"))))
            return
        if "e" in m:
            try:
                self.on_event(m["e"], m.get("d") or {})
            except Exception as exc:
                self.message = f"evento {m['e']}: {type(exc).__name__}: {exc}"

    async def request(self, endpoint: str, body=None, raw_body: bool = False, query: str = "", timeout: float = 10):
        if self.ws is None:
            raise ConnectionError(f"{self.name} non connesso")
        self.rid += 1
        rid = self.rid
        fut = asyncio.get_running_loop().create_future()
        self.pending[rid] = fut
        payload = body if raw_body else (json.dumps(body) if body is not None else "")
        await self.ws.send(f"{endpoint}\n{rid}\n{query}\n{payload}")
        return await asyncio.wait_for(fut, timeout=timeout)

    async def close(self) -> None:
        self.stop = True
        if self.ws is not None:
            try:
                await self.ws.close()
            except Exception:
                pass


class Tradovate(Connector):
    kind = "tradovate"
    label = "Tradovate"
    native_types = {"market", "limit", "stop", "stoplimit", "trail", "mit"}
    pushes_positions = True

    @staticmethod
    def info() -> dict:
        return {"label": "Tradovate / NinjaTrader", "desc": "Conti Tradovate e NinjaTrader e le prop su Tradovate. Dati CME con book e ordini.",
                "fields": [{"k": "user", "l": "Nome utente"}, {"k": "password", "l": "Password", "secret": True},
                           {"k": "env", "l": "Ambiente", "opts": [["demo", "Demo / evaluation"], ["live", "Live / funded"]], "def": "demo"},
                           {"k": "cid", "l": "CID (API Access)"}, {"k": "sec", "l": "Secret (API Access)", "secret": True},
                           {"k": "app_id", "l": "Nome app", "def": "Kairos", "adv": True}],
                "note": "Le chiavi CID e Secret si creano su Tradovate in Impostazioni → API Access (serve l'abbonamento API). I dati CME richiedono l'abbonamento ai dati sul conto."}

    def __init__(self, mgr, cid, cfg):
        super().__init__(mgr, cid, cfg)
        self.label = cfg.get("label") or "Tradovate"
        env = "live" if cfg.get("env") == "live" else "demo"
        self.rest = cfg.get("rest") or f"https://{env}.tradovateapi.com/v1"
        self.ws_url = cfg.get("ws") or f"wss://{env}.tradovateapi.com/v1/websocket"
        self.md_url = cfg.get("md_ws") or ("wss://md.tradovateapi.com/v1/websocket" if env == "live" else "wss://md-demo.tradovateapi.com/v1/websocket")
        self.env = env
        self.token = self.md_token = ""
        self.user_id = None
        self.user_name = cfg.get("user", "")
        self.exp = 0.0
        self.trade: _Sock | None = None
        self.md: _Sock | None = None
        self.by_cid: dict[int, str] = {}       # contractId -> key
        self.charts: dict[int, dict] = {}      # id chart -> raccolta barre/tick
        self.tick_sub: dict[str, int] = {}     # key -> id del grafico a tick in tempo reale
        self.subs: set[str] = set()
        self.order_ver: dict[int, dict] = {}

    async def _token(self) -> None:
        body = {"name": self.cfg.get("user", ""), "password": self.cfg.get("password", ""), "appId": self.cfg.get("app_id") or "Kairos",
                "appVersion": "1.0", "cid": int(self.cfg.get("cid") or 0), "sec": self.cfg.get("sec", ""),
                "deviceId": self.cfg.get("device_id") or str(uuid.uuid5(uuid.NAMESPACE_DNS, "kairos-" + self.cfg.get("user", "")))}
        async with httpx.AsyncClient(timeout=20) as http:
            for _ in range(4):
                r = await http.post(f"{self.rest}/auth/accesstokenrequest", json=body)
                d = r.json() if r.content else {}
                if d.get("p-ticket"):
                    # limite anti-bot di Tradovate: attesa indicata e nuovo tentativo con il ticket
                    body["p-ticket"] = d["p-ticket"]
                    await asyncio.sleep(min(60, float(d.get("p-time") or 5)))
                    if d.get("p-captcha"):
                        raise OrderError("Tradovate chiede un captcha: accedi una volta dal sito Tradovate e riprova")
                    continue
                if d.get("errorText") or not d.get("accessToken"):
                    raise OrderError(d.get("errorText") or "accesso Tradovate non riuscito: controlla utente, password, CID e Secret")
                self.token, self.md_token = d["accessToken"], d.get("mdAccessToken") or d["accessToken"]
                self.user_id = d.get("userId")
                self.user_name = d.get("name") or self.user_name
                self.exp = _iso_ms(d.get("expirationTime")) / 1000 if d.get("expirationTime") else time.time() + 80 * 60
                return
        raise OrderError("Tradovate non ha concesso l'accesso dopo vari tentativi")

    async def connect(self) -> None:
        self.state = "connecting"
        await self._token()
        self.trade = _Sock(self.ws_url, lambda: self.token, self._on_trade, self._open_trade, "conto")
        self.md = _Sock(self.md_url, lambda: self.md_token, self._on_md, self._open_md, "dati")
        self.spawn(self.trade.run())
        self.spawn(self.md.run())
        self.spawn(self._renew())
        for _ in range(100):
            if self.trade.state == "live":
                break
            if self.trade.state == "error" and "autorizzazione" in self.trade.message:
                raise OrderError(self.trade.message)
            await asyncio.sleep(0.1)
        self.state = "live"

    async def close(self) -> None:
        for s in (self.trade, self.md):
            if s:
                await s.close()
        await super().close()

    async def _renew(self) -> None:
        while True:
            await asyncio.sleep(2)
            if time.time() > self.exp - 15 * 60 and time.time() - getattr(self, "_renew_t", 0) > 60:
                self._renew_t = time.time()
                try:
                    async with httpx.AsyncClient(timeout=15) as http:
                        r = await http.get(f"{self.rest}/auth/renewaccesstoken", headers={"Authorization": f"Bearer {self.token}"})
                        d = r.json()
                        if d.get("accessToken"):
                            self.token = d["accessToken"]
                            self.md_token = d.get("mdAccessToken") or self.md_token
                            self.exp = _iso_ms(d.get("expirationTime")) / 1000 if d.get("expirationTime") else time.time() + 80 * 60
                except Exception as exc:
                    self.message = f"rinnovo token: {exc}"
            socks = [x for x in (self.trade, self.md) if x]
            st = {x.state for x in socks}
            if st == {"live"}:
                if self.state != "live":
                    self.state, self.message = "live", ""
            elif "error" in st:
                self.state = "error"
                self.message = next((x.message for x in socks if x.state == "error"), self.message)

    async def _open_trade(self) -> None:
        d = await self.trade.request("user/syncrequest", {"users": [self.user_id]}, timeout=20)
        for a in (d or {}).get("accounts", []):
            self._account(a)
        for c in (d or {}).get("contracts", []):
            self._contract_entity(c)
        for b in (d or {}).get("cashBalances", []):
            self._cash(b)
        for ov in (d or {}).get("orderVersions", []):
            self.order_ver[ov.get("orderId")] = ov
        for o in (d or {}).get("orders", []):
            self._order(o)
        for p in (d or {}).get("positions", []):
            self._position(p)

    async def _open_md(self) -> None:
        for key in list(self.subs):
            await self._md_sub(key)

    # ---------------------------------------------------------- entita'
    def _account(self, a: dict) -> None:
        name = a.get("name") or str(a.get("id"))
        kind = "demo" if self.env == "demo" else "live"
        up = name.upper()
        if self.env == "demo" and any(s in up for s in ("EVAL", "APEX", "TPT", "PA")):
            kind = "eval"
        self.mgr.account(Account(id=f"{self.id}:{a['id']}", conn=self.id, native=a["id"], name=name, kind=kind, can_trade=bool(a.get("active", True))))

    def _cash(self, b: dict) -> None:
        acc = self.mgr.accounts.get(f"{self.id}:{b.get('accountId')}")
        if acc:
            acc.balance = float(b.get("amount") or acc.balance)
            acc.rpl = float(b.get("realizedPnL") or acc.rpl)
            self.mgr.dirty = True

    def _contract_entity(self, c: dict) -> Contract:
        ct = make_contract(c["name"], self.id, native=c["id"])
        self.by_cid[c["id"]] = ct.key
        self.mgr.add_contract(ct)
        return ct

    def _order(self, o: dict) -> None:
        ov = self.order_ver.get(o.get("id"), {})
        key = self.by_cid.get(o.get("contractId"))
        self.mgr.order_update(self.id, o["id"], status=OSTATUS.get(o.get("ordStatus"), "working"), price=ov.get("price"), stop=ov.get("stopPrice"),
                              qty=ov.get("orderQty"), account=f"{self.id}:{o.get('accountId')}", key=key, side=1 if o.get("action") == "Buy" else -1,
                              otype=OTYPE_BACK.get(ov.get("orderType"), "limit"))

    def _position(self, p: dict) -> None:
        key = self.by_cid.get(p.get("contractId"))
        if key:
            self.mgr.position(self.id, f"{self.id}:{p.get('accountId')}", key, int(p.get("netPos") or 0), float(p.get("netPrice") or 0))

    def _on_trade(self, e: str, d: dict) -> None:
        self.mark()
        if e != "props":
            return
        ent, et = d.get("entity") or {}, d.get("entityType")
        if et == "account":
            self._account(ent)
        elif et == "cashBalance":
            self._cash(ent)
        elif et == "contract":
            self._contract_entity(ent)
        elif et == "orderVersion":
            self.order_ver[ent.get("orderId")] = ent
            oid = self.mgr.by_native.get((self.id, str(ent.get("orderId"))))
            if oid:
                self.mgr.order_update(self.id, ent.get("orderId"), price=ent.get("price"), stop=ent.get("stopPrice"), qty=ent.get("orderQty"))
        elif et == "order":
            self._order(ent)
        elif et == "position":
            self._position(ent)
        elif et == "fill":
            self.mgr.fill(self.id, ent.get("orderId"), int(ent.get("qty") or 0), float(ent.get("price") or 0), _iso_ms(ent.get("timestamp")), str(ent.get("id")))
        elif et == "executionReport":
            st = OSTATUS.get(ent.get("ordStatus"))
            reason = ent.get("text") or ent.get("rejectReason") or ""
            self.mgr.order_update(self.id, ent.get("orderId"), status=st, filled=ent.get("cumQty"), avg=ent.get("avgPx"), reason=reason if st == "rejected" else "")

    # ---------------------------------------------------------- dati
    async def search(self, q: str) -> list[Contract]:
        if not self.trade or self.trade.state != "live":
            return []
        d = await self.trade.request("contract/suggest", None, query=f"t={q or 'NQ'}&l=20")
        return [self._contract_entity(c) for c in (d or [])]

    async def resolve(self, sym: str) -> Contract | None:
        try:
            d = await self.trade.request("contract/find", None, query=f"name={sym}")
        except Exception:
            d = None
        return self._contract_entity(d) if d and d.get("id") else await super().resolve(sym)

    async def _md_sub(self, key: str) -> None:
        sym = key.split(":", 1)[1]
        try:
            await self.md.request("md/subscribeQuote", {"symbol": sym})
            await self.md.request("md/subscribeDOM", {"symbol": sym})
            d = await self.md.request("md/getChart", {"symbol": sym, "chartDescription": {"underlyingType": "Tick", "elementSize": 1, "elementSizeUnit": "UnderlyingUnits", "withHistogram": False},
                                                      "timeRange": {"asMuchAsElements": 1}})
            if d:
                self.tick_sub[key] = d.get("realtimeId") or d.get("historicalId")
                info = {"key": key, "tick": True}       # condiviso: la fine dello storico arriva su un id, i tick nuovi sull'altro
                for cid in (d.get("historicalId"), d.get("realtimeId")):
                    if cid:
                        self.charts[cid] = info
        except Exception as exc:
            self.message = f"{sym}: {exc}"

    async def subscribe(self, c: Contract) -> None:
        self.subs.add(c.key)
        if isinstance(c.native, int):
            self.by_cid[c.native] = c.key
        if self.md and self.md.state == "live":
            await self._md_sub(c.key)

    async def unsubscribe(self, c: Contract) -> None:
        self.subs.discard(c.key)
        if self.md and self.md.state == "live":
            for ep in ("md/unsubscribeQuote", "md/unsubscribeDOM"):
                try:
                    await self.md.request(ep, {"symbol": c.sym})
                except Exception:
                    pass
            cid = self.tick_sub.pop(c.key, None)
            if cid:
                try:
                    await self.md.request("md/cancelChart", {"subscriptionId": cid})
                except Exception:
                    pass

    def _on_md(self, e: str, d: dict) -> None:
        self.mark()
        if e == "md":
            for q in d.get("quotes", []):
                key = self.by_cid.get(q.get("contractId"))
                if not key:
                    continue
                en = q.get("entries", {})
                self.mgr.md_quote(key, _iso_ms(q.get("timestamp")), (en.get("Bid") or {}).get("price"), (en.get("Offer") or {}).get("price"),
                                  (en.get("Bid") or {}).get("size"), (en.get("Offer") or {}).get("size"))
            for dm in d.get("doms", []):
                key = self.by_cid.get(dm.get("contractId"))
                if not key:
                    continue
                self.mgr.md_book(key, 1, [(x["price"], x["size"]) for x in dm.get("bids", [])], replace=True)
                self.mgr.md_book(key, -1, [(x["price"], x["size"]) for x in dm.get("offers", [])], replace=True)
        elif e == "chart":
            for ch in d.get("charts", []):
                info = self.charts.get(ch.get("id"))
                if not info:
                    continue
                if info.get("tick"):
                    self._ticks(info, ch)
                else:
                    info.setdefault("bars", []).extend(ch.get("bars", []))
                    if ch.get("eoh"):
                        f = info.get("fut")
                        if f and not f.done():
                            f.set_result(info["bars"])

    def _ticks(self, info: dict, ch: dict) -> None:
        """Grafico a tick: prezzo e tempo relativi a una base (bp, bt) in unita' di tick (ts)."""
        key = info["key"]
        bp, bt, ts = ch.get("bp"), ch.get("bt"), ch.get("ts")
        if bp is not None:
            info["bp"], info["bt"], info["ts"] = bp, bt, ts
        if not info.get("live"):
            # lo storico iniziale non e' un flusso di trade nuovi: si parte dopo la fine dello storico
            if ch.get("eoh"):
                info["live"] = True
            return
        bp, bt, ts = info.get("bp"), info.get("bt"), info.get("ts")
        if bp is None or not ts:
            return
        for t in ch.get("tks", []):
            p = (bp + t["p"]) * ts
            bid = (bp + t["b"]) * ts if t.get("b") is not None else None
            ask = (bp + t["a"]) * ts if t.get("a") is not None else None
            side = 1 if ask is not None and p >= ask else -1 if bid is not None and p <= bid else 0
            tm = bt + t["t"]
            self.mark(tm)
            self.mgr.md_trade(key, tm, p, float(t.get("s") or 0), side)

    async def bars(self, c: Contract, tf: int, limit: int, end: int | None) -> list[dict] | None:
        if not self.md or self.md.state != "live" or tf < 60:
            return None
        if tf >= 86400:
            desc = {"underlyingType": "DailyBar", "elementSize": max(1, tf // 86400), "elementSizeUnit": "UnderlyingUnits", "withHistogram": False}
        else:
            desc = {"underlyingType": "MinuteBar", "elementSize": tf // 60, "elementSizeUnit": "UnderlyingUnits", "withHistogram": False}
        tr = {"asMuchAsElements": min(limit, 5000)}
        if end:
            tr["closestTimestamp"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(end / 1000))
        fut = asyncio.get_running_loop().create_future()
        d = await self.md.request("md/getChart", {"symbol": c.sym, "chartDescription": desc, "timeRange": tr})
        hid, rid = (d or {}).get("historicalId"), (d or {}).get("realtimeId")
        info = {"key": c.key, "fut": fut, "bars": []}
        for i in (hid, rid):
            if i:
                self.charts[i] = info
        try:
            raw = await asyncio.wait_for(fut, timeout=20)
        finally:
            for i in (hid, rid):
                self.charts.pop(i, None)
            try:
                await self.md.request("md/cancelChart", {"subscriptionId": hid or rid})
            except Exception:
                pass
        out = {}
        for b in raw:
            t = int(_iso_ms(b["timestamp"]))
            out[t] = {"t": t, "o": b["open"], "h": b["high"], "l": b["low"], "c": b["close"], "v": float(b.get("upVolume", 0)) + float(b.get("downVolume", 0)),
                      "d": float(b.get("offerVolume", 0)) - float(b.get("bidVolume", 0))}
        return sorted(out.values(), key=lambda r: r["t"])[-limit:]

    # ---------------------------------------------------------- ordini
    async def place(self, o, c, acc) -> None:
        body = {"accountSpec": self.user_name, "accountId": acc.native, "action": "Buy" if o.side > 0 else "Sell", "symbol": c.sym, "orderQty": o.qty,
                "orderType": OTYPE[o.type], "timeInForce": TIF.get(o.tif, "Day"), "isAutomated": False}
        if o.type in ("limit", "stoplimit"):
            body["price"] = o.price
        if o.type in ("stop", "stoplimit", "mit"):
            body["stopPrice"] = o.stop
        if o.type == "trail":
            body["stopPrice"] = o.stop
            body["pegDifference"] = o.side * (o.trail or 0)   # vendita: stop sotto il prezzo, acquisto: sopra
        d = await self.trade.request("order/placeorder", body)
        if not d or d.get("failureReason"):
            raise OrderError((d or {}).get("failureText") or (d or {}).get("failureReason") or "ordine rifiutato")
        o.native = d.get("orderId")
        self.mgr.bind_native(self.id, o.native, o.id)

    async def cancel(self, o, c, acc) -> None:
        d = await self.trade.request("order/cancelorder", {"orderId": o.native, "isAutomated": False})
        if d and d.get("failureReason"):
            raise OrderError(d.get("failureText") or d["failureReason"])

    async def modify(self, o, c, acc, qty, price, stop) -> None:
        body = {"orderId": o.native, "orderQty": qty, "orderType": OTYPE[o.type], "isAutomated": False}
        if o.type in ("limit", "stoplimit") and price is not None:
            body["price"] = price
        if o.type in ("stop", "stoplimit", "mit", "trail") and stop is not None:
            body["stopPrice"] = stop
        d = await self.trade.request("order/modifyorder", body)
        if d and d.get("failureReason"):
            raise OrderError(d.get("failureText") or d["failureReason"])

    async def flatten(self, acc, c) -> bool:
        if not isinstance(c.native, int):
            return False
        await self.trade.request("order/liquidateposition", {"accountId": acc.native, "contractId": c.native, "admin": False})
        return True
