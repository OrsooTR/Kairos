"""Feed simulato: un perpetual con trade e book e uno spot con sole quote, per provare l'app offline."""
from __future__ import annotations

import asyncio
import math
import random

import numpy as np

from ..bars import resample
from .base import Feed, now_ms

SPOT, PERP = "XAUUSD", "XAUUSDT"


class DemoFeed(Feed):
    name = "demo"

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.rng = np.random.default_rng(7)
        self.basis = -2.4
        self.trades_mem: list[list] = []
        self.m1: list[dict] = []
        self._history()
        self.price = self.m1[-1]["c"]

    def symbols(self):
        return [
            {"key": f"demo:{SPOT}", "name": SPOT, "venue": "Demo", "desc": "Spot simulato (solo quote)",
             "tick": 0.01, "digits": 2, "trades": False, "book": False, "live": True},
            {"key": f"demo:{PERP}", "name": PERP, "venue": "Demo", "desc": "Perpetual simulato con trade e book",
             "tick": 0.01, "digits": 2, "trades": True, "book": True, "live": True},
        ]

    def _history(self):
        """30 giorni di barre 1m e 3 ore di trade sintetici coerenti."""
        now = now_ms()
        n = 30 * 1440
        t_end = (now // 60000) * 60000
        times = t_end - (n - 1 - np.arange(n)) * 60000
        hour = (times // 3_600_000) % 24
        vol = 0.35 + 0.65 * ((hour >= 7) & (hour <= 20))
        steps = self.rng.standard_t(4, n) * 0.55 * vol
        close = 2600 + np.cumsum(steps) + 40 * np.sin(np.arange(n) / 3000)
        opn = np.r_[close[0], close[:-1]]
        wig = np.abs(self.rng.normal(0, 0.45, (n, 2))) * vol[:, None]
        high = np.maximum(opn, close) + wig[:, 0]
        low = np.minimum(opn, close) - wig[:, 1]
        v = (self.rng.gamma(2.0, 40, n) * vol).round(2)
        bv = v * np.clip(0.5 + (close - opn) / (high - low + 1e-9) * 0.35, 0.05, 0.95)
        self.m1 = [{"t": int(times[i]), "o": float(opn[i]), "h": float(high[i]), "l": float(low[i]), "c": float(close[i]),
                    "v": float(v[i]), "bv": float(bv[i])} for i in range(n)]
        # trade sintetici sulle ultime 180 barre, coerenti con OHLC
        for b in self.m1[-180:]:
            k = int(self.rng.integers(60, 220))
            ts = np.sort(self.rng.integers(b["t"], b["t"] + 60000, k))
            path = np.interp(np.linspace(0, 1, k), [0, 0.33, 0.66, 1], [b["o"], b["h"] if b["c"] >= b["o"] else b["l"],
                             b["l"] if b["c"] >= b["o"] else b["h"], b["c"]])
            path += self.rng.normal(0, 0.05, k)
            path = np.clip(path, b["l"], b["h"])
            buy_p = b["bv"] / max(b["v"], 1e-9)
            for t, p in zip(ts, path):
                q = round(float(self.rng.lognormal(-0.3, 1.0)), 3)
                side = 1 if self.rng.random() < buy_p else -1
                self.trades_mem.append([int(t), round(float(p), 2), q, side])

    def _book(self, mid):
        bids = [[round(mid - 0.05 - i * 0.1, 2), round(float(self.rng.gamma(2, 3)) * (1 + (i % 10 == 0) * 6), 3)] for i in range(40)]
        asks = [[round(mid + 0.05 + i * 0.1, 2), round(float(self.rng.gamma(2, 3)) * (1 + (i % 10 == 0) * 6), 3)] for i in range(40)]
        return bids, asks

    async def start(self):
        self.state, self.message = "live", "dati simulati"
        drift = 0.0
        i = 0
        while True:
            await asyncio.sleep(random.uniform(0.05, 0.25))
            i += 1
            t = now_ms()
            drift = drift * 0.97 + random.gauss(0, 0.004)
            self.price += random.gauss(drift, 0.05)
            n = random.choice([1, 1, 1, 2, 3, 5])
            for _ in range(n):
                side = 1 if random.random() < 0.5 + drift * 12 else -1
                q = round(random.lognormvariate(-0.3, 1.0) * (8 if random.random() < 0.01 else 1), 3)
                p = round(self.price + side * 0.05, 2)
                self.trades_mem.append([t, p, q, side])
                self.mark(t)
                self.hub.trade(f"demo:{PERP}", t, p, q, side)
            mid = round(self.price, 2)
            self.hub.quote(f"demo:{PERP}", t, round(mid - 0.05, 2), round(mid + 0.05, 2), record=False)
            spot = mid + self.basis + random.gauss(0, 0.03)
            self.hub.quote(f"demo:{SPOT}", t, round(spot - 0.15, 2), round(spot + 0.15, 2))
            if i % 2 == 0:
                b, a = self._book(mid)
                self.hub.book(f"demo:{PERP}", t, b, a)
            if len(self.trades_mem) > 400_000:
                self.trades_mem = self.trades_mem[-300_000:]

    async def bars(self, sym, tf, limit, end):
        end = end or now_ms() + 1
        src = [b for b in self.m1 if b["t"] <= end]
        if sym == SPOT:
            src = [{**b, "o": b["o"] + self.basis, "h": b["h"] + self.basis, "l": b["l"] + self.basis,
                    "c": b["c"] + self.basis, "v": b["v"]} for b in src]
            for b in src:
                b.pop("bv", None)
        if tf < 60:
            return None  # i secondi si costruiscono dall'archivio/trade
        out = resample(src, tf) if tf != 60 else src
        return [dict(b) for b in out[-limit:]]

    async def trades(self, sym, t0, t1):
        if sym != PERP:
            return None
        return [x for x in self.trades_mem if t0 <= x[0] <= t1]
