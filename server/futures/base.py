"""Interfaccia comune dei connettori futures (feed dati e/o esecuzione)."""
from __future__ import annotations

import asyncio
import time

from .model import Contract, Order


class OrderError(Exception):
    """Ordine rifiutato prima di arrivare al broker o dal broker stesso (messaggio leggibile)."""


class Connector:
    kind = "base"
    label = "Connettore"
    native_types: set[str] = {"market", "limit", "stop", "stoplimit"}   # il resto lo gestisce Kairos
    has_depth = True
    can_trade = True

    def __init__(self, mgr, cid: str, cfg: dict):
        self.mgr = mgr
        self.id = cid
        self.cfg = cfg
        self.state = "off"           # off connecting live error
        self.message = ""
        self.latency_ms: float | None = None
        self.last_msg = 0.0
        self.tasks: list[asyncio.Task] = []
        self.contracts: dict[str, Contract] = {}   # sym -> contract

    # ---------------------------------------------------------- ciclo di vita
    async def connect(self) -> None:
        raise NotImplementedError

    async def close(self) -> None:
        for t in self.tasks:
            t.cancel()
        self.tasks = []
        self.state = "off"

    def spawn(self, coro) -> asyncio.Task:
        t = asyncio.create_task(coro)
        self.tasks.append(t)
        return t

    def mark(self, exch_ms: float | None = None) -> None:
        now = time.time()
        self.last_msg = now
        if exch_ms:
            lat = now * 1000 - exch_ms
            if -5000 < lat < 60000:
                self.latency_ms = lat if self.latency_ms is None else self.latency_ms * 0.9 + lat * 0.1

    def status(self) -> dict:
        return {"id": self.id, "kind": self.kind, "label": self.cfg.get("label") or self.label, "state": self.state, "message": self.message,
                "latency_ms": None if self.latency_ms is None else round(self.latency_ms, 1),
                "idle_s": round(time.time() - self.last_msg, 1) if self.last_msg else None,
                "depth": self.has_depth, "trade": self.can_trade, "contracts": len(self.contracts)}

    # ---------------------------------------------------------- dati
    async def search(self, q: str) -> list[Contract]:
        return []

    async def resolve(self, sym: str) -> Contract | None:
        res = await self.search(sym)
        for c in res:
            if c.sym == sym.upper():
                return c
        return res[0] if res else None

    async def subscribe(self, c: Contract) -> None:
        return

    async def unsubscribe(self, c: Contract) -> None:
        return

    async def bars(self, c: Contract, tf: int, limit: int, end: int | None) -> list[dict] | None:
        return None

    # ---------------------------------------------------------- ordini
    async def place(self, o: Order, c: Contract, acc) -> None:
        raise OrderError("questa connessione non permette di inviare ordini")

    async def cancel(self, o: Order, c: Contract, acc) -> None:
        raise OrderError("annullamento non supportato")

    async def modify(self, o: Order, c: Contract, acc, qty: int, price: float | None, stop: float | None) -> None:
        raise OrderError("modifica non supportata")

    async def flatten(self, acc, c: Contract) -> bool:
        """Chiusura nativa della posizione; False se il connettore non la offre (allora la fa Kairos)."""
        return False
