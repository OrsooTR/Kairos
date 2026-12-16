"""Sorgente 'fut' per grafici, DOM e indicatori: i simboli fut:NQZ6 arrivano dalla connessione futures che li fornisce."""
from __future__ import annotations

from ..feeds.base import Feed


class FuturesFeed(Feed):
    name = "fut"

    def __init__(self, mgr, hub, store):
        super().__init__({}, hub, store)
        self.mgr = mgr

    def symbols(self) -> list[dict]:
        # i contratti futures non entrano nell'elenco dei mercati della modalita' normale: hanno la loro watchlist
        return []

    def info(self, name: str) -> dict | None:
        c = self.mgr.contracts.get(f"fut:{name.upper()}")
        return c.info() if c else None

    async def start(self) -> None:
        await self.mgr.start()

    async def bars(self, sym: str, tf: int, limit: int, end: int | None) -> list[dict] | None:
        return await self.mgr.bars(sym.upper(), tf, limit, end)

    def status(self) -> dict:
        live = self.mgr.connected()
        st = super().status()
        st["state"] = "live" if live else ("off" if not self.mgr.conns else "error")
        st["message"] = ", ".join(c.label for c in live) if live else "nessun feed futures collegato"
        lat = [c.latency_ms for c in live if c.latency_ms is not None]
        st["latency_ms"] = round(min(lat), 1) if lat else None
        return st
