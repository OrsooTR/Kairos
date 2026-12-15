"""Tick store locale: un file binario append-only per simbolo e per giorno (UTC).

Ogni record contiene quote (bid/ask) oppure trade (prezzo, quantita, lato aggressore).
Il formato e' numpy puro: si legge con np.fromfile, senza dipendenze extra.
"""
from __future__ import annotations

import threading
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

REC = np.dtype([("t", "<i8"), ("bid", "<f8"), ("ask", "<f8"), ("p", "<f8"), ("q", "<f8"), ("side", "i1")])


def _safe(key: str) -> str:
    return key.replace(":", "_").replace("/", "_")


def _day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


class TickStore:
    def __init__(self, root: Path, enabled: bool = True):
        self.root = root / "ticks"
        self.root.mkdir(parents=True, exist_ok=True)
        self.enabled = enabled
        self._buf: dict[str, list[tuple]] = defaultdict(list)
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ write
    def quote(self, key: str, t: int, bid: float, ask: float) -> None:
        if self.enabled:
            with self._lock:
                self._buf[key].append((t, bid, ask, np.nan, 0.0, 0))

    def trade(self, key: str, t: int, p: float, q: float, side: int) -> None:
        if self.enabled:
            with self._lock:
                self._buf[key].append((t, np.nan, np.nan, p, q, side))

    def write_many(self, key: str, recs: np.ndarray) -> None:
        """Scrive un array gia' formato (usato dai download storici)."""
        if len(recs) == 0:
            return
        recs = np.sort(recs, order="t")
        days = (recs["t"] // 86_400_000).astype(np.int64)
        for d in np.unique(days):
            part = recs[days == d]
            path = self._path(key, _day(int(d) * 86_400_000))
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(path, "ab") as f:
                part.tofile(f)

    def flush(self) -> None:
        with self._lock:
            buf, self._buf = self._buf, defaultdict(list)
        for key, rows in buf.items():
            if rows:
                self.write_many(key, np.array(rows, dtype=REC))

    def _path(self, key: str, day: str) -> Path:
        return self.root / _safe(key) / f"{day}.bin"

    # ------------------------------------------------------------------- read
    def read(self, key: str, t0: int, t1: int) -> np.ndarray:
        self.flush()
        parts = []
        d = datetime.fromtimestamp(t0 / 1000, tz=timezone.utc).date()
        end = datetime.fromtimestamp(t1 / 1000, tz=timezone.utc).date()
        while d <= end:
            path = self._path(key, d.isoformat())
            if path.exists():
                arr = np.fromfile(path, dtype=REC)
                parts.append(arr[(arr["t"] >= t0) & (arr["t"] <= t1)])
            d += timedelta(days=1)
        if not parts:
            return np.empty(0, dtype=REC)
        out = np.concatenate(parts)
        return np.sort(out, order="t", kind="stable")

    def coverage(self, key: str) -> dict:
        folder = self.root / _safe(key)
        if not folder.exists():
            return {"days": 0, "first": None, "last": None, "bytes": 0}
        files = sorted(folder.glob("*.bin"))
        return {
            "days": len(files),
            "first": files[0].stem if files else None,
            "last": files[-1].stem if files else None,
            "bytes": sum(f.stat().st_size for f in files),
        }

    def has_day(self, key: str, day: str) -> bool:
        return self._path(key, day).exists()

    def day_m1(self, key: str, day: str, final: bool) -> list[dict]:
        """Barre da 1 minuto (dal bid) di un giorno. Se il giorno e' concluso (final) le salva in cache."""
        import json
        from .bars import bars_from_records
        cache = self.root.parent / "m1" / _safe(key) / f"{day}.json"
        src = self._path(key, day)
        if cache.exists() and (not src.exists() or cache.stat().st_mtime >= src.stat().st_mtime):
            try:
                return json.loads(cache.read_text())
            except ValueError:
                pass
        if not src.exists():
            return []
        if day == _day(now_ms()):
            self.flush()
        arr = np.fromfile(src, dtype=REC)
        arr = np.sort(arr, order="t", kind="stable")
        bars = bars_from_records(arr, 60, "bid")
        if final:
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_text(json.dumps(bars, separators=(",", ":")))
        return bars


def now_ms() -> int:
    return int(time.time() * 1000)
