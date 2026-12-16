"""ProjectX Gateway (TopstepX e le prop su ProjectX): REST per conti, contratti, storico e ordini, SignalR per
quote, trade, book e aggiornamenti del conto. Serve l'abbonamento API di ProjectX (una chiave vale per tutte le
prop che usano ProjectX)."""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone

import httpx

from .base import Connector, OrderError
from .model import Account, Contract, make_contract
from .signalr import SignalR

TYPES = {"limit": 1, "market": 2, "stoplimit": 3, "stop": 4, "trail": 5}
STATUS = {0: "pending", 1: "working", 2: "filled", 3: "cancelled", 4: "cancelled", 5: "rejected", 6: "pending", 7: "working", 8: "working"}
TYPE_BACK = {1: "limit", 2: "market", 3: "stoplimit", 4: "stop", 5: "trail", 6: "limit", 7: "limit"}
UNITS = [(1, 1), (60, 2), (3600, 3), (86400, 4), (604800, 5)]


def _iso_ms(s) -> float:
    if not s:
        return time.time() * 1000
    try:
        s = str(s).replace("Z", "+00:00")
        if "." in s:
            head, rest = s.split(".", 1)
            frac = "".join(ch for ch in rest if ch.isdigit())[:6]
            tz = rest[len("".join(ch for ch in rest if ch.isdigit())):]
            s = f"{head}.{frac}{tz}"
        d = datetime.fromisoformat(s)
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return d.timestamp() * 1000
    except Exception:
        return time.time() * 1000


