"""Client SignalR minimale (protocollo JSON su WebSocket), usato per gli hub in tempo reale di ProjectX."""
from __future__ import annotations

import asyncio
import json
import time

import websockets

RS = "\x1e"


class SignalR:
    def __init__(self, url: str, token_fn, on_event, on_open=None, name: str = "hub"):
        self.url = url
        self.token_fn = token_fn
        self.on_event = on_event          # (target, arguments)
        self.on_open = on_open            # coroutine chiamata dopo ogni (ri)connessione: risottoscrizioni
        self.name = name
        self.ws = None
        self.inv = 0
        self.pending: dict[str, asyncio.Future] = {}
        self.state = "off"
        self.message = ""
        self.last = 0.0
        self.stop = False

    def _ws_url(self) -> str:
        u = self.url.replace("https://", "wss://").replace("http://", "ws://")
        sep = "&" if "?" in u else "?"
        return f"{u}{sep}access_token={self.token_fn()}"

    async def run(self) -> None:
        delay = 1.0
        while not self.stop:
            self.state = "connecting"
            try:
                async with websockets.connect(self._ws_url(), ping_interval=None, max_size=2**24, open_timeout=15) as ws:
                    await ws.send(json.dumps({"protocol": "json", "version": 1}) + RS)
                    hs = await asyncio.wait_for(ws.recv(), timeout=10)
                    hs = hs.decode() if isinstance(hs, bytes) else hs
                    first = hs.split(RS)[0]
                    if first and json.loads(first).get("error"):
                        raise ConnectionError(json.loads(first)["error"])
                    self.ws = ws
                    self.state = "live"
                    self.message = ""
                    delay = 1.0
                    pinger = asyncio.create_task(self._ping(ws))
                    if self.on_open:
                        asyncio.create_task(self.on_open())
                    try:
                        # eventuali messaggi arrivati insieme alla stretta di mano
                        for part in hs.split(RS)[1:]:
                            if part:
                                self._handle(json.loads(part))
                        async for raw in ws:
                            raw = raw.decode() if isinstance(raw, bytes) else raw
                            self.last = time.time()
                            for part in raw.split(RS):
                                if part:
                                    self._handle(json.loads(part))
                    finally:
                        pinger.cancel()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.state, self.message = "error", f"{self.name}: {type(exc).__name__}: {exc}"
            self.ws = None
            for f in self.pending.values():
                if not f.done():
                    f.add_done_callback(lambda x: x.exception())
                    f.set_exception(ConnectionError("hub disconnesso"))
            self.pending.clear()
            if self.stop:
                break
            await asyncio.sleep(delay)
            delay = min(delay * 2, 20)

    def _handle(self, m: dict) -> None:
        t = m.get("type")
        if t == 1:
            try:
                self.on_event(m.get("target", ""), m.get("arguments", []))
            except Exception as exc:
                self.message = f"evento {m.get('target')}: {type(exc).__name__}: {exc}"
        elif t == 3:
            f = self.pending.pop(str(m.get("invocationId")), None)
            if f and not f.done():
                if m.get("error"):
                    f.set_exception(RuntimeError(m["error"]))
                else:
                    f.set_result(m.get("result"))
        elif t == 7:
            self.message = f"{self.name}: chiuso dal server ({m.get('error', '')})"

    async def _ping(self, ws) -> None:
        while True:
            await asyncio.sleep(10)
            await ws.send(json.dumps({"type": 6}) + RS)

    async def invoke(self, target: str, *args, timeout: float = 10):
        if self.ws is None:
            raise ConnectionError(f"{self.name} non connesso")
        self.inv += 1
        iid = str(self.inv)
        fut = asyncio.get_running_loop().create_future()
        self.pending[iid] = fut
        await self.ws.send(json.dumps({"type": 1, "invocationId": iid, "target": target, "arguments": list(args)}) + RS)
        return await asyncio.wait_for(fut, timeout=timeout)

    async def send(self, target: str, *args) -> None:
        """Invocazione senza attendere la risposta."""
        if self.ws is None:
            return
        await self.ws.send(json.dumps({"type": 1, "target": target, "arguments": list(args)}) + RS)

    async def close(self) -> None:
        self.stop = True
        if self.ws is not None:
            try:
                await self.ws.close()
            except Exception:
                pass
