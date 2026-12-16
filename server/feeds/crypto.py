"""Crypto su richiesta da Binance: tutte le coppie spot e tutti i perpetual USDⓈ-M, gratis.

Trade con lato aggressore, book a 20 livelli e storico candele per ogni simbolo. Il websocket si iscrive
e si disiscrive da solo ai simboli aperti in un grafico o in watchlist.
"""
from __future__ import annotations

import asyncio
import json
import math
import time

import httpx
import websockets

from ..bars import bars_from_records, resample
from .base import Feed, best_base, now_ms

INTERVALS = {60: "1m", 180: "3m", 300: "5m", 900: "15m", 1800: "30m", 3600: "1h", 7200: "2h", 14400: "4h",
             21600: "6h", 28800: "8h", 43200: "12h", 86400: "1d", 259200: "3d", 604800: "1w"}
QUOTES_SPOT = ("USDT", "USDC", "FDUSD", "BTC", "ETH", "EUR")
COIN = {"BTC": "Bitcoin", "ETH": "Ethereum", "SOL": "Solana", "BNB": "BNB", "XRP": "XRP", "DOGE": "Dogecoin", "ADA": "Cardano", "AVAX": "Avalanche",
        "TRX": "Tron", "LINK": "Chainlink", "DOT": "Polkadot", "LTC": "Litecoin", "BCH": "Bitcoin Cash", "TON": "Toncoin", "SUI": "Sui", "NEAR": "Near",
        "APT": "Aptos", "ARB": "Arbitrum", "OP": "Optimism", "PEPE": "Pepe", "SHIB": "Shiba Inu", "UNI": "Uniswap", "ATOM": "Cosmos", "XLM": "Stellar",
        "ETC": "Ethereum Classic", "FIL": "Filecoin", "AAVE": "Aave", "INJ": "Injective", "HBAR": "Hedera", "ICP": "Internet Computer", "XAU": "Oro (tokenizzato)",
        "PAXG": "PAX Gold", "XAUT": "Tether Gold", "WLD": "Worldcoin", "TIA": "Celestia", "SEI": "Sei", "RNDR": "Render", "RENDER": "Render", "FET": "Fetch.ai",
        "ENA": "Ethena", "JUP": "Jupiter", "WIF": "dogwifhat", "BONK": "Bonk", "TAO": "Bittensor", "HYPE": "Hyperliquid", "TRUMP": "Trump"}


def _digits(tick: float) -> int:
    return max(0, min(10, int(round(-math.log10(tick))))) if tick > 0 else 2


