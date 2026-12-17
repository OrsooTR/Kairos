"""Catalogo unico degli asset: unisce i simboli di tutte le fonti e li cerca per nome, ticker e categoria."""
from __future__ import annotations

import time

CATS = [
    ("fx", "Forex"), ("metal", "Metalli"), ("index", "Indici"), ("commodity", "Materie prime"), ("bond", "Obbligazioni"),
    ("crypto", "Crypto"), ("perp", "Perpetual"), ("stock", "Azioni USA"), ("etf", "ETF USA"), ("macro", "Macro e volatilità"),
]
FIXED_CAT = {"DXY": "macro", "US10Y": "macro", "US10Y_REAL": "macro", "GVZ": "macro", "US500": "index", "XAGUSD": "metal"}


def _fixed(sym: dict) -> dict:
    """Simboli delle fonti storiche (oro spot, perpetual, contesto, demo) nello stesso formato del catalogo."""
    key, name = sym["key"], sym["name"]
    src = key.split(":", 1)[0]
    if src in ("binance", "bybit") and name.startswith(("XAU", "XAG", "XPT", "XPD")):
        cat, icon = "metal", {"t": "metal", "a": name[:3]}
    elif src in ("binance", "bybit"):
        cat, icon = "perp", {"t": "coin", "a": name[:-4] if name.endswith("USDT") else name}
    elif src == "demo":
        cat, icon = "metal", {"t": "metal", "a": "XAU"}
    elif name in FIXED_CAT:
        cat = FIXED_CAT[name]
        icon = {"t": cat, "a": name[:3]}
    elif name.startswith("XA") or name.startswith("XP"):
        cat, icon = "metal", {"t": "metal", "a": name[:3]}
    elif len(name) == 6 and name.isalpha():
        cat, icon = "fx", {"t": "fx", "a": name[:3], "b": name[3:]}
    else:
        cat, icon = "macro", {"t": "macro", "a": name[:3]}
    return {"key": key, "sym": name, "name": sym.get("desc", name), "cat": cat, "sub": sym.get("venue", ""), "venue": sym.get("venue", ""),
            "icon": icon, "live": sym.get("live", True), "pop": 5e12 if name.startswith("XAU") else 1e12, "core": True}


class Catalog:
    def __init__(self, app):
        self.app = app
        self.items: list[dict] = []
        self.t = 0.0

    def _build(self) -> None:
        items: list[dict] = [_fixed(s) for s in self.app.symbols()]
        for f in self.app.feeds.values():
            if hasattr(f, "entries"):
                try:
                    items.extend(f.entries())
                except Exception:
                    continue
        seen = set()
        out = []
        for it in items:
            if it["key"] in seen:
                continue
            seen.add(it["key"])
            it["_s"] = it["sym"].lower()
            it["_n"] = (it.get("name") or "").lower()
            out.append(it)
        self.items, self.t = out, time.time()

    def search(self, q: str = "", cat: str = "", limit: int = 80) -> dict:
        if time.time() - self.t > 20 or not self.items:
            self._build()
        q = q.strip().lower().replace("/", "").replace(" ", "") if q else ""
        qn = q
        counts: dict[str, int] = {}
        scored = []
        for it in self.items:
            if q:
                s, n = it["_s"], it["_n"].replace(" ", "")
                if s == q:
                    sc = 1000
                elif s.startswith(q):
                    sc = 700 - (len(s) - len(q)) * 5
                elif n.startswith(qn):
                    sc = 500
                elif q in s:
                    sc = 350
                elif qn in n:
                    sc = 250
                else:
                    continue
            else:
                sc = 0
            counts[it["cat"]] = counts.get(it["cat"], 0) + 1
            if cat and it["cat"] != cat:
                continue
            sc += (200 if it.get("core") else 0) + (60 if it.get("live", True) else -80)
            scored.append((sc, it.get("pop", 0.0), it))
        scored.sort(key=lambda x: (-x[0], -x[1], x[2]["sym"]))
        res = [{k: v for k, v in it.items() if not k.startswith("_")} for _, _, it in scored[:limit]]
        return {"items": res, "counts": counts, "total": len(scored), "cats": [{"k": k, "label": l} for k, l in CATS]}

    def info(self, key: str) -> dict | None:
        for s in self.app.symbols():
            if s["key"] == key:
                fx = _fixed(s)
                return {**s, "cat": s.get("cat") or fx["cat"], "icon": s.get("icon") or fx["icon"]}
        src, _, name = key.partition(":")
        f = self.app.feeds.get(src)
        if f is not None and hasattr(f, "info"):
            return f.info(name)
        return None
