"""Feed futures dimostrativo (solo con 'python -m server --demo'): NQ, ES, GC e CL simulati con book a 40 livelli,
muri, iceberg e trade. Serve a provare Kairos Futures e i test automatici senza un conto."""
from __future__ import annotations

import asyncio
import math
import random
import time

from .base import Connector
from .model import Account, Contract, SPECS, front_months, make_contract

START = {"NQ": 21450.0, "MNQ": 21450.0, "ES": 6050.0, "MES": 6050.0, "GC": 2650.0, "MGC": 2650.0, "CL": 71.5, "YM": 44100.0, "6E": 1.085}


class _Market:
    def __init__(self, c: Contract, rnd: random.Random):
        self.c, self.r = c, rnd
        self.tick = c.tick
        self.mid = START.get(c.root, 100.0)
        self.mid = round(self.mid / self.tick) * self.tick
        self.walls: dict[float, float] = {}
        self.vol = 0.0
        self.drift = 0.0

    def size(self, dist: int) -> float:
        base = 6 + 40 * (1 - math.exp(-dist / 6))
        return max(1.0, round(self.r.lognormvariate(math.log(base), 0.5)))

    def book(self) -> tuple[list, list]:
        bid = self.mid - self.tick / 2 if (self.mid / self.tick) % 1 else self.mid - self.tick
        bid = round(round(bid / self.tick) * self.tick, 8)
        ask = round(bid + self.tick, 8)
        bids = [(round(bid - i * self.tick, 8), self.size(i) + self.walls.get(round(bid - i * self.tick, 8), 0)) for i in range(40)]
        asks = [(round(ask + i * self.tick, 8), self.size(i) + self.walls.get(round(ask + i * self.tick, 8), 0)) for i in range(40)]
        return bids, asks

    def step(self) -> list[tuple[float, float, int]]:
        r = self.r
        self.drift = self.drift * 0.98 + r.gauss(0, 0.04)
        trades = []
        n = r.choice((0, 1, 1, 2, 3, 5))
        for _ in range(n):
            side = 1 if r.random() < 0.5 + self.drift else -1
            q = max(1, int(r.expovariate(1 / 3)))
            if r.random() < 0.02:
                q *= 25           # blocco grosso
            px = self.mid + side * self.tick / 2
            px = round(round(px / self.tick) * self.tick, 8)
            trades.append((px, float(q), side))
            if r.random() < 0.12:
                self.mid = round(self.mid + side * self.tick, 8)
        if r.random() < 0.01:
            p = round(self.mid + r.choice((-1, 1)) * r.randint(6, 25) * self.tick, 8)
            self.walls[p] = r.choice((150, 250, 400))
        if self.walls and r.random() < 0.006:
            self.walls.pop(r.choice(list(self.walls)))
        for p in list(self.walls):
            if abs(p - self.mid) > 60 * self.tick:
                self.walls.pop(p)
        return trades


class Demo(Connector):
    kind = "demo"
    label = "Feed dimostrativo"
    native_types = {"market", "limit", "stop", "stoplimit"}
    can_trade = False

    @staticmethod
    def info() -> dict:
        return {"label": "Feed dimostrativo", "desc": "Dati simulati per provare Kairos Futures (solo in modalita' demo).", "fields": [],
                "note": "Prezzi inventati: non sono il mercato vero."}

    def __init__(self, mgr, cid, cfg):
        super().__init__(mgr, cid, cfg)
        self.label = "Demo"
        self.rnd = random.Random(int(cfg.get("seed") or 7))
        self.mk: dict[str, _Market] = {}
        self.subs: set[str] = set()

    async def connect(self) -> None:
        self.state = "live"
        self.spawn(self._loop())

    async def search(self, q: str) -> list[Contract]:
        q = (q or "NQ").upper()
        roots = [r for r in START if r.startswith(q[:3])] or ["NQ", "ES", "GC", "CL"]
        out = []
        for r in roots[:4]:
            for s in front_months(r, 2):
                c = make_contract(s, self.id, native=s)
                out.append(c)
        return out

    async def subscribe(self, c: Contract) -> None:
        self.subs.add(c.key)
        if c.key not in self.mk:
            self.mk[c.key] = _Market(c, self.rnd)

    async def unsubscribe(self, c: Contract) -> None:
        self.subs.discard(c.key)

    async def _loop(self) -> None:
        n = 0
        while True:
            await asyncio.sleep(0.05)
            n += 1
            now = time.time() * 1000
            for key in list(self.subs):
                m = self.mk.get(key)
                if m is None:
                    continue
                for px, q, side in m.step():
                    self.mgr.md_trade(key, now, px, q, side)
                if n % 2 == 0:
                    bids, asks = m.book()
                    self.mgr.md_book(key, 1, bids, replace=True)
                    self.mgr.md_book(key, -1, asks, replace=True)
                    self.mgr.md_quote(key, now, bids[0][0], asks[0][0], bids[0][1], asks[0][1])
            self.mark(now)

    async def bars(self, c: Contract, tf: int, limit: int, end: int | None) -> list[dict] | None:
        r = random.Random(hash((c.sym, tf)) & 0xFFFF)
        t1 = int((end or time.time() * 1000) // (tf * 1000) * tf * 1000)
        m = self.mk.get(c.key)
        px = m.mid if m else START.get(c.root, 100.0)
        out = []
        for i in range(limit):
            t = t1 - i * tf * 1000
            o = px - r.gauss(0, c.tick * 6 * math.sqrt(tf / 60))
            hi, lo = max(o, px) + abs(r.gauss(0, c.tick * 3)), min(o, px) - abs(r.gauss(0, c.tick * 3))
            v = float(int(r.lognormvariate(6, 0.6) * tf / 60))
            out.append({"t": t, "o": round(o / c.tick) * c.tick, "h": round(hi / c.tick) * c.tick, "l": round(lo / c.tick) * c.tick,
                        "c": round(px / c.tick) * c.tick, "v": v, "d": v * r.uniform(-0.3, 0.3)})
            px = o
        return out[::-1]
