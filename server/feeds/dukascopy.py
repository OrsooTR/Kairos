"""Storico tick gratuito di Dukascopy (oro e forex), scaricato nell'archivio locale ora per ora."""
from __future__ import annotations

import asyncio
import json
import lzma
import time
from datetime import datetime, timedelta, timezone

import httpx
import numpy as np

from ..store import REC

URL = "https://datafeed.dukascopy.com/datafeed/{sym}/{y}/{m:02d}/{d:02d}/{h:02d}h_ticks.bi5"
POINT = {"XAUUSD": 1000, "XAGUSD": 1000, "USDJPY": 1000, "EURJPY": 1000, "GBPJPY": 1000}


def decode_bi5(raw: bytes, hour_ms: int, point: int) -> np.ndarray:
    if not raw:
        return np.empty(0, dtype=REC)
    data = lzma.decompress(raw, format=lzma.FORMAT_ALONE)
    n = len(data) // 20
    src = np.frombuffer(data[: n * 20], dtype=np.dtype([("ms", ">u4"), ("ask", ">u4"), ("bid", ">u4"), ("av", ">f4"), ("bv", ">f4")]))
    out = np.zeros(n, dtype=REC)
    out["t"] = hour_ms + src["ms"].astype(np.int64)
    out["bid"] = src["bid"] / point
    out["ask"] = src["ask"] / point
    out["p"] = np.nan
    return out


class DukascopyHistory:
    """Scarica le ore mancanti e tiene traccia di quelle gia' prese (file .hours accanto ai tick)."""

    def __init__(self, store):
        self.store = store
        self.job: dict = {"running": False}

    @staticmethod
    def key(sym: str) -> str:
        return f"dukascopy:{sym}"

    def _hours_file(self, sym: str, day: str):
        return self.store.root / self.key(sym).replace(":", "_") / f"{day}.hours"

    def hours_done(self, sym: str, day: str) -> set[int]:
        f = self._hours_file(sym, day)
        try:
            return set(json.loads(f.read_text()))
        except Exception:
            return set()

    def _mark(self, sym: str, day: str, hours: set[int]) -> None:
        f = self._hours_file(sym, day)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(sorted(hours)))

    def missing_hours(self, sym: str, days: int) -> list[datetime]:
        now = datetime.now(timezone.utc)
        last = (now - timedelta(hours=1)).replace(minute=0, second=0, microsecond=0)  # l'ora in corso non e' ancora pubblicata
        out = []
        d = (now - timedelta(days=days)).replace(minute=0, second=0, microsecond=0)
        cache: dict[str, set[int]] = {}
        while d < last:
            if d.weekday() != 5:  # il sabato l'oro e' chiuso
                day = d.strftime("%Y-%m-%d")
                if day not in cache:
                    cache[day] = self.hours_done(sym, day)
                if d.hour not in cache[day]:
                    out.append(d)
            d += timedelta(hours=1)
        return out

    async def download(self, sym: str, hours: list[datetime]) -> None:
        if self.job.get("running") or not hours:
            return
        self.job = {"running": True, "sym": sym, "done": 0, "total": len(hours), "ticks": 0, "error": None, "started": time.time()}
        point = POINT.get(sym, 100000)
        sem = asyncio.Semaphore(4)
        results: dict[datetime, np.ndarray | None] = {}

        async def one(http, h):
            async with sem:
                url = URL.format(sym=sym, y=h.year, m=h.month - 1, d=h.day, h=h.hour)
                for attempt in range(3):
                    try:
                        r = await http.get(url)
                        if r.status_code == 404:
                            results[h] = np.empty(0, dtype=REC)
                            return
                        r.raise_for_status()
                        results[h] = decode_bi5(r.content, int(h.timestamp() * 1000), point)
                        self.job["ticks"] += len(results[h])
                        return
                    except Exception as exc:
                        self.job["error"] = f"{type(exc).__name__}: {exc}"
                        await asyncio.sleep(1 + attempt)
                results[h] = None  # riprova al prossimo avvio

        try:
            async with httpx.AsyncClient(timeout=20, headers={"User-Agent": "Mozilla/5.0 Kairos"}) as http:
                for i in range(0, len(hours), 24):
                    chunk = hours[i:i + 24]
                    await asyncio.gather(*(one(http, h) for h in chunk))
                    by_day: dict[str, list] = {}
                    for h in chunk:
                        arr = results.pop(h, None)
                        if arr is None:
                            continue
                        by_day.setdefault(h.strftime("%Y-%m-%d"), []).append((h.hour, arr))
                    for day, parts in by_day.items():
                        arrs = [a for _, a in parts if len(a)]
                        if arrs:
                            self.store.write_many(self.key(sym), np.concatenate(arrs))
                        self._mark(sym, day, self.hours_done(sym, day) | {hr for hr, _ in parts})
                    self.job["done"] += len(chunk)
        finally:
            self.job["running"] = False

    def coverage(self, sym: str) -> dict:
        return self.store.coverage(self.key(sym))