class _BinanceAll(Feed):
    market = "spot"
    rest = "https://api.binance.com"
    exinfo = "/api/v3/exchangeInfo"
    klines_path = "/api/v3/klines"
    agg_path = "/api/v3/aggTrades"
    ticker = "/api/v3/ticker/24hr"
    max_k = 1000

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.catalog: dict[str, dict] = {}
        self.pop: dict[str, float] = {}
        self.cat_t = 0.0
        self.subscribed: dict[str, set[str]] = {}
        self.sockets: dict[str, object] = {}

    # ---------------------------------------------------------------- catalogo
    def _accept(self, s: dict) -> bool:
        return s.get("status") == "TRADING" and s.get("quoteAsset") in QUOTES_SPOT and s.get("isSpotTradingAllowed", True)

    async def refresh_catalog(self, force: bool = False) -> None:
        if not force and self.catalog and time.time() - self.cat_t < 6 * 3600:
            return
        async with httpx.AsyncClient(timeout=30) as http:
            r = await http.get(self.rest + self.exinfo)
            r.raise_for_status()
            cat = {}
            for s in r.json().get("symbols", []):
                if not self._accept(s):
                    continue
                tick = next((float(f["tickSize"]) for f in s.get("filters", []) if f.get("filterType") == "PRICE_FILTER"), 0.01)
                cat[s["symbol"]] = {"base": s["baseAsset"], "quote": s["quoteAsset"], "tick": tick, "digits": _digits(tick)}
            try:
                t = await http.get(self.rest + self.ticker)
                if t.status_code == 200:
                    self.pop = {x["symbol"]: float(x.get("quoteVolume") or 0) for x in t.json()}
            except Exception:
                pass
        self.catalog, self.cat_t = cat, time.time()

    def entries(self) -> list[dict]:
        out = []
        for s, v in self.catalog.items():
            base = v["base"]
            out.append({"key": f"{self.name}:{s}", "sym": s, "name": f"{COIN.get(base, base)} / {v['quote']}", "cat": "perp" if self.market == "perp" else "crypto",
                        "sub": v["quote"], "venue": "Binance" + (" Futures" if self.market == "perp" else ""), "icon": {"t": "coin", "a": base},
                        "live": True, "pop": self.pop.get(s, 0.0), "digits": v["digits"], "tick": v["tick"]})
        return out

    def info(self, s: str) -> dict | None:
        v = self.catalog.get(s)
        if not v:
            return None
        kind = "perpetual" if self.market == "perp" else "spot"
        return {"key": f"{self.name}:{s}", "name": s, "venue": "Binance", "desc": f"{COIN.get(v['base'], v['base'])} / {v['quote']} {kind} Binance (trade e book reali)",
                "tick": v["tick"], "digits": v["digits"], "trades": True, "book": True, "live": True, "cat": "perp" if self.market == "perp" else "crypto",
                "icon": {"t": "coin", "a": v["base"]}}

    def symbols(self):
        return []

    def status(self):
        st = super().status()
        st["catalog"] = len(self.catalog)
        st["following"] = sorted(self.hub.wanted(self.name))
        return st

    # ---------------------------------------------------------------- websocket
    def streams_for(self, sym: str) -> dict[str, list[str]]:
        s = sym.lower()
        return {"all": [f"{s}@aggTrade", f"{s}@bookTicker", f"{s}@depth20@100ms"]}

    def ws_urls(self) -> dict[str, str]:
        return {"all": "wss://stream.binance.com:9443/stream"}

    async def start(self):
        try:
            await self.refresh_catalog(force=True)
        except Exception as exc:
            self.state, self.message = "error", f"elenco simboli: {type(exc).__name__}"
        await asyncio.gather(*(self._run(name, url) for name, url in self.ws_urls().items()))

    async def _run(self, name: str, url: str) -> None:
        mid = 0
        while True:
            want = {x for x in self.hub.wanted(self.name) if x in self.catalog}
            if not want:
                self.state, self.message = "idle", f"{len(self.catalog)} simboli disponibili · nessuno aperto"
                await asyncio.sleep(1.5)
                try:
                    await self.refresh_catalog()
                except Exception:
                    pass
                continue
            try:
                async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_size=2**22) as ws:
                    self.subscribed[name] = set()
                    reader = asyncio.create_task(self._read(ws))
                    try:
                        while not reader.done():
                            want = {x for x in self.hub.wanted(self.name) if x in self.catalog}
                            cur = self.subscribed[name]
                            add, rem = want - cur, cur - want
                            if add:
                                mid += 1
                                await ws.send(json.dumps({"method": "SUBSCRIBE", "params": [p for s in add for p in self.streams_for(s)[name]], "id": mid}))
                                cur |= add
                            if rem:
                                mid += 1
                                await ws.send(json.dumps({"method": "UNSUBSCRIBE", "params": [p for s in rem for p in self.streams_for(s)[name]], "id": mid}))
                                cur -= rem
                            if not cur:
                                break
                            self.state, self.message = "live", f"{len(cur)} simboli seguiti su {len(self.catalog)}"
                            await asyncio.sleep(1.0)
                    finally:
                        reader.cancel()
            except Exception as exc:
                self.state, self.message = "error", f"{type(exc).__name__}: {exc}"
                await asyncio.sleep(3)

    async def _read(self, ws) -> None:
        async for raw in ws:
            msg = json.loads(raw)
            stream, d = msg.get("stream"), msg.get("data")
            if not stream or d is None:
                continue
            sym = stream.split("@", 1)[0].upper()
            key = f"{self.name}:{sym}"
            if "@aggTrade" in stream:
                t = int(d["T"]); self.mark(t)
                self.hub.trade(key, t, float(d["p"]), float(d["q"]), -1 if d["m"] else 1, record=False)
            elif "@bookTicker" in stream:
                t = int(d.get("T") or d.get("E") or now_ms())
                self.hub.quote(key, t, float(d["b"]), float(d["a"]), record=False)
            elif "@depth" in stream:
                bids = d.get("bids") or d.get("b") or []
                asks = d.get("asks") or d.get("a") or []
                self.hub.book(key, int(d.get("T") or d.get("E") or now_ms()), [[float(p), float(q)] for p, q in bids if float(q) > 0], [[float(p), float(q)] for p, q in asks if float(q) > 0])
            elif "@forceOrder" in stream:
                o = d.get("o", {})
                price, qty = float(o.get("ap") or o.get("p") or 0), float(o.get("z") or o.get("q") or 0)
                if price > 0 and qty > 0:
                    self.hub.liq(key, int(o.get("T") or d.get("E") or now_ms()), price, qty, -1 if o.get("S") == "SELL" else 1)

    # ---------------------------------------------------------------- storico
    async def bars(self, sym, tf, limit, end):
        self.hub.pin(f"{self.name}:{sym}")
        base = tf if tf in INTERVALS else best_base(tf, list(INTERVALS))
        if base is None:
            t1 = end or now_ms()
            raw = await self.trades(sym, t1 - min(limit * tf, 7200) * 1000, t1)
            if not raw:
                return []
            import numpy as np
            from ..store import REC
            arr = np.zeros(len(raw), dtype=REC)
            a = np.array(raw, dtype=float)
            arr["t"], arr["p"], arr["q"], arr["side"] = a[:, 0], a[:, 1], a[:, 2], a[:, 3]
            arr["bid"] = np.nan; arr["ask"] = np.nan
            return bars_from_records(arr, tf, "trade")[-limit:]
        n = min(20000, limit * (tf // base))
        out: list = []
        end_t = end
        async with httpx.AsyncClient(timeout=15) as http:
            while len(out) < n:
                k = min(self.max_k, n - len(out))
                params = {"symbol": sym, "interval": INTERVALS[base], "limit": k}
                if end_t:
                    params["endTime"] = end_t
                r = await http.get(self.rest + self.klines_path, params=params)
                r.raise_for_status()
                rows = r.json()
                if not rows:
                    break
                out = rows + out
                if len(rows) < k:
                    break
                end_t = int(rows[0][0]) - 1
        bars = [{"t": int(r[0]), "o": float(r[1]), "h": float(r[2]), "l": float(r[3]), "c": float(r[4]), "v": float(r[5]), "bv": float(r[9])} for r in out]
        return (resample(bars, tf) if base != tf else bars)[-limit:]

    async def trades(self, sym, t0, t1):
        out: list[list] = []
        async with httpx.AsyncClient(timeout=15) as http:
            params = {"symbol": sym, "startTime": t0, "endTime": min(t1, t0 + 3_600_000 - 1), "limit": 1000}
            for _ in range(120):
                r = await http.get(self.rest + self.agg_path, params=params)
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


class BinanceSpotAll(_BinanceAll):
    name = "bspot"


class BinancePerpAll(_BinanceAll):
    name = "bperp"
    market = "perp"
    rest = "https://fapi.binance.com"
    exinfo = "/fapi/v1/exchangeInfo"
    klines_path = "/fapi/v1/klines"
    agg_path = "/fapi/v1/aggTrades"
    ticker = "/fapi/v1/ticker/24hr"
    max_k = 1500

    def _accept(self, s: dict) -> bool:
        return s.get("status") == "TRADING" and s.get("contractType") == "PERPETUAL" and s.get("quoteAsset") in ("USDT", "USDC")

    def streams_for(self, sym: str) -> dict[str, list[str]]:
        s = sym.lower()
        # dal 2026 Binance Futures separa i flussi: /market per trade e liquidazioni, /public per il book
        return {"market": [f"{s}@aggTrade", f"{s}@forceOrder"], "public": [f"{s}@bookTicker", f"{s}@depth20@100ms"]}

    def ws_urls(self) -> dict[str, str]:
        return {"market": "wss://fstream.binance.com/market/stream", "public": "wss://fstream.binance.com/public/stream"}
