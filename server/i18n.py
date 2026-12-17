"""Lingua di Kairos: quella scelta nel launcher o nelle impostazioni (config.json, chiave "lang"), altrimenti quella di Windows."""
from __future__ import annotations

import locale
import os
import sys

LANGS = ["it", "en"]


def system_lang() -> str:
    code = ""
    if sys.platform == "win32":
        try:
            import ctypes
            lcid = ctypes.windll.kernel32.GetUserDefaultUILanguage()
            code = locale.windows_locale.get(lcid, "")
        except Exception:
            code = ""
    if not code:
        for var in ("LC_ALL", "LC_MESSAGES", "LANG"):
            if os.environ.get(var):
                code = os.environ[var]
                break
    if not code:
        try:
            code = locale.getlocale()[0] or ""
        except Exception:
            code = ""
    base = code.replace("-", "_").split("_")[0].lower()
    return base if base in LANGS else "en"


def current_lang(cfg: dict) -> str:
    v = str(cfg.get("lang") or "").lower()
    return v if v in LANGS else system_lang()


# ---------- testi mostrati fuori dalla pagina (notifiche di Windows, menu dell'icona, Telegram) ----------
# La pagina si traduce da sola; qui servono gli stessi cataloghi (web/dist/i18n/<lingua>.json).
import json
import re
import time
from pathlib import Path

_CAT: dict[str, tuple[dict, list]] = {}
_LANG_CACHE: tuple[float, str] = (0.0, "it")


def _lang_now() -> str:
    global _LANG_CACHE
    t, v = _LANG_CACHE
    if time.time() - t > 5:
        try:
            from .config import load_config
            v = current_lang(load_config())
        except Exception:
            v = system_lang()
        _LANG_CACHE = (time.time(), v)
    return v


def _catalog(lang: str) -> tuple[dict, list]:
    if lang not in _CAT:
        cat: dict = {}
        root = Path(__file__).resolve().parents[1] / "web"
        for p in (root / "dist" / "i18n" / f"{lang}.json", root / "public" / "i18n" / f"{lang}.json"):
            if p.exists():
                try:
                    cat = json.loads(p.read_text(encoding="utf-8"))
                    break
                except Exception:
                    pass
        pats = []
        for k, v in cat.items():
            if "{" in k:
                rx = "^" + re.sub(r"\\\{(\d+)\\\}", r"(?P<g\1>.*?)", re.escape(k)) + "$"
                try:
                    pats.append((re.compile(rx, re.S), re.compile(rx.replace(".*?)", ".*)"), re.S), v))
                except re.error:
                    pass
        pats.sort(key=lambda x: -len(x[0].pattern))
        _CAT[lang] = (cat, pats)
    return _CAT[lang]


def tr(text: str) -> str:
    """Traduce un testo italiano già composto nella lingua attuale (uguale se non c'è traduzione)."""
    lang = _lang_now()
    if lang == "it" or not text:
        return text
    cat, pats = _catalog(lang)

    def one(s: str, depth: int = 0) -> str:
        if s in cat:
            return cat[s]
        if depth > 2:
            return s
        for rx, rxg, v in pats:
            m = rx.match(s)
            if m:
                def fill(mm):
                    out, miss = v, 0
                    for name, val in mm.groupdict().items():
                        t = one(val, depth + 1)
                        if t == val and " " in val.strip() and re.search(r"[A-Za-zÀ-ÿ]{2}", val):
                            miss += 1
                        out = out.replace("{" + name[1:] + "}", t)
                    return out, miss
                out, miss = fill(m)
                if miss:
                    m2 = rxg.match(s)
                    if m2:
                        out2, miss2 = fill(m2)
                        if miss2 < miss:
                            out = out2
                return out
        for sep in (" · ", " — ", "\n"):
            if sep in s:
                return sep.join(one(p, depth + 1) for p in s.split(sep))
        if ": " in s:
            a, b = s.split(": ", 1)
            return f"{one(a, depth + 1)}: {one(b, depth + 1)}"
        return s

    return one(text)
