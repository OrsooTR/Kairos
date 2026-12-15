"""OANDA v20: prezzi in streaming e storico candele. Basta un conto demo gratuito e un token API."""
from __future__ import annotations

import json

import httpx

REST = {"practice": "https://api-fxpractice.oanda.com", "live": "https://api-fxtrade.oanda.com"}
STREAM = {"practice": "https://stream-fxpractice.oanda.com", "live": "https://stream-fxtrade.oanda.com"}
GRAN = {5: "S5", 10: "S10", 15: "S15", 30: "S30", 60: "M1", 120: "M2", 240: "M4", 300: "M5", 600: "M10", 900: "M15",
        1800: "M30", 3600: "H1", 7200: "H2", 10800: "H3", 14400: "H4", 21600: "H6", 28800: "H8", 43200: "H12",
        86400: "D", 604800: "W"}


def instrument(sym: str) -> str:
    """XAUUSD -> XAU_USD"""
    return sym if "_" in sym else f"{sym[:3]}_{sym[3:]}"


class OandaError(Exception):
    pass


class Oanda:
    def __init__(self, token: str, env: str = "practice", account_id: str = ""):
        self.token, self.env, self.account_id = token.strip(), env if env in REST else "practice", account_id
        self.headers = {"Authorization": f"Bearer {self.token}", "Accept-Datetime-Format": "UNIX"}

    async def accounts(self) -> list[str]:
        async with httpx.AsyncClient(timeout=15, headers=self.headers) as http:
            r = await http.get(f"{REST[self.env]}/v3/accounts")
            if r.status_code == 401:
                raise OandaError("token non valido o scaduto (401)")
            r.raise_for_status()
            return [a["id"] for a in r.json().get("accounts", [])]

    async def ensure_account(self) -> str:
        if not self.account_id:
            ids = await self.accounts()
            if not ids:
                raise OandaError("nessun conto trovato per questo token")
            self.account_id = ids[0]
        return self.account_id

    async def stream(self, symbols: list[str], on_price, on_heartbeat=None) -> None:
        """Rimane connesso finche' il server non chiude; on_price(sym, t_ms, bid, ask)."""
        acc = await self.ensure_account()
        inst = {instrument(s): s for s in symbols}
        url = f"{STREAM[self.env]}/v3/accounts/{acc}/pricing/stream"
        async with httpx.AsyncClient(timeout=httpx.Timeout(10, read=30), headers=self.headers) as http:
            async with http.stream("GET", url, params={"instruments": ",".join(inst)}) as r:
                if r.status_code == 401:
                    raise OandaError("token non valido o scaduto (401)")
                if r.status_code >= 400:
                    raise OandaError(f"errore {r.status_code}: {(await r.aread())[:200]!r}")
                async for line in r.aiter_lines():
                    if not line:
                        continue
                    msg = json.loads(line)
                    if msg.get("type") == "HEARTBEAT":
                        if on_heartbeat:
                            on_heartbeat(float(msg["time"]) * 1000)
                        continue
                    bids, asks = msg.get("bids"), msg.get("asks")
                    if not bids or not asks:
                        continue
                    sym = inst.get(msg.get("instrument"), msg.get("instrument"))
                    on_price(sym, int(float(msg["time"]) * 1000), float(bids[0]["price"]), float(asks[0]["price"]))

    async def candles(self, sym: str, gran: str, count: int, to_ms: int | None = None) -> list[dict]:
        """Candele dal bid (come la quotazione mostrata sul grafico), dalla piu' vecchia."""
        out: list[dict] = []
        to_s = to_ms / 1000 if to_ms else None
        async with httpx.AsyncClient(timeout=20, headers=self.headers) as http:
            while len(out) < count:
                n = min(5000, count - len(out))
                params = {"granularity": gran, "price": "B", "count": n}
                if to_s:
                    params["to"] = f"{to_s:.3f}"
                r = await http.get(f"{REST[self.env]}/v3/instruments/{instrument(sym)}/candles", params=params)
                if r.status_code == 401:
                    raise OandaError("token non valido o scaduto (401)")
                r.raise_for_status()
                rows = r.json().get("candles", [])
                if not rows:
                    break
                chunk = [{"t": int(float(c["time"]) * 1000), "o": float(c["bid"]["o"]), "h": float(c["bid"]["h"]),
                          "l": float(c["bid"]["l"]), "c": float(c["bid"]["c"]), "v": float(c.get("volume", 0))} for c in rows]
                out = chunk + out
                if len(rows) < n:
                    break
                to_s = chunk[0]["t"] / 1000 - 0.001
        return out
