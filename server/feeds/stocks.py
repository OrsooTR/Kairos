"""Azioni ed ETF USA su richiesta, da Alpaca (conto paper gratuito, chiavi in config.json).

Piano gratuito: prezzi in tempo reale dalla borsa IEX (trade e miglior bid/ask), storico candele dal 2016.
Il flusso gratuito segue al massimo 30 simboli insieme: Kairos tiene quelli aperti piu' di recente.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from datetime import datetime, timezone

import httpx
import websockets

from ..bars import resample
from .base import Feed, now_ms

DATA = "https://data.alpaca.markets"
TRADE = {"paper": "https://paper-api.alpaca.markets", "live": "https://api.alpaca.markets"}
WS = "wss://stream.data.alpaca.markets/v2/iex"
MAX_LIVE = 30
ETF_RE = re.compile(r"\bETF\b|iShares|SPDR|ProShares|Direxion|Select Sector|Invesco QQQ|Vanguard .*(Index|ETF)|\bTrust ETF\b|VanEck|Global X|WisdomTree|ARK ", re.I)
POPULAR = ["SPY", "QQQ", "AAPL", "NVDA", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "GLD", "SLV", "GDX", "IWM", "DIA", "TLT", "AVGO", "AMD", "NFLX",
           "JPM", "V", "MA", "XOM", "BRK.B", "LLY", "UNH", "COST", "PLTR", "SMH", "XLE", "XLF", "UUP", "USO", "GDXJ", "NEM", "IAU", "COIN", "MSTR"]


def _ts(s: str) -> int:
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)


def _tf(tf: int) -> tuple[str, int] | None:
    """Timeframe Kairos -> timeframe Alpaca (e barra di base da ricampionare)."""
    if tf < 60:
        return None
    m = tf // 60
    if tf % 60 == 0 and m < 60:
        return f"{m}Min", tf
    if tf % 3600 == 0 and tf < 86400:
        return f"{tf // 3600}Hour", tf
    if tf == 86400:
        return "1Day", tf
    if tf == 604800:
        return "1Week", tf
    return "1Min", 60


class StocksFeed(Feed):
    name = "us"

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.root_cfg: dict = {}
        self.catalog: dict[str, dict] = {}
        self.cat_t = 0.0
        self.recent: dict[str, float] = {}

    def keys(self):
        a = (self.root_cfg.get("sources", {}) or {}).get("alpaca", {}) or {}
        k, s = (a.get("key") or "").strip(), (a.get("secret") or "").strip()
        return ({"APCA-API-KEY-ID": k, "APCA-API-SECRET-KEY": s}, a.get("env") or "paper") if k and s else (None, None)

    async def refresh_catalog(self, force: bool = False) -> None:
        h, env = self.keys()
        if not h:
            self.catalog = {}
            return
        if not force and self.catalog and time.time() - self.cat_t < 12 * 3600:
            return
        async with httpx.AsyncClient(timeout=40, headers=h) as http:
            r = await http.get(f"{TRADE[env]}/v2/assets", params={"status": "active", "asset_class": "us_equity"})
            r.raise_for_status()
            cat = {}
            for a in r.json():
                if not a.get("tradable") or a.get("exchange") in ("OTC", "CRYPTO"):
                    continue
                name = a.get("name") or a["symbol"]
                cat[a["symbol"]] = {"name": name, "exch": a.get("exchange", ""), "etf": bool(ETF_RE.search(name))}
        self.catalog, self.cat_t = cat, time.time()

    def entries(self) -> list[dict]:
        out = []
        if not self.catalog:
            # senza chiavi Alpaca: i titoli piu' seguiti restano cercabili, con l'indicazione del conto da collegare
            etfs = {"SPY", "QQQ", "GLD", "SLV", "GDX", "IWM", "DIA", "TLT", "SMH", "XLE", "XLF", "UUP", "USO", "GDXJ", "IAU"}
            for k, s in enumerate(POPULAR):
                out.append({"key": f"us:{s}", "sym": s, "name": s, "cat": "etf" if s in etfs else "stock", "sub": "USA", "venue": "Alpaca IEX",
                            "icon": {"t": "tick", "a": s}, "live": False, "needs": "alpaca", "pop": (len(POPULAR) - k) * 1e9})
            return out
        for s, v in self.catalog.items():
            pop = (len(POPULAR) - POPULAR.index(s)) * 1e9 if s in POPULAR else 0.0
            out.append({"key": f"us:{s}", "sym": s, "name": v["name"], "cat": "etf" if v["etf"] else "stock", "sub": v["exch"], "venue": "Alpaca IEX",
                        "icon": {"t": "tick", "a": s}, "live": True, "pop": pop})
        return out

    def info(self, s: str) -> dict | None:
        v = self.catalog.get(s)
        if not v:
            return None
        return {"key": f"us:{s}", "name": s, "venue": v["exch"] or "USA", "desc": f"{v['name']} · {v['exch']} · Alpaca (IEX tempo reale)", "tick": 0.01, "digits": 2,
                "trades": True, "book": False, "live": True, "cat": "etf" if v["etf"] else "stock", "icon": {"t": "tick", "a": s}}

    def symbols(self):
        return []

    def status(self):
        st = super().status()
        st["catalog"] = len(self.catalog)
        st["following"] = sorted(self.hub.wanted("us"))
        if not self.keys()[0]:
            st["message"] = "collega Alpaca (gratis) per azioni ed ETF USA"
        return st

    def _want(self) -> set[str]:
        now = time.time()
        for s in self.hub.wanted("us"):
            self.recent[s] = now
        live = [s for s, _ in sorted(self.recent.items(), key=lambda x: -x[1]) if s in self.hub.wanted("us")]
        return set(live[:MAX_LIVE])

    async def start(self):
        while True:
            h, _ = self.keys()
            if not h:
                self.state, self.message = "off", "collega Alpaca (gratis) per azioni ed ETF USA"
                await asyncio.sleep(5)
                continue
            try:
                await self.refresh_catalog()
            except Exception as exc:
                self.state, self.message = "error", f"elenco titoli: {type(exc).__name__}"
                await asyncio.sleep(30)
                continue
            if not self._want():
                self.state, self.message = "idle", f"{len(self.catalog)} titoli disponibili · nessuno aperto"
                await asyncio.sleep(1.5)
                continue
            try:
                await self._stream(h)
            except Exception as exc:
                self.state, self.message = "error", f"{type(exc).__name__}: {exc}"
                await asyncio.sleep(5)

    async def _stream(self, h: dict) -> None:
        async with websockets.connect(WS, ping_interval=20, ping_timeout=20) as ws:
            await ws.send(json.dumps({"action": "auth", "key": h["APCA-API-KEY-ID"], "secret": h["APCA-API-SECRET-KEY"]}))
            cur: set[str] = set()

            async def reader():
                async for raw in ws:
                    for m in json.loads(raw):
                        T, s = m.get("T"), m.get("S")
                        if T == "error":
                            self.state, self.message = "error", f"Alpaca: {m.get('msg')}"
                        elif T == "t" and s:
                            t = _ts(m["t"]); self.mark(t)
                            self.hub.trade(f"us:{s}", t, float(m["p"]), float(m.get("s", 0)), 0, record=False)
                        elif T == "q" and s and m.get("bp") and m.get("ap"):
                            self.hub.quote(f"us:{s}", _ts(m["t"]), float(m["bp"]), float(m["ap"]), record=False)

            task = asyncio.create_task(reader())
            try:
                while not task.done():
                    want = self._want()
                    add, rem = want - cur, cur - want
                    if add:
                        await ws.send(json.dumps({"action": "subscribe", "trades": sorted(add), "quotes": sorted(add)}))
                        cur |= add
                    if rem:
                        await ws.send(json.dumps({"action": "unsubscribe", "trades": sorted(rem), "quotes": sorted(rem)}))
                        cur -= rem
                    if not cur:
                        return
                    if self.state != "error":
                        self.state, self.message = "live", f"IEX · {len(cur)} titoli seguiti su {len(self.catalog)}"
                    await asyncio.sleep(1.0)
            finally:
                task.cancel()

    async def bars(self, sym, tf, limit, end):
        self.hub.pin(f"us:{sym}")
        h, _ = self.keys()
        if not h:
            return None
        spec = _tf(tf)
        if not spec:
            return None
        atf, base = spec
        n = min(10000 * 3, limit * (tf // base))
        end_ms = end or now_ms()
        span = n * base * 1000 * (3.5 if base < 86400 else 1.6)  # le borse sono aperte ~6,5 ore al giorno
        params = {"timeframe": atf, "feed": "iex", "limit": 10000, "adjustment": "split", "sort": "asc",
                  "start": datetime.fromtimestamp((end_ms - span) / 1000, timezone.utc).isoformat().replace("+00:00", "Z"),
                  "end": datetime.fromtimestamp(end_ms / 1000, timezone.utc).isoformat().replace("+00:00", "Z")}
        out: list[dict] = []
        async with httpx.AsyncClient(timeout=20, headers=h) as http:
            for _ in range(5):
                r = await http.get(f"{DATA}/v2/stocks/{sym}/bars", params=params)
                r.raise_for_status()
                js = r.json()
                for b in js.get("bars") or []:
                    out.append({"t": _ts(b["t"]), "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"], "v": float(b.get("v", 0))})
                tok = js.get("next_page_token")
                if not tok:
                    break
                params["page_token"] = tok
        return (resample(out, tf) if base != tf else out)[-limit:]
