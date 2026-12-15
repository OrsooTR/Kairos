"""Bybit v5 linear: perpetual XAUUSDT con trade e book gratuiti."""
from __future__ import annotations

import asyncio
import json

import httpx
import websockets

from ..bars import resample
from .base import Feed, best_base, now_ms

INTERVALS = {60: "1", 180: "3", 300: "5", 900: "15", 1800: "30", 3600: "60", 7200: "120", 14400: "240",
             21600: "360", 43200: "720", 86400: "D", 604800: "W"}


class BybitFeed(Feed):
    name = "bybit"

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.rest = cfg.get("rest", "https://api.bybit.com").rstrip("/")
        self.books: dict[str, dict] = {}

    def key(self, s):
        return f"bybit:{s}"

    def symbols(self):
        return [{
            "key": self.key(s), "name": s, "venue": "Bybit", "desc": f"{s} perpetual Bybit (trade e book reali)",
            "tick": 0.01, "digits": 2, "trades": True, "book": True, "live": True,
        } for s in self.cfg.get("symbols", [])]

    async def start(self):
        syms = self.cfg.get("symbols", [])
        if not syms:
            return
        args = [f"{k}.{s}" for s in syms for k in ("publicTrade", "orderbook.50", "tickers", "allLiquidation")]
        while True:
            self.state, self.message = "connecting", self.cfg.get("ws")
            try:
                async with websockets.connect(self.cfg.get("ws"), ping_interval=None, max_size=2**22) as ws:
                    await ws.send(json.dumps({"op": "subscribe", "args": args}))
                    self.state = "live"
                    pinger = asyncio.create_task(self._ping(ws))
                    try:
                        async for raw in ws:
                            self._on(json.loads(raw))
                    finally:
                        pinger.cancel()
            except Exception as exc:
                self.state, self.message = "error", f"{type(exc).__name__}: {exc}"
            await asyncio.sleep(3)

    async def _ping(self, ws):
        while True:
            await asyncio.sleep(18)
            await ws.send(json.dumps({"op": "ping"}))

    def _on(self, msg):
        topic = msg.get("topic", "")
        if topic.startswith("allLiquidation."):
            sym = topic.split(".", 1)[1]
            for x in msg.get("data", []):
                p, q = float(x.get("p", 0)), float(x.get("v", 0))
                if p > 0 and q > 0:
                    # S = Buy: e' stata liquidata una posizione long
                    self.hub.liq(self.key(sym), int(x.get("T") or now_ms()), p, q, -1 if x.get("S") == "Buy" else 1)
            return
        if topic.startswith("publicTrade."):
            sym = topic.split(".", 1)[1]
            for x in msg.get("data", []):
                t = int(x["T"])
                self.mark(t)
                self.hub.trade(self.key(sym), t, float(x["p"]), float(x["v"]), 1 if x["S"] == "Buy" else -1)
        elif topic.startswith("orderbook."):
            sym = topic.split(".")[-1]
            d = msg.get("data", {})
            book = self.books.setdefault(sym, {"b": {}, "a": {}})
            if msg.get("type") == "snapshot":
                book["b"], book["a"] = {}, {}
            for side in ("b", "a"):
                for p, q in d.get(side, []):
                    if float(q) == 0:
                        book[side].pop(p, None)
                    else:
                        book[side][p] = float(q)
            bids = sorted(((float(p), q) for p, q in book["b"].items()), reverse=True)[:50]
            asks = sorted((float(p), q) for p, q in book["a"].items())[:50]
            t = int(msg.get("cts") or msg.get("ts") or now_ms())
            self.hub.book(self.key(sym), t, [list(x) for x in bids], [list(x) for x in asks])
            if bids and asks:
                self.hub.quote(self.key(sym), t, bids[0][0], asks[0][0], record=False)

    async def bars(self, sym, tf, limit, end):
        base = tf if tf in INTERVALS else best_base(tf, list(INTERVALS))
        if base is None:
            return None  # i secondi arrivano dall'archivio locale
        need = min(20000, limit * (tf // base))
        out: list[dict] = []
        end_t = end
        async with httpx.AsyncClient(timeout=15) as http:
            while len(out) < need:
                params = {"category": "linear", "symbol": sym, "interval": INTERVALS[base], "limit": min(1000, need - len(out))}
                if end_t:
                    params["end"] = end_t
                r = await http.get(f"{self.rest}/v5/market/kline", params=params)
                r.raise_for_status()
                rows = r.json().get("result", {}).get("list", [])
                if not rows:
                    break
                chunk = [{"t": int(x[0]), "o": float(x[1]), "h": float(x[2]), "l": float(x[3]), "c": float(x[4]), "v": float(x[5])}
                         for x in reversed(rows)]
                out = chunk + out
                if len(rows) < params["limit"]:
                    break
                end_t = chunk[0]["t"] - 1
        return resample(out, tf)[-limit:] if base != tf else out
