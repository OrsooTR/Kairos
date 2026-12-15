"""XAUUSD spot (e altri cambi) con fonti gratuite, senza MetaTrader.

Tempo reale:
  - OANDA (conto demo gratuito + token): tick in streaming, storico candele fino a secondi (S5).
  - Senza token: quotazioni pubbliche Swissquote (bid/ask aggiornati ogni secondo circa).
Storico senza OANDA: tick Dukascopy scaricati in automatico + i tick registrati da Kairos.
"""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone

import httpx

from ..bars import bars_from_records, resample
from .base import Feed, best_base, now_ms
from .dukascopy import POINT, DukascopyHistory
from .oanda import GRAN, Oanda, OandaError

SQ_URL = "https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/{a}/{b}"


def _utc_day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


class SpotFeed(Feed):
    name = "spot"

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.duka = DukascopyHistory(store)
        self.oanda: Oanda | None = None
        o = cfg.get("oanda", {}) or {}
        if o.get("token"):
            self.oanda = Oanda(o["token"], o.get("env", "practice"), o.get("account_id", ""))
        self.provider = "oanda" if self.oanda else "swissquote"
        self.pending: set[str] = set()
        self.last: dict[str, tuple[float, float]] = {}

    def symbols(self):
        out = []
        for s in self.cfg.get("symbols", ["XAUUSD"]):
            gold = s.startswith("XA")
            out.append({
                "key": f"spot:{s}", "name": s, "venue": "Spot",
                "desc": f"{'Oro' if s == 'XAUUSD' else s} spot · tempo reale {'OANDA' if self.oanda else 'Swissquote'} · storico {'OANDA' if self.oanda else 'Dukascopy'}",
                "tick": 0.01 if gold else 0.00001, "digits": 2 if gold else 5,
                "trades": False, "book": False, "live": True,
            })
        return out

    def status(self):
        st = super().status()
        st["provider"] = self.provider
        st["oanda"] = {"configured": bool(self.oanda), "env": self.oanda.env if self.oanda else None, "account": self.oanda.account_id if self.oanda else None}
        st["job"] = self.duka.job
        st["coverage"] = {s: self.duka.coverage(s) for s in self.cfg.get("symbols", ["XAUUSD"])}
        return st

    # ------------------------------------------------------------- tempo reale
    async def start(self):
        self._switch = asyncio.Event()
        self._hist: asyncio.Task | None = None
        while True:
            if not self.oanda and (self._hist is None or self._hist.done()):
                self._hist = asyncio.create_task(self._auto_history())
            self._switch.clear()
            runner = asyncio.create_task(self._run_oanda() if self.oanda else self._run_swissquote())
            waiter = asyncio.create_task(self._switch.wait())
            try:
                await asyncio.wait({runner, waiter}, return_when=asyncio.FIRST_COMPLETED)
            finally:
                runner.cancel()
                waiter.cancel()
            await asyncio.sleep(0.2)  # cambio di sorgente: si riparte col nuovo provider

    async def set_oanda(self, token: str, env: str) -> str:
        """Verifica il token e passa a OANDA senza riavviare l'app. Ritorna l'id del conto."""
        cli = Oanda(token, env)
        acc = await cli.ensure_account()
        self.oanda, self.provider = cli, "oanda"
        self._switch.set()
        return acc

    def clear_oanda(self):
        self.oanda, self.provider = None, "swissquote"
        self._switch.set()

    def _price(self, sym: str, t: int, bid: float, ask: float):
        if self.last.get(sym) == (bid, ask):
            return
        self.last[sym] = (bid, ask)
        self.mark(t)
        self.hub.quote(f"spot:{sym}", t, bid, ask)

    async def _run_oanda(self):
        backoff = 2
        while True:
            self.state, self.message = "connecting", f"OANDA {self.oanda.env}"
            try:
                def on_price(sym, t, bid, ask):
                    self.state, self.message = "live", f"OANDA {self.oanda.env} · conto {self.oanda.account_id}"
                    self._price(sym, t, bid, ask)
                await self.oanda.stream(self.cfg.get("symbols", ["XAUUSD"]), on_price, lambda t: setattr(self, "last_msg", time.time()))
                backoff = 2
            except asyncio.CancelledError:
                raise
            except OandaError as exc:
                self.state, self.message = "error", f"OANDA: {exc}"
                await asyncio.sleep(30)
            except Exception as exc:
                self.state, self.message = "error", f"OANDA: {type(exc).__name__}: {exc}"
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30)

    async def _run_swissquote(self):
        poll = max(0.5, float(self.cfg.get("swissquote_poll_ms", 1000)) / 1000)
        syms = self.cfg.get("symbols", ["XAUUSD"])
        fails = 0
        self.state, self.message = "connecting", "Swissquote (pubblico)"
        async with httpx.AsyncClient(timeout=8, headers={"User-Agent": "Mozilla/5.0 Kairos"}) as http:
            while True:
                for s in syms:
                    try:
                        r = await http.get(SQ_URL.format(a=s[:3], b=s[3:]))
                        r.raise_for_status()
                        best = None
                        for node in r.json():
                            for pr in node.get("spreadProfilePrices", []):
                                bid, ask = float(pr["bid"]), float(pr["ask"])
                                if best is None or ask - bid < best[1] - best[0]:
                                    best = (bid, ask, int(node.get("ts") or now_ms()))
                        if best:
                            self._price(s, best[2], best[0], best[1])
                            self.state, self.message = "live", "Swissquote pubblico · ~1 aggiornamento al secondo (collega OANDA per i tick)"
                            fails = 0
                    except Exception as exc:
                        fails += 1
                        if fails > 3:
                            self.state, self.message = "error", f"Swissquote: {type(exc).__name__}: {exc}"
                await asyncio.sleep(poll)

    # ----------------------------------------------------------------- storico
    async def _auto_history(self):
        """Senza OANDA: scarica da Dukascopy gli ultimi giorni mancanti (una volta all'avvio, poi ogni ora)."""
        days = int(self.cfg.get("dukascopy_days", 10))
        while not self.oanda:
            for s in self.cfg.get("symbols", ["XAUUSD"]):
                hours = self.duka.missing_hours(s, days)
                if hours:
                    await self.duka.download(s, hours)
            self.pending.clear()
            await asyncio.sleep(3600)

    def _local_m1(self, sym: str, t0: int, t1: int) -> list[dict]:
        """Barre 1m da Dukascopy + tick registrati (i registrati prevalgono, minuto per minuto)."""
        today = _utc_day(now_ms())
        merged: dict[int, dict] = {}
        d = datetime.fromtimestamp(t0 / 1000, tz=timezone.utc).date()
        end = datetime.fromtimestamp(t1 / 1000, tz=timezone.utc).date()
        while d <= end:
            day = d.isoformat()
            final = day < (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
            for b in self.store.day_m1(self.duka.key(sym), day, final):
                merged[b["t"]] = b
            for b in self.store.day_m1(f"spot:{sym}", day, final and day != today):
                merged[b["t"]] = b
            d += timedelta(days=1)
        return [merged[k] for k in sorted(merged) if t0 <= k <= t1]

    async def bars(self, sym, tf, limit, end):
        if self.oanda:
            base = tf if tf in GRAN else best_base(tf, list(GRAN))
            if base is not None:
                try:
                    rows = await self.oanda.candles(sym, GRAN[base], min(20000, limit * (tf // base)), end)
                    return resample(rows, tf)[-limit:] if base != tf else rows
                except Exception as exc:
                    self.message = f"OANDA storico: {exc}"
        end = end or now_ms()
        loop = asyncio.get_running_loop()
        if tf < 60:
            span = min(limit * tf, 6 * 3600) * 1000
            arr = await loop.run_in_executor(None, self._ticks, sym, end - span, end)
            return bars_from_records(arr, tf, "bid")[-limit:]
        need_min = limit * tf / 60
        span_days = min(400, int(need_min / 1300) + 4)
        m1 = await loop.run_in_executor(None, self._local_m1, sym, end - span_days * 86_400_000, end)
        if self.duka.job.get("running") and len(m1) < need_min * 0.5:
            self.pending.add(sym)
        out = resample(m1, tf) if tf != 60 else m1
        return out[-limit:]

    def _ticks(self, sym, t0, t1):
        import numpy as np
        a = self.store.read(self.duka.key(sym), t0, t1)
        b = self.store.read(f"spot:{sym}", t0, t1)
        if len(b):
            a = a[a["t"] < b["t"][0]]
        return np.sort(np.concatenate([a, b]), order="t", kind="stable") if len(a) and len(b) else (b if len(b) else a)

    def is_pending(self, sym: str) -> bool:
        return sym in self.pending and bool(self.duka.job.get("running"))


__all__ = ["SpotFeed", "POINT"]
