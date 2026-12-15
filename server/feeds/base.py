"""Interfaccia comune dei feed dati."""
from __future__ import annotations

import time


class Feed:
    name = "base"

    def __init__(self, cfg: dict, hub, store):
        self.cfg = cfg
        self.hub = hub
        self.store = store
        self.state = "off"  # off | connecting | live | error | closed
        self.message = ""
        self.last_msg = 0.0
        self.latency_ms: float | None = None

    def symbols(self) -> list[dict]:
        return []

    async def start(self) -> None:  # pragma: no cover - implementato dai feed
        return

    async def bars(self, sym: str, tf: int, limit: int, end: int | None) -> list[dict] | None:
        return None

    async def trades(self, sym: str, t0: int, t1: int) -> list[list] | None:
        return None

    def mark(self, exch_ms: int | None = None) -> None:
        now = time.time()
        self.last_msg = now
        if exch_ms:
            lat = now * 1000 - exch_ms
            if -5000 < lat < 60000:
                self.latency_ms = lat if self.latency_ms is None else self.latency_ms * 0.9 + lat * 0.1

    def status(self) -> dict:
        age = time.time() - self.last_msg if self.last_msg else None
        return {
            "state": self.state,
            "message": self.message,
            "latency_ms": None if self.latency_ms is None else round(self.latency_ms, 1),
            "idle_s": None if age is None else round(age, 1),
        }


TF_LABEL = {
    1: "1s", 5: "5s", 15: "15s", 30: "30s", 60: "1m", 180: "3m", 300: "5m", 900: "15m", 1800: "30m",
    3600: "1h", 7200: "2h", 14400: "4h", 21600: "6h", 28800: "8h", 43200: "12h", 86400: "1d", 604800: "1w",
}


def best_base(tf: int, available: list[int]) -> int | None:
    """Il timeframe disponibile piu' grande che divide esattamente tf."""
    cands = [a for a in available if a <= tf and tf % a == 0]
    return max(cands) if cands else None


def now_ms() -> int:
    return int(time.time() * 1000)
