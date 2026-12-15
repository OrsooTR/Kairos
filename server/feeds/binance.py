"""Binance USD-M futures: perpetual XAUUSDT (oro) con trade, book e storico gratuiti."""
from __future__ import annotations

import asyncio
import json

import httpx
import websockets

from ..bars import resample
from .base import Feed, best_base, now_ms

INTERVALS = {60: "1m", 180: "3m", 300: "5m", 900: "15m", 1800: "30m", 3600: "1h", 7200: "2h", 14400: "4h",
             21600: "6h", 28800: "8h", 43200: "12h", 86400: "1d", 259200: "3d", 604800: "1w"}


class BinanceFeed(Feed):
    name = "binance"

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.rest = cfg.get("rest", "https://fapi.binance.com").rstrip("/")
        self.info: dict[str, dict] = {}
        self.links: dict[str, str] = {}

    def key(self, s: str) -> str:
        return f"binance:{s}"

    def symbols(self):
        return [{
            "key": self.key(s), "name": s, "venue": "Binance", "desc": f"{s} perpetual Binance (trade e book reali)",
            "tick": self.info.get(s, {}).get("tick", 0.01), "digits": self.info.get(s, {}).get("digits", 2),
            "trades": True, "book": True, "live": True,
        } for s in self.cfg.get("symbols", [])]

    async def _exchange_info(self, http: httpx.AsyncClient) -> None:
        try:
            r = await http.get(f"{self.rest}/fapi/v1/exchangeInfo")
            for s in r.json().get("symbols", []):
                if s["symbol"] in self.cfg.get("symbols", []):
                    tick = next((float(f["tickSize"]) for f in s["filters"] if f["filterType"] == "PRICE_FILTER"), 0.01)
                    self.info[s["symbol"]] = {"tick": tick, "digits": int(s.get("pricePrecision", 2))}
        except Exception as exc:
            self.message = f"exchangeInfo non disponibile: {exc}"

    async def start(self) -> None:
        syms = [s.lower() for s in self.cfg.get("symbols", [])]
        if not syms:
            return
        async with httpx.AsyncClient(timeout=10) as http:
            await self._exchange_info(http)
        # Dal 2026 Binance separa i flussi: /market per i trade, /public per book e best bid/ask
        market = "/".join(f"{s}@{k}" for s in syms for k in ("aggTrade", "forceOrder"))
        public = "/".join(f"{s}@{k}" for s in syms for k in ("bookTicker", "depth20@100ms"))
        self.links = {"trade": "connecting", "book": "connecting"}
        await asyncio.gather(
            self._run("trade", f"{self.cfg.get('ws_market', 'wss://fstream.binance.com/market/stream')}?streams={market}"),
            self._run("book", f"{self.cfg.get('ws_public', 'wss://fstream.binance.com/public/stream')}?streams={public}"),
        )

    async def _run(self, name: str, url: str) -> None:
        while True:
            self.links[name] = "connecting"
            self._sync_state()
            try:
                async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_size=2**22) as ws:
                    self.links[name] = "live"
                    self._sync_state()
                    async for raw in ws:
                        self._on(json.loads(raw))
            except Exception as exc:
                self.links[name] = "error"
                self.message = f"{name}: {type(exc).__name__}: {exc}"
                self._sync_state()
            await asyncio.sleep(3)

    def _sync_state(self) -> None:
        vals = set(self.links.values())
        self.state = "live" if vals == {"live"} else "error" if "error" in vals and "live" not in vals else "connecting" if "live" not in vals else "live"
        if self.state == "live" and vals == {"live"}:
            self.message = "trade e book collegati"
        elif "live" in vals:
            self.message = ", ".join(f"{k}: {v}" for k, v in self.links.items())

    def _on(self, msg: dict) -> None:
        d = msg.get("data", msg)
        e = d.get("e")
        if e == "forceOrder":
            o = d.get("o", {})
            if o.get("s"):
                price = float(o.get("ap") or o.get("p") or 0)
                qty = float(o.get("z") or o.get("q") or 0)
                if price > 0 and qty > 0:
                    # ordine forzato di vendita = posizione long liquidata
                    self.hub.liq(self.key(o["s"]), int(o.get("T") or d.get("E") or now_ms()), price, qty, -1 if o.get("S") == "SELL" else 1)
            return
        s = d.get("s")
        if not s:
            return
        key = self.key(s)
        if e == "aggTrade":
            t = int(d["T"])
            self.mark(t)
            self.hub.trade(key, t, float(d["p"]), float(d["q"]), -1 if d["m"] else 1)
        elif e == "bookTicker":
            t = int(d.get("T") or d.get("E") or now_ms())
            self.mark(t)
            self.hub.quote(key, t, float(d["b"]), float(d["a"]), record=False)
        elif e == "depthUpdate":
            t = int(d.get("T") or d.get("E"))
            bids = [[float(p), float(q)] for p, q in d.get("b", []) if float(q) > 0]
            asks = [[float(p), float(q)] for p, q in d.get("a", []) if float(q) > 0]
            self.hub.book(key, t, bids, asks)

    # ---------------------------------------------------------------- storico
    async def _klines(self, http, sym, interval, limit, end):
        out: list[list] = []
        end_t = end
        while len(out) < limit:
            n = min(1500, limit - len(out))
            params = {"symbol": sym, "interval": interval, "limit": n}
            if end_t:
                params["endTime"] = end_t
            r = await http.get(f"{self.rest}/fapi/v1/klines", params=params)
            r.raise_for_status()
            rows = r.json()
            if not rows:
                break
            out = rows + out
            if len(rows) < n:
                break
            end_t = int(rows[0][0]) - 1
        return out

    async def bars(self, sym, tf, limit, end):
        base = tf if tf in INTERVALS else best_base(tf, list(INTERVALS))
        if base is None:  # secondi: dai trade aggregati recenti
            span = min(limit * tf, 2 * 3600) * 1000
            t1 = end or now_ms()
            trades = await self.trades(sym, t1 - span, t1)
            from ..bars import bars_from_records
            import numpy as np
            from ..store import REC
            arr = np.zeros(len(trades), dtype=REC)
            if len(trades):
                a = np.array(trades, dtype=float)
                arr["t"], arr["p"], arr["q"], arr["side"] = a[:, 0], a[:, 1], a[:, 2], a[:, 3]
            arr["bid"] = np.nan
            arr["ask"] = np.nan
            return bars_from_records(arr, tf, "trade")[-limit:]
        n = min(20000, limit * (tf // base))
        async with httpx.AsyncClient(timeout=15) as http:
            rows = await self._klines(http, sym, INTERVALS[base], n, end)
        bars = [{"t": int(r[0]), "o": float(r[1]), "h": float(r[2]), "l": float(r[3]), "c": float(r[4]),
                 "v": float(r[5]), "bv": float(r[9])} for r in rows]
        return resample(bars, tf)[-limit:] if base != tf else bars

    async def trades(self, sym, t0, t1):
        """Trade aggregati storici [t, prezzo, qty, lato], paginati per id."""
        out: list[list] = []
        async with httpx.AsyncClient(timeout=15) as http:
            params = {"symbol": sym, "startTime": t0, "endTime": min(t1, t0 + 3_600_000 - 1), "limit": 1000}
            for _ in range(120):
                r = await http.get(f"{self.rest}/fapi/v1/aggTrades", params=params)
                r.raise_for_status()
                rows = r.json()
                for x in rows:
                    if x["T"] > t1:
                        return out
                    out.append([int(x["T"]), float(x["p"]), float(x["q"]), -1 if x["m"] else 1])
                if len(rows) < 1000:
                    nxt = params.get("endTime", t1) + 1 if "endTime" in params else None
                    if nxt is None or nxt >= t1:
                        return out
                    params = {"symbol": sym, "startTime": nxt, "endTime": min(t1, nxt + 3_600_000 - 1), "limit": 1000}
                else:
                    params = {"symbol": sym, "fromId": rows[-1]["a"] + 1, "limit": 1000}
        return out
