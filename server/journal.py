"""Journal dei trade: voci automatiche dai trade OANDA chiusi e voci manuali, con screenshot e note."""
from __future__ import annotations

import base64
import json
import re
import time
import uuid
from pathlib import Path

SESSIONS = (("Asia", 0, 7), ("Londra", 7, 13), ("New York", 13, 21), ("Fuori sessione", 21, 24))


def session_of(t_ms: int) -> str:
    h = time.gmtime(t_ms / 1000).tm_hour
    for name, a, b in SESSIONS:
        if a <= h < b:
            return name
    return "Fuori sessione"


class Journal:
    def __init__(self, data_dir: Path):
        self.dir = data_dir / "journal"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = data_dir / "journal.json"
        self.items: list[dict] = []
        if self.path.exists():
            try:
                self.items = json.loads(self.path.read_text(encoding="utf-8"))
            except ValueError:
                self.items = []

    def save(self) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.items, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def _finish(self, e: dict) -> dict:
        e["session"] = session_of(e["open_t"]) if e.get("open_t") else ""
        e["weekday"] = time.gmtime(e["open_t"] / 1000).tm_wday if e.get("open_t") else None
        risk = abs(e["entry"] - e["sl"]) * abs(e["units"]) if e.get("sl") and e.get("entry") else None
        e["r"] = round(e["pl"] / risk, 2) if risk and e.get("pl") is not None else None
        if e.get("open_t") and e.get("close_t"):
            e["dur_s"] = int((e["close_t"] - e["open_t"]) / 1000)
        return e

    def add_oanda(self, t: dict) -> dict | None:
        oid = str(t.get("id"))
        if any(x.get("oanda_id") == oid for x in self.items):
            return None
        units = float(t.get("initialUnits", 0))
        sl = None
        slo = t.get("stopLossOrder") or {}
        if slo.get("price"):
            sl = float(slo["price"])
        e = {
            "id": uuid.uuid4().hex[:10], "source": "oanda", "oanda_id": oid,
            "sym": t.get("instrument", "").replace("_", ""), "side": "long" if units > 0 else "short", "units": abs(units),
            "entry": float(t.get("price", 0)), "exit": float(t["averageClosePrice"]) if t.get("averageClosePrice") else None,
            "sl": sl, "tp": float(t["takeProfitOrder"]["price"]) if (t.get("takeProfitOrder") or {}).get("price") else None,
            "open_t": int(float(t.get("openTime", 0)) * 1000), "close_t": int(float(t["closeTime"]) * 1000) if t.get("closeTime") else None,
            "pl": float(t.get("realizedPL", 0)) + float(t.get("financing", 0)), "notes": "", "tags": [], "shot": False,
        }
        self.items.append(self._finish(e))
        self.items.sort(key=lambda x: x.get("close_t") or x.get("open_t") or 0)
        self.save()
        return e

    def add_manual(self, d: dict) -> dict:
        e = {
            "id": uuid.uuid4().hex[:10], "source": "manual", "sym": d.get("sym", "XAUUSD"), "side": d.get("side", "long"),
            "units": float(d.get("units") or 1), "entry": float(d.get("entry") or 0),
            "exit": float(d["exit"]) if d.get("exit") not in (None, "") else None,
            "sl": float(d["sl"]) if d.get("sl") not in (None, "") else None, "tp": float(d["tp"]) if d.get("tp") not in (None, "") else None,
            "open_t": int(d.get("open_t") or time.time() * 1000), "close_t": int(d["close_t"]) if d.get("close_t") else None,
            "pl": float(d["pl"]) if d.get("pl") not in (None, "") else None,
            "notes": d.get("notes", ""), "tags": d.get("tags", []), "shot": False,
        }
        if e["pl"] is None and e["exit"] is not None:
            e["pl"] = (e["exit"] - e["entry"]) * e["units"] * (1 if e["side"] == "long" else -1)
        self.items.append(self._finish(e))
        self.save()
        return e

    def update(self, eid: str, d: dict) -> dict | None:
        for e in self.items:
            if e["id"] == eid:
                for k in ("notes", "tags", "sl", "tp", "exit", "entry", "pl", "units", "side", "setup", "rating"):
                    if k in d:
                        e[k] = d[k]
                self._finish(e)
                self.save()
                return e
        return None

    def remove(self, eid: str) -> None:
        self.items = [e for e in self.items if e["id"] != eid]
        (self.dir / f"{eid}.png").unlink(missing_ok=True)
        self.save()

    def save_shot(self, eid: str, data_url: str) -> bool:
        m = re.match(r"^data:image/png;base64,(.+)$", data_url or "", re.S)
        if not m or not re.fullmatch(r"[0-9a-f]{10}", eid):
            return False
        (self.dir / f"{eid}.png").write_bytes(base64.b64decode(m.group(1)))
        for e in self.items:
            if e["id"] == eid:
                e["shot"] = True
        self.save()
        return True

    def shot_path(self, eid: str) -> Path | None:
        if not re.fullmatch(r"[0-9a-f]{10}", eid):
            return None
        p = self.dir / f"{eid}.png"
        return p if p.exists() else None
