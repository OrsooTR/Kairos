"""Mercati su richiesta: forex, metalli, indici, materie prime, obbligazioni.

Con OANDA collegato (conto demo gratuito): tutti gli strumenti del conto, prezzi in tempo reale e storico candele.
Senza OANDA: forex e metalli dalle quotazioni pubbliche Swissquote, storico 1 minuto da Dukascopy.
Il feed segue solo i simboli aperti in un grafico, in watchlist o richiesti da poco: niente traffico inutile.
"""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone

import httpx

from ..bars import resample
from .base import Feed, best_base, now_ms
from .context import DUKA_M1, SQ_URL, decode_m1
from .oanda import GRAN, REST

CCY = {"USD": "Dollaro USA", "EUR": "Euro", "GBP": "Sterlina", "JPY": "Yen", "CHF": "Franco svizzero", "AUD": "Dollaro australiano",
       "NZD": "Dollaro neozelandese", "CAD": "Dollaro canadese", "SEK": "Corona svedese", "NOK": "Corona norvegese", "DKK": "Corona danese",
       "PLN": "Zloty", "HUF": "Fiorino", "CZK": "Corona ceca", "TRY": "Lira turca", "ZAR": "Rand", "MXN": "Peso messicano", "SGD": "Dollaro di Singapore",
       "HKD": "Dollaro di Hong Kong", "CNH": "Yuan offshore", "THB": "Baht", "INR": "Rupia", "CNY": "Yuan"}
METALS = {"XAU": "Oro", "XAG": "Argento", "XPT": "Platino", "XPD": "Palladio", "XCU": "Rame"}
MAJOR = ["EUR", "GBP", "AUD", "NZD", "USD", "CAD", "CHF", "JPY"]
NAMES = {
    "SPX500_USD": "S&P 500", "NAS100_USD": "Nasdaq 100", "US30_USD": "Dow Jones 30", "US2000_USD": "Russell 2000", "DE30_EUR": "DAX 40",
    "DE40_EUR": "DAX 40", "UK100_GBP": "FTSE 100", "JP225_USD": "Nikkei 225", "JP225Y_JPY": "Nikkei 225 (yen)", "FR40_EUR": "CAC 40",
    "EU50_EUR": "Euro Stoxx 50", "ES35_EUR": "IBEX 35", "NL25_EUR": "AEX 25", "CH20_CHF": "SMI 20", "AU200_AUD": "ASX 200", "HK33_HKD": "Hang Seng",
    "CN50_USD": "China A50", "SG30_SGD": "Singapore 30", "IN50_USD": "India 50", "CHINAH_HKD": "Hang Seng China Enterprises", "TWIX_USD": "Taiwan",
    "WTICO_USD": "Petrolio WTI", "BCO_USD": "Petrolio Brent", "NATGAS_USD": "Gas naturale", "CORN_USD": "Mais", "WHEAT_USD": "Grano",
    "SOYBN_USD": "Soia", "SUGAR_USD": "Zucchero", "XCU_USD": "Rame", "USB02Y_USD": "Treasury USA 2 anni", "USB05Y_USD": "Treasury USA 5 anni",
    "USB10Y_USD": "Treasury USA 10 anni", "USB30Y_USD": "Treasury USA 30 anni", "DE10YB_EUR": "Bund tedesco 10 anni", "UK10YB_GBP": "Gilt UK 10 anni",
}
COMMOD = {"WTICO", "BCO", "NATGAS", "CORN", "WHEAT", "SOYBN", "SUGAR", "XCU"}


def classify(inst: str, typ: str, tags: list | None = None) -> str:
    base = inst.split("_")[0]
    for t in tags or []:
        if t.get("type") == "ASSET_CLASS":
            n = str(t.get("name", "")).upper()
            if "COMMOD" in n:
                return "commodity" if base not in METALS else "metal"
            if "BOND" in n:
                return "bond"
            if "INDEX" in n:
                return "index"
            if "METAL" in n:
                return "metal"
    if typ == "CURRENCY":
        return "fx"
    if typ == "METAL" or base in METALS:
        return "metal"
    if base in COMMOD:
        return "commodity"
    if base.startswith("USB") or base.endswith("YB"):
        return "bond"
    return "index"


def fx_sub(a: str, b: str) -> str:
    if a in MAJOR and b in MAJOR:
        return "Major" if "USD" in (a, b) else "Cross"
    return "Esotico"


