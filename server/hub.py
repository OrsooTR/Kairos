"""Hub in tempo reale: riceve quote, trade e book dai feed e li distribuisce ai grafici.

Messaggi verso il browser (array compatti, inviati in batch ogni 40 ms):
  ["q", key, t, bid, ask]            quota
  ["t", key, t, price, qty, side]    trade (side 1 = acquisto aggressivo, -1 = vendita)
  ["b", key, t, bids, asks]          book (liste [prezzo, quantita])
  ["l", key, t, price, qty, side]    liquidazione forzata (side -1 = long liquidati, 1 = short liquidati)
  ["x", trading]                     conto, posizioni e ordini OANDA (ogni 2 s, se collegato)
  ["j", entry]                       nuova voce del journal
  ["w", {key: [last, chg%]}]         riepilogo watchlist (1 al secondo)
  ["a", alert]                       alert scattato
  ["s", status]                      stato dei feed (ogni 2 s)
"""
from __future__ import annotations

import asyncio
import json
import math
import time
from dataclasses import dataclass, field

from fastapi import WebSocket

from .store import TickStore


@dataclass(eq=False)
class Client:
    ws: WebSocket
    subs: set = field(default_factory=set)
    queue: list = field(default_factory=list)
    books: dict = field(default_factory=dict)


@dataclass
class Last:
    t: int = 0
    bid: float = math.nan
    ask: float = math.nan
    last: float = math.nan
    day: int = -1
    day_open: float = math.nan

    @property
    def price(self) -> float:
        if not math.isnan(self.bid):
            return self.bid
        return self.last


class Hub:
    def __init__(self, store: TickStore):
        self.store = store
        self.clients: set[Client] = set()
        self.last: dict[str, Last] = {}
        self.listeners: list = []  # funzioni (kind, key, payload) chiamate a ogni evento (alert, mapping)
        self.status_providers: list = []
        self.msg_count: dict[str, int] = {}
        self.pinned: dict[str, float] = {}

    # ---------------------------------------------------------------- publish
    def _touch(self, key: str, t: int, price: float) -> Last:
        st = self.last.get(key)
        if st is None:
            st = self.last[key] = Last()
        day = t // 86_400_000
        if day != st.day and not math.isnan(price):
            st.day = day
            st.day_open = price
        st.t = t
        self.msg_count[key] = self.msg_count.get(key, 0) + 1
        return st

    def quote(self, key: str, t: int, bid: float, ask: float, record: bool = True) -> None:
        st = self._touch(key, t, bid)
        st.bid, st.ask = bid, ask
        if record:
            self.store.quote(key, t, bid, ask)
        msg = ["q", key, t, bid, ask]
        for c in self.clients:
            if key in c.subs:
                c.queue.append(msg)
        for fn in self.listeners:
            fn("q", key, (t, bid, ask))

    def trade(self, key: str, t: int, p: float, q: float, side: int, record: bool = True, mapped: bool = False) -> None:
        st = self._touch(key, t, p)
        st.last = p
        if record:
            self.store.trade(key, t, p, q, side)
        msg = ["t", key, t, p, q, side]
        for c in self.clients:
            if key in c.subs:
                c.queue.append(msg)
        for fn in self.listeners:
            fn("t", key, (t, p, q, side, mapped))

    def liq(self, key: str, t: int, p: float, q: float, side: int, mapped: bool = False) -> None:
        msg = ["l", key, t, p, q, side]
        for c in self.clients:
            if key in c.subs:
                c.queue.append(msg)
        for fn in self.listeners:
            fn("l", key, (t, p, q, side, mapped))

    def book(self, key: str, t: int, bids: list, asks: list) -> None:
        for c in self.clients:
            if key in c.subs:
                c.books[key] = ["b", key, t, bids, asks]
        for fn in self.listeners:
            fn("b", key, (t, bids, asks))

    def broadcast(self, msg: list) -> None:
        for c in self.clients:
            c.queue.append(msg)

    # ---------------------------------------------------------------- clients
    async def serve(self, ws: WebSocket) -> None:
        await ws.accept()
        client = Client(ws)
        self.clients.add(client)
        try:
            await ws.send_text(dumps([["w", self.watch_snapshot()]]))
            while True:
                raw = await ws.receive_text()
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                op = msg.get("op")
                if op == "sub":
                    client.subs.update(msg.get("s", []))
                    for key in msg.get("s", []):
                        st = self.last.get(key)
                        if st and not math.isnan(st.bid):
                            client.queue.append(["q", key, st.t, st.bid, st.ask])
                elif op == "unsub":
                    client.subs.difference_update(msg.get("s", []))
                elif op == "set":
                    client.subs = set(msg.get("s", []))
        except Exception:
            pass
        finally:
            self.clients.discard(client)

    def wanted(self, prefix: str) -> set[str]:
        """Simboli di una sorgente che almeno un client sta guardando (grafici, watchlist, DOM...)."""
        out: set[str] = set()
        p = prefix + ":"
        for c in self.clients:
            for k in c.subs:
                if k.startswith(p):
                    out.add(k[len(p):])
        out.update(k[len(p):] for k, t in list(self.pinned.items()) if k.startswith(p) and time.time() - t < 600)
        return out

    def pin(self, key: str) -> None:
        """Interesse temporaneo (es. storico appena chiesto): il feed lo segue per qualche minuto."""
        self.pinned[key] = time.time()

    def watch_snapshot(self) -> dict:
        out = {}
        for key, st in self.last.items():
            p = st.price
            if math.isnan(p):
                continue
            chg = (p / st.day_open - 1) * 100 if st.day_open and not math.isnan(st.day_open) else 0.0
            out[key] = [p, round(chg, 3), st.t]
        return out

    async def run(self) -> None:
        tick = 0
        while True:
            await asyncio.sleep(0.04)
            tick += 1
            if tick % 25 == 0:
                self.broadcast(["w", self.watch_snapshot()])
            if tick % 50 == 0:
                self.broadcast(["s", self.status()])
                self.msg_count = {}
            if tick % 25 == 0:
                await asyncio.get_running_loop().run_in_executor(None, self.store.flush)
            dead = []
            for c in list(self.clients):
                items = c.queue
                if c.books and tick % 5 == 0:
                    items = items + list(c.books.values())
                    c.books = {}
                if not items:
                    continue
                c.queue = []
                try:
                    await c.ws.send_text(dumps(items))
                except Exception:
                    dead.append(c)
            for c in dead:
                self.clients.discard(c)

    def status(self) -> dict:
        out = {"t": int(time.time() * 1000), "rates": dict(self.msg_count)}
        for fn in self.status_providers:
            try:
                out.update(fn())
            except Exception as exc:  # lo stato non deve mai bloccare il flusso
                out.setdefault("errors", []).append(str(exc))
        return out


def dumps(obj) -> str:
    """JSON compatto; i NaN di numpy diventano null, che il browser sa leggere."""
    return json.dumps(obj, separators=(",", ":"), allow_nan=True).replace("NaN", "null").replace("Infinity", "null")