class ProjectX(Connector):
    kind = "projectx"
    label = "ProjectX"
    native_types = {"market", "limit", "stop", "stoplimit", "trail"}
    pushes_positions = True

    @staticmethod
    def info() -> dict:
        return {"label": "ProjectX / TopstepX", "desc": "Topstep e le prop sulla piattaforma ProjectX. Dati in tempo reale con book e ordini.",
                "fields": [{"k": "user", "l": "Nome utente ProjectX"}, {"k": "api_key", "l": "API key (Impostazioni → API di ProjectX)", "secret": True},
                           {"k": "api_url", "l": "Indirizzo API", "def": "https://api.topstepx.com/api", "adv": True},
                           {"k": "rtc_url", "l": "Indirizzo tempo reale", "def": "https://rtc.topstepx.com/hubs", "adv": True}],
                "note": "Serve l'abbonamento API di ProjectX: la chiave si genera nella piattaforma della prop (TopstepX: Impostazioni → API)."}

    def __init__(self, mgr, cid, cfg):
        super().__init__(mgr, cid, cfg)
        self.label = cfg.get("label") or "ProjectX"
        self.api = (cfg.get("api_url") or "https://api.topstepx.com/api").rstrip("/")
        self.rtc = (cfg.get("rtc_url") or "https://rtc.topstepx.com/hubs").rstrip("/")
        self.token = ""
        self.http: httpx.AsyncClient | None = None
        self.market: SignalR | None = None
        self.user: SignalR | None = None
        self.by_id: dict[str, str] = {}      # contractId -> key
        self.acc_ids: list[int] = []
        self.subs: set[str] = set()

    async def _post(self, path: str, body: dict) -> dict:
        assert self.http is not None
        t0 = time.time()
        r = await self.http.post(self.api + path, json=body, headers={"Authorization": f"Bearer {self.token}"} if self.token else {})
        if r.status_code == 401:
            raise OrderError("sessione ProjectX scaduta o chiave non valida")
        if r.status_code == 429:
            raise OrderError("troppe richieste a ProjectX: attendi qualche secondo")
        r.raise_for_status()
        d = r.json()
        self.latency_ms = (time.time() - t0) * 1000 if self.latency_ms is None else self.latency_ms * 0.8 + (time.time() - t0) * 200
        if not d.get("success", True):
            raise OrderError(d.get("errorMessage") or f"errore ProjectX {d.get('errorCode')}")
        return d

    async def connect(self) -> None:
        self.state = "connecting"
        self.http = httpx.AsyncClient(timeout=15, headers={"accept": "text/plain", "Content-Type": "application/json"})
        d = await self._post("/Auth/loginKey", {"userName": self.cfg.get("user", ""), "apiKey": self.cfg.get("api_key", "")})
        self.token = d.get("token") or ""
        if not self.token:
            raise OrderError("accesso ProjectX non riuscito: controlla nome utente e API key")
        await self._accounts()
        self.market = SignalR(f"{self.rtc}/market", lambda: self.token, self._on_market, self._resub_market, "hub dati")
        self.user = SignalR(f"{self.rtc}/user", lambda: self.token, self._on_user, self._resub_user, "hub conto")
        self.spawn(self.market.run())
        self.spawn(self.user.run())
        self.spawn(self._keepalive())
        for _ in range(50):
            if self.market.state == "live":
                break
            await asyncio.sleep(0.1)
        self.state = "live"
        self.message = ""

    async def close(self) -> None:
        for h in (self.market, self.user):
            if h:
                await h.close()
        await super().close()
        if self.http:
            await self.http.aclose()

    async def _keepalive(self) -> None:
        """Stato della connessione dai due hub (si riconnettono da soli) e rinnovo del token ogni 6 ore."""
        last_validate = time.time()
        while True:
            await asyncio.sleep(2)
            if time.time() - last_validate > 6 * 3600:
                last_validate = time.time()
                try:
                    d = await self._post("/Auth/validate", {})
                    if d.get("newToken"):
                        self.token = d["newToken"]
                except Exception as exc:
                    self.message = f"rinnovo sessione: {exc}"
            hubs = [h for h in (self.market, self.user) if h]
            st = {h.state for h in hubs}
            if st == {"live"}:
                if self.state != "live":
                    self.state, self.message = "live", ""
            elif "error" in st:
                self.state = "error"
                self.message = next((h.message for h in hubs if h.state == "error"), self.message)

    async def _accounts(self) -> None:
        d = await self._post("/Account/search", {"onlyActiveAccounts": True})
        self.acc_ids = []
        for a in d.get("accounts", []):
            self.acc_ids.append(a["id"])
            name = a.get("name", str(a["id"]))
            # ProjectX segna 'simulated' i conti di valutazione e gli express funded simulati
            up = name.upper()
            kind = "eval" if a.get("simulated", True) else "live"
            if "PRAC" in up:
                kind = "sim"
            elif any(s in up for s in ("XFA", "EXPRESS", "FUNDED", "LIVE")):
                kind = "funded"        # conti finanziati: protetti dall'interruttore dei conti reali (modificabile nelle impostazioni)
            self.mgr.account(Account(id=f"{self.id}:{a['id']}", conn=self.id, native=a["id"], name=name, kind=kind, balance=float(a.get("balance") or 0),
                                     can_trade=bool(a.get("canTrade", True))))

    async def _resub_user(self) -> None:
        try:
            await self.user.invoke("SubscribeAccounts")
            for aid in self.acc_ids:
                for m in ("SubscribeOrders", "SubscribePositions", "SubscribeTrades"):
                    await self.user.invoke(m, aid)
        except Exception as exc:
            self.message = f"sottoscrizione conto: {exc}"

    async def _resub_market(self) -> None:
        for cid in list(self.subs):
            await self._sub_contract(cid)

    async def _sub_contract(self, cid: str) -> None:
        for m in ("SubscribeContractQuotes", "SubscribeContractTrades", "SubscribeContractMarketDepth"):
            try:
                await self.market.invoke(m, cid)
            except Exception as exc:
                self.message = f"{m}: {exc}"

    # ---------------------------------------------------------- contratti e storico
    def _contract(self, x: dict) -> Contract:
        sym = x.get("name") or x.get("symbolId", "")
        c = make_contract(sym, self.id, native=x["id"], name=x.get("description", ""), tick=float(x.get("tickSize") or 0), tick_value=float(x.get("tickValue") or 0))
        self.by_id[x["id"]] = c.key
        return c

    async def search(self, q: str) -> list[Contract]:
        d = await self._post("/Contract/search", {"searchText": q or "NQ", "live": False})
        return [self._contract(x) for x in d.get("contracts", []) if x.get("activeContract", True)]

    async def bars(self, c: Contract, tf: int, limit: int, end: int | None) -> list[dict] | None:
        unit, n = 2, max(1, tf // 60)
        for sec, u in reversed(UNITS):
            if tf % sec == 0:
                unit, n = u, tf // sec
                break
        t1 = (end or time.time() * 1000) / 1000
        t0 = t1 - tf * limit * (3 if tf < 86400 else 1.5)
        out: list[dict] = []
        page_end = t1
        for _ in range(6):
            d = await self._post("/History/retrieveBars", {
                "contractId": c.native, "live": False, "startTime": datetime.fromtimestamp(t0, timezone.utc).isoformat(),
                "endTime": datetime.fromtimestamp(page_end, timezone.utc).isoformat(), "unit": unit, "unitNumber": n, "limit": 20000, "includePartialBar": True})
            bars = d.get("bars", [])
            if not bars:
                break
            rows = [{"t": int(_iso_ms(b["t"])), "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"], "v": float(b.get("v") or 0)} for b in bars]
            out = rows + out
            first = min(r["t"] for r in rows) / 1000
            if len(bars) < 20000 or first <= t0:
                break
            page_end = first
        out = sorted({r["t"]: r for r in out}.values(), key=lambda r: r["t"])
        return out[-limit:]

    async def subscribe(self, c: Contract) -> None:
        self.subs.add(c.native)
        self.by_id[c.native] = c.key
        if self.market and self.market.state == "live":
            await self._sub_contract(c.native)

    async def unsubscribe(self, c: Contract) -> None:
        self.subs.discard(c.native)
        if self.market and self.market.state == "live":
            for m in ("UnsubscribeContractQuotes", "UnsubscribeContractTrades", "UnsubscribeContractMarketDepth"):
                try:
                    await self.market.send(m, c.native)
                except Exception:
                    pass

    # ---------------------------------------------------------- eventi in tempo reale
    @staticmethod
    def _items(arg):
        if isinstance(arg, dict) and "data" in arg:
            arg = arg["data"]
        return arg if isinstance(arg, list) else [arg]

    def _on_market(self, target: str, args: list) -> None:
        if not args:
            return
        cid = args[0] if isinstance(args[0], str) else None
        key = self.by_id.get(cid or "")
        data = args[1] if len(args) > 1 else args[0]
        if key is None:
            return
        self.mark()
        if target == "GatewayQuote":
            for q in self._items(data):
                self.mgr.md_quote(key, _iso_ms(q.get("timestamp") or q.get("lastUpdated")), q.get("bestBid"), q.get("bestAsk"))
        elif target == "GatewayTrade":
            for x in self._items(data):
                t = _iso_ms(x.get("timestamp"))
                self.mark(t)
                self.mgr.md_trade(key, t, float(x["price"]), float(x.get("volume") or 0), 1 if x.get("type") == 0 else -1)
        elif target == "GatewayDepth":
            bids, asks = [], []
            for x in self._items(data):
                ty = x.get("type")
                if ty == 6:
                    self.mgr.md_book_clear(key)
                    continue
                p, v = float(x.get("price") or 0), float(x.get("volume") or 0)
                if ty in (2, 4, 9):
                    bids.append((p, v))
                elif ty in (1, 3, 10):
                    asks.append((p, v))
            if bids:
                self.mgr.md_book(key, 1, bids)
            if asks:
                self.mgr.md_book(key, -1, asks)
        elif target == "GatewayMarketDataReplaced":
            self.message = "un'altra sessione con la stessa chiave ha preso i dati: riconnetto"
            self.state = "error"

    def _on_user(self, target: str, args: list) -> None:
        self.mark()
        for x in (self._items(args[0]) if args else []):
            if not isinstance(x, dict):
                continue
            if target == "GatewayUserAccount":
                aid = f"{self.id}:{x['id']}"
                acc = self.mgr.accounts.get(aid)
                if acc:
                    acc.balance = float(x.get("balance") or acc.balance)
                    acc.can_trade = bool(x.get("canTrade", acc.can_trade))
                    self.mgr.dirty = True
            elif target == "GatewayUserOrder":
                tag = x.get("customTag")
                if tag and tag in self.mgr.orders and self.mgr.orders[tag].native != x.get("id"):
                    self.mgr.bind_native(self.id, x["id"], tag)     # evento arrivato prima della risposta all'invio
                key = self.by_id.get(x.get("contractId", ""))
                st = STATUS.get(x.get("status"), "working")
                filled = int(x.get("fillVolume") or 0)
                if st == "working" and filled:
                    st = "partial"
                self.mgr.order_update(self.id, x["id"], status=st, filled=filled, avg=x.get("filledPrice") or 0, price=x.get("limitPrice"),
                                      stop=x.get("stopPrice"), qty=x.get("size"), account=f"{self.id}:{x.get('accountId')}", key=key,
                                      side=1 if x.get("side") == 0 else -1, otype=TYPE_BACK.get(x.get("type"), "limit"))
            elif target == "GatewayUserPosition":
                key = self.by_id.get(x.get("contractId", ""))
                if key:
                    q = int(x.get("size") or 0) * (1 if x.get("type") == 1 else -1)
                    self.mgr.position(self.id, f"{self.id}:{x.get('accountId')}", key, q, float(x.get("averagePrice") or 0))
            elif target == "GatewayUserTrade":
                if x.get("voided"):
                    continue
                self.mgr.fill(self.id, x.get("orderId"), int(x.get("size") or 0), float(x.get("price") or 0), _iso_ms(x.get("creationTimestamp")),
                              str(x.get("id")), float(x.get("fees") or 0) + float(x.get("commissions") or 0))

    # ---------------------------------------------------------- ordini
    async def place(self, o, c, acc) -> None:
        body = {"accountId": acc.native, "contractId": c.native, "type": TYPES[o.type], "side": 0 if o.side > 0 else 1, "size": o.qty,
                "limitPrice": o.price if o.type in ("limit", "stoplimit") else None,
                "stopPrice": o.stop if o.type in ("stop", "stoplimit") else None,
                "trailPrice": o.trail if o.type == "trail" else None, "customTag": o.id}
        d = await self._post("/Order/place", body)
        o.native = d.get("orderId")
        self.mgr.bind_native(self.id, o.native, o.id)

    async def cancel(self, o, c, acc) -> None:
        await self._post("/Order/cancel", {"accountId": acc.native, "orderId": int(o.native)})

    async def modify(self, o, c, acc, qty, price, stop) -> None:
        body = {"accountId": acc.native, "orderId": int(o.native), "size": qty}
        if o.type in ("limit", "stoplimit") and price is not None:
            body["limitPrice"] = price
        if o.type in ("stop", "stoplimit", "trail") and stop is not None:
            body["stopPrice"] = stop
        await self._post("/Order/modify", body)

    async def flatten(self, acc, c) -> bool:
        await self._post("/Position/closeContract", {"accountId": acc.native, "contractId": c.native})
        return True