class MarketsFeed(Feed):
    name = "mkt"

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.spot = None          # SpotFeed: da qui il client OANDA, se collegato
        self.catalog: dict[str, dict] = {}
        self.cat_src = None
        self.cat_t = 0.0
        self.m1: dict[str, dict[int, dict]] = {}
        self.duka_days: dict[str, set] = {}
        self.px: dict[str, tuple[float, float]] = {}
        self.provider = "swissquote"

    def _oanda(self):
        return getattr(self.spot, "oanda", None)

    # ------------------------------------------------------------------ catalogo
    def _static_catalog(self) -> dict[str, dict]:
        """Senza OANDA: forex tra le 8 valute principali e metalli, tutti in tempo reale da Swissquote."""
        out = {}
        for i, a in enumerate(MAJOR):
            for b in MAJOR[i + 1:]:
                s = a + b
                jpy = b == "JPY"
                out[s] = {"sym": s, "inst": f"{a}_{b}", "cat": "fx", "sub": fx_sub(a, b), "name": f"{CCY[a]} / {CCY[b]}",
                          "digits": 3 if jpy else 5, "tick": 0.001 if jpy else 0.00001, "point": 1000 if jpy else 100000, "icon": {"t": "fx", "a": a, "b": b}}
        for m in ("XAU", "XAG", "XPT", "XPD"):
            s = m + "USD"
            out[s] = {"sym": s, "inst": f"{m}_USD", "cat": "metal", "sub": "Spot", "name": f"{METALS[m]} / Dollaro", "digits": 2 if m != "XAG" else 3,
                      "tick": 0.01 if m != "XAG" else 0.001, "point": 1000, "icon": {"t": "metal", "a": m}, "duka": m in ("XAU", "XAG")}
        for s, v in out.items():
            v.setdefault("duka", v["cat"] == "fx")
        return out

    async def refresh_catalog(self, force: bool = False) -> None:
        cli = self._oanda()
        src = "oanda" if cli else "static"
        if not force and src == self.cat_src and time.time() - self.cat_t < 6 * 3600:
            return
        cat = self._static_catalog()
        if cli:
            try:
                acc = await cli.ensure_account()
                async with httpx.AsyncClient(timeout=20, headers=cli.headers) as http:
                    r = await http.get(f"{REST[cli.env]}/v3/accounts/{acc}/instruments")
                    r.raise_for_status()
                    cat = {}
                    for it in r.json().get("instruments", []):
                        inst = it["name"]
                        s = inst.replace("_", "")
                        kind = classify(inst, it.get("type", ""), it.get("tags"))
                        prec = int(it.get("displayPrecision", 5))
                        a, b = (inst.split("_") + [""])[:2]
                        if kind == "fx":
                            name, icon, sub = f"{CCY.get(a, a)} / {CCY.get(b, b)}", {"t": "fx", "a": a, "b": b}, fx_sub(a, b)
                        elif kind == "metal":
                            name, icon, sub = f"{METALS.get(a, a)} / {CCY.get(b, b)}", {"t": "metal", "a": a}, "Spot"
                        else:
                            name, icon, sub = NAMES.get(inst, it.get("displayName", inst)), {"t": kind, "a": a}, {"index": "CFD su indice", "commodity": "CFD", "bond": "CFD su obbligazione"}.get(kind, "CFD")
                        cat[s] = {"sym": s, "inst": inst, "cat": kind, "sub": sub, "name": name, "digits": prec, "tick": 10 ** -prec, "icon": icon, "duka": False}
            except Exception as exc:
                self.message = f"elenco strumenti OANDA: {type(exc).__name__}"
                src = "static"
        self.catalog, self.cat_src, self.cat_t = cat, src, time.time()

    def entries(self) -> list[dict]:
        live = bool(self._oanda())
        out = []
        for s, v in self.catalog.items():
            out.append({"key": f"mkt:{s}", "sym": s, "name": v["name"], "cat": v["cat"], "sub": v["sub"], "venue": "OANDA" if live else "Swissquote",
                        "icon": v["icon"], "live": True, "digits": v["digits"], "tick": v["tick"]})
        if not live:  # strumenti disponibili solo con OANDA: in elenco, ma da sbloccare
            for inst, name in NAMES.items():
                base = inst.split("_")[0]
                s = inst.replace("_", "")
                if s in self.catalog or inst in ("DE30_EUR",):
                    continue
                kind = classify(inst, "CFD")
                out.append({"key": f"mkt:{s}", "sym": s, "name": name, "cat": kind, "sub": "CFD", "venue": "OANDA", "icon": {"t": kind, "a": base},
                            "live": False, "needs": "oanda"})
        return out

    def info(self, s: str) -> dict | None:
        v = self.catalog.get(s)
        if not v:
            return None
        return {"key": f"mkt:{s}", "name": s, "venue": "OANDA" if self._oanda() else "Swissquote", "desc": v["name"], "tick": v["tick"], "digits": v["digits"],
                "trades": False, "book": False, "live": True, "cat": v["cat"], "icon": v["icon"]}

    def symbols(self):
        return []  # i simboli arrivano dal catalogo, non dall'elenco fisso

    def status(self):
        st = super().status()
        st["provider"] = self.provider
        st["catalog"] = len(self.catalog)
        st["following"] = sorted(self.hub.wanted("mkt"))
        return st

    # ------------------------------------------------------------------ dati
    def _bar(self, sym: str, t: int, price: float) -> None:
        m = (t // 60000) * 60000
        bars = self.m1.setdefault(sym, {})
        b = bars.get(m)
        if b is None:
            bars[m] = {"t": m, "o": price, "h": price, "l": price, "c": price, "v": 1.0}
            if len(bars) > 20000:
                for k in sorted(bars)[:3000]:
                    bars.pop(k, None)
        else:
            b["h"] = max(b["h"], price); b["l"] = min(b["l"], price); b["c"] = price; b["v"] += 1

    def _price(self, sym: str, t: int, bid: float, ask: float) -> None:
        if self.px.get(sym) == (bid, ask):
            return
        self.px[sym] = (bid, ask)
        self.mark(t)
        self._bar(sym, t, bid)
        self.hub.quote(f"mkt:{sym}", t, bid, ask)

    async def start(self):
        await self.refresh_catalog(force=True)
        async with httpx.AsyncClient(timeout=10, headers={"User-Agent": "Mozilla/5.0 Kairos"}) as http:
            while True:
                try:
                    await self.refresh_catalog()
                    want = [s for s in self.hub.wanted("mkt") if s in self.catalog]
                    cli = self._oanda()
                    if not want:
                        self.state, self.message = "idle", f"{len(self.catalog)} strumenti disponibili · nessuno aperto"
                    elif cli:
                        await self._poll_oanda(http, cli, want)
                    else:
                        await self._poll_swissquote(http, want)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    self.state, self.message = "error", f"{type(exc).__name__}: {exc}"
                await asyncio.sleep(1.0 if self._oanda() else 2.0)

    async def _poll_oanda(self, http, cli, want: list[str]) -> None:
        self.provider = "oanda"
        acc = await cli.ensure_account()
        names = {self.catalog[s]["inst"]: s for s in want}
        r = await http.get(f"{REST[cli.env]}/v3/accounts/{acc}/pricing", params={"instruments": ",".join(names)}, headers=cli.headers)
        r.raise_for_status()
        for p in r.json().get("prices", []):
            s = names.get(p.get("instrument"))
            if s and p.get("bids") and p.get("asks"):
                self._price(s, int(float(p["time"]) * 1000), float(p["bids"][0]["price"]), float(p["asks"][0]["price"]))
        self.state, self.message = "live", f"OANDA · {len(names)} strumenti seguiti su {len(self.catalog)}"

    async def _poll_swissquote(self, http, want: list[str]) -> None:
        self.provider = "swissquote"
        ok = 0
        for s in want:
            a, b = self.catalog[s]["inst"].split("_")
            try:
                r = await http.get(SQ_URL.format(a=a, b=b))
                r.raise_for_status()
                best = None
                for node in r.json():
                    for pr in node.get("spreadProfilePrices", []):
                        bid, ask = float(pr["bid"]), float(pr["ask"])
                        if best is None or ask - bid < best[1] - best[0]:
                            best = (bid, ask, int(node.get("ts") or now_ms()))
                if best:
                    self._price(s, best[2], best[0], best[1])
                    ok += 1
            except Exception:
                continue
        self.state = "live" if ok else "error"
        self.message = f"Swissquote pubblico · {ok}/{len(want)} strumenti" if ok else "Swissquote non raggiungibile"

    async def _duka(self, sym: str, days: int) -> None:
        meta = self.catalog.get(sym, {})
        if not meta.get("duka"):
            return
        done = self.duka_days.setdefault(sym, set())
        today = datetime.now(timezone.utc).date()
        want = [today - timedelta(days=k) for k in range(1, days + 1)]
        want = [d for d in want if d.weekday() != 5 and d not in done]
        if not want:
            return
        sem = asyncio.Semaphore(4)
        async with httpx.AsyncClient(timeout=15, headers={"User-Agent": "Mozilla/5.0 Kairos"}) as http:
            async def one(d):
                async with sem:
                    try:
                        r = await http.get(DUKA_M1.format(sym=sym, y=d.year, m=d.month - 1, d=d.day))
                        if r.status_code != 200:
                            return
                        day_ms = int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp() * 1000)
                        bars = self.m1.setdefault(sym, {})
                        for b in decode_m1(r.content, day_ms, meta["point"]):
                            bars.setdefault(b["t"], b)
                        done.add(d)
                    except Exception:
                        return
            await asyncio.gather(*(one(d) for d in want))

    async def bars(self, sym, tf, limit, end):
        self.hub.pin(f"mkt:{sym}")
        if sym not in self.catalog:
            await self.refresh_catalog()
            if sym not in self.catalog:
                return None
        cli = self._oanda()
        if cli:
            base = tf if tf in GRAN else best_base(tf, list(GRAN))
            if base is None:
                return None
            rows = await cli.candles(self.catalog[sym]["inst"], GRAN[base], min(5000 * 4, limit * (tf // base)), end)
            return (resample(rows, tf) if base != tf else rows)[-limit:]
        if tf < 60:
            return None
        await self._duka(sym, max(2, min(30, (limit * tf) // 86400 + 2)))
        src = self.m1.get(sym, {})
        rows = [src[k] for k in sorted(src) if not end or k <= end]
        return (resample(rows, tf) if tf != 60 else rows)[-limit:]
