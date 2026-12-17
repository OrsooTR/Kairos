"""Mercati di contesto per l'oro, tutti gratuiti: cambi, argento, DXY sintetico, S&P 500, rendimenti USA.

Tempo reale:
  - con OANDA collegato: prezzi dal conto (anche S&P 500 come CFD SPX500_USD);
  - senza OANDA: quotazioni pubbliche Swissquote ogni pochi secondi.
Storico intraday: candele 1 minuto gratuite di Dukascopy (ultimi giorni) o di OANDA.
Rendimenti dei Treasury: serie giornaliere della Federal Reserve (FRED), senza chiave.

Il DXY e' ricostruito con la formula ufficiale ICE dai sei cambi che lo compongono.
"""
from __future__ import annotations

import asyncio
import csv
import io
import lzma
import math
import struct
import time
from datetime import datetime, timedelta, timezone

import httpx

from ..bars import resample
from .base import Feed, now_ms

SQ_URL = "https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/{a}/{b}"
DUKA_M1 = "https://datafeed.dukascopy.com/datafeed/{sym}/{y}/{m:02d}/{d:02d}/BID_candles_min_1.bi5"
# candele orarie di un mese intero (record come quelle a 1 minuto, secondi dall'inizio del mese)
DUKA_H1 = "https://datafeed.dukascopy.com/datafeed/{sym}/{y}/{m:02d}/BID_candles_hour_1.bi5"
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}"

# composizione del Dollar Index (ICE): DXY = 50.14348112 * prod(cambio ^ peso)
DXY_W = {"EURUSD": -0.576, "USDJPY": 0.136, "GBPUSD": -0.119, "USDCAD": 0.091, "USDSEK": 0.042, "USDCHF": 0.036}
DXY_K = 50.14348112

MARKETS = {
    "XAGUSD": {"desc": "Argento spot", "digits": 3, "tick": 0.001, "point": 1000},
    "EURUSD": {"desc": "Euro / Dollaro", "digits": 5, "tick": 0.00001, "point": 100000},
    "USDJPY": {"desc": "Dollaro / Yen", "digits": 3, "tick": 0.001, "point": 1000},
    "GBPUSD": {"desc": "Sterlina / Dollaro", "digits": 5, "tick": 0.00001, "point": 100000},
    "USDCAD": {"desc": "Dollaro / Dollaro canadese", "digits": 5, "tick": 0.00001, "point": 100000},
    "USDSEK": {"desc": "Dollaro / Corona svedese", "digits": 5, "tick": 0.00001, "point": 100000},
    "USDCHF": {"desc": "Dollaro / Franco svizzero", "digits": 5, "tick": 0.00001, "point": 100000},
}
DERIVED = {"DXY": {"desc": "Dollar Index continuo, senza gap (ricostruito dai 6 cambi ICE)", "digits": 3, "tick": 0.001}}
OANDA_ONLY = {"US500": {"desc": "S&P 500 (CFD OANDA)", "digits": 1, "tick": 0.1, "inst": "SPX500_USD"}}
FRED = {
    "US10Y": {"sid": "DGS10", "desc": "Rendimento Treasury USA 10 anni (giornaliero, FRED)"},
    "US10Y_REAL": {"sid": "DFII10", "desc": "Rendimento reale USA 10 anni, TIPS (giornaliero, FRED)"},
    "GVZ": {"sid": "GVZCLS", "desc": "Volatilità implicita dell'oro a 30 giorni, indice CBOE GVZ (giornaliero, FRED)"},
}


def decode_m1(raw: bytes, day_ms: int, point: int) -> list[dict]:
    """Candele 1m Dukascopy: record big-endian (secondi, apertura, chiusura, minimo, massimo, volume)."""
    if not raw:
        return []
    data = lzma.decompress(raw, format=lzma.FORMAT_ALONE)
    out = []
    for k in range(len(data) // 24):
        sec, o, c, lo, hi, v = struct.unpack_from(">5if", data, k * 24)
        vals = (o / point, c / point, lo / point, hi / point)
        if min(vals) <= 0:
            continue
        out.append({"t": day_ms + sec * 1000, "o": vals[0], "h": max(vals), "l": min(vals), "c": vals[1], "v": float(v)})
    return out


class ContextFeed(Feed):
    name = "ctx"

    def __init__(self, cfg, hub, store):
        super().__init__(cfg, hub, store)
        self.spot = None  # SpotFeed, per usare OANDA quando e' collegato
        self.m1: dict[str, dict[int, dict]] = {}
        self.daily: dict[str, list[dict]] = {}
        self.px: dict[str, tuple[float, float]] = {}
        self.provider = "swissquote"
        self.loaded: set[str] = set()
        self.h1: dict[str, dict[int, dict]] = {}       # candele orarie dei cambi del DXY, per lo storico lungo
        self.duka_days: dict[str, set] = {}
        self.duka_months: dict[str, set] = {}

    # ----------------------------------------------------------------- simboli
    def _oanda(self):
        return getattr(self.spot, "oanda", None)

    def names(self) -> list[str]:
        want = self.cfg.get("symbols") or (list(MARKETS) + list(DERIVED) + list(OANDA_ONLY) + list(FRED))
        return [s for s in want if s in MARKETS or s in DERIVED or s in FRED or (s in OANDA_ONLY and self._oanda())]

    def symbols(self):
        out = []
        for s in self.names():
            meta = MARKETS.get(s) or DERIVED.get(s) or OANDA_ONLY.get(s) or {"desc": FRED[s]["desc"], "digits": 3, "tick": 0.001}
            out.append({
                "key": f"ctx:{s}", "name": s, "venue": "Contesto", "desc": meta["desc"],
                "tick": meta["tick"], "digits": meta["digits"], "trades": False, "book": False,
                "live": s not in FRED, "daily_only": s in FRED,
            })
        return out

    def status(self):
        st = super().status()
        st["provider"] = self.provider
        st["loaded"] = sorted(self.loaded)
        return st

    # ------------------------------------------------------------------- dati
    def _bar(self, sym: str, t: int, price: float) -> None:
        m = (t // 60000) * 60000
        bars = self.m1.setdefault(sym, {})
        b = bars.get(m)
        if b is None:
            o = price
            if sym == "DXY" and bars:
                # indice continuo: ogni candela apre sulla chiusura della precedente, nessun gap
                pk = max(bars)
                if pk < m:
                    o = bars[pk]["c"]
            bars[m] = {"t": m, "o": o, "h": max(o, price), "l": min(o, price), "c": price, "v": 1.0}
            if len(bars) > 15000:  # ~10 giorni
                for k in sorted(bars)[:2000]:
                    bars.pop(k, None)
        else:
            b["h"] = max(b["h"], price)
            b["l"] = min(b["l"], price)
            b["c"] = price
            b["v"] += 1

    def _price(self, sym: str, t: int, bid: float, ask: float) -> None:
        if self.px.get(sym) == (bid, ask):
            return
        self.px[sym] = (bid, ask)
        self.mark(t)
        self._bar(sym, t, bid)
        self.hub.quote(f"ctx:{sym}", t, bid, ask, record=False)
        if sym in DXY_W and all(k in self.px for k in DXY_W):
            mids = {k: (self.px[k][0] + self.px[k][1]) / 2 for k in DXY_W}
            dxy = DXY_K * math.prod(mids[k] ** w for k, w in DXY_W.items())
            self._bar("DXY", t, dxy)
            self.hub.quote("ctx:DXY", t, round(dxy, 4), round(dxy, 4), record=False)

    @staticmethod
    def _combine(comps: list[dict[int, dict]]) -> dict[int, dict]:
        """DXY dalle candele dei 6 cambi senza buchi: su ogni istante in cui almeno un cambio ha una candela, quelli
        fermi restano sull'ultima chiusura (non si scartano i minuti in cui la corona svedese non scambia); ogni candela
        apre sulla chiusura della precedente, quindi neanche i weekend lasciano un gap."""
        if not all(comps):
            return {}
        start = max(min(c) for c in comps)            # da quando ci sono tutti e sei
        times = sorted({t for c in comps for t in c if t >= start})
        last: list[dict | None] = [None] * len(comps)
        for k, c in enumerate(comps):                 # ultima candela prima dell'inizio comune
            prev = [t for t in c if t <= start]
            last[k] = c[max(prev)] if prev else None
        out: dict[int, dict] = {}
        prev_c = None
        ws = list(DXY_W.values())
        for t in times:
            vals = []
            for k, c in enumerate(comps):
                b = c.get(t)
                if b is not None:
                    last[k] = b
                    vals.append(b)
                else:
                    lb = last[k]
                    if lb is None:
                        break
                    vals.append({"o": lb["c"], "h": lb["c"], "l": lb["c"], "c": lb["c"]})
            else:
                bar = {"t": t, "v": 0.0}
                for f in ("o", "h", "l", "c"):
                    bar[f] = DXY_K * math.prod(v[f] ** w for v, w in zip(vals, ws))
                if prev_c is not None:
                    bar["o"] = prev_c
                bar["h"] = max(bar["o"], bar["h"], bar["l"], bar["c"])
                bar["l"] = min(bar["o"], bar["h"], bar["l"], bar["c"])
                out[t] = bar
                prev_c = bar["c"]
        return out

    def _rebuild_dxy(self) -> None:
        built = self._combine([self.m1.get(k, {}) for k in DXY_W])
        if not built:
            return
        cur = self.m1.setdefault("DXY", {})
        last_live = max(cur) if cur else None
        for t, b in built.items():
            if t != last_live:          # la candela in corso resta quella dal vivo
                cur[t] = b

    def _dxy_hourly(self) -> list[dict]:
        """Storico lungo del DXY dalle candele orarie, raccordato con quelle a 1 minuto piu' recenti."""
        h = self._combine([self.h1.get(k, {}) for k in DXY_W])
        m1 = self.m1.get("DXY", {})
        first_m1 = min(m1) if m1 else None
        rows = [h[t] for t in sorted(h) if first_m1 is None or t < (first_m1 // 3600000) * 3600000]
        recent = resample([m1[t] for t in sorted(m1)], 3600) if m1 else []
        out = rows + recent
        for a, b in zip(out, out[1:]):       # continuita' anche nel punto di raccordo
            if b["o"] != a["c"]:
                b["o"] = a["c"]
                b["h"], b["l"] = max(b["h"], b["o"]), min(b["l"], b["o"])
        return out

    async def _ensure_dxy(self, days: int, months: int) -> None:
        """Scarica da Dukascopy i giorni a 1 minuto e i mesi orari dei 6 cambi che mancano."""
        today = datetime.now(timezone.utc).date()
        sem = asyncio.Semaphore(6)
        async with httpx.AsyncClient(timeout=20, headers={"User-Agent": "Mozilla/5.0 Kairos"}) as http:
            async def day(sym, d):
                done = self.duka_days.setdefault(sym, set())
                if d in done or d.weekday() == 5:
                    return
                async with sem:
                    try:
                        r = await http.get(DUKA_M1.format(sym=sym, y=d.year, m=d.month - 1, d=d.day))
                        if r.status_code != 200:
                            return
                        day_ms = int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp() * 1000)
                        bars = self.m1.setdefault(sym, {})
                        for b in decode_m1(r.content, day_ms, MARKETS[sym]["point"]):
                            bars.setdefault(b["t"], b)
                        done.add(d)
                    except Exception:
                        return

            async def month(sym, y, mo):
                done = self.duka_months.setdefault(sym, set())
                cur = (y, mo) == (today.year, today.month)
                if (y, mo) in done and not cur:
                    return
                async with sem:
                    try:
                        r = await http.get(DUKA_H1.format(sym=sym, y=y, m=mo - 1))
                        if r.status_code != 200:
                            return
                        m_ms = int(datetime(y, mo, 1, tzinfo=timezone.utc).timestamp() * 1000)
                        bars = self.h1.setdefault(sym, {})
                        for b in decode_m1(r.content, m_ms, MARKETS[sym]["point"]):
                            bars[b["t"]] = b
                        done.add((y, mo))
                    except Exception:
                        return

            jobs = [day(s, today - timedelta(days=k)) for s in DXY_W for k in range(0, days + 1)]
            y, mo = today.year, today.month
            for _ in range(months):
                jobs += [month(s, y, mo) for s in DXY_W]
                mo -= 1
                if mo == 0:
                    y, mo = y - 1, 12
            await asyncio.gather(*jobs)
        self._rebuild_dxy()

    # ---------------------------------------------------------------- storico
    async def _dukascopy_history(self, http: httpx.AsyncClient, days: int) -> None:
        today = datetime.now(timezone.utc).date()
        sem = asyncio.Semaphore(4)

        async def one(sym: str, d) -> None:
            if d.weekday() == 5:
                return
            url = DUKA_M1.format(sym=sym, y=d.year, m=d.month - 1, d=d.day)
            async with sem:
                try:
                    r = await http.get(url)
                    if r.status_code != 200:
                        return
                    day_ms = int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp() * 1000)
                    for b in decode_m1(r.content, day_ms, MARKETS[sym]["point"]):
                        self.m1.setdefault(sym, {}).setdefault(b["t"], b)
                    self.loaded.add(sym)
                except Exception:
                    return

        jobs = [one(s, today - timedelta(days=k)) for s in MARKETS if s in self.names() or s in DXY_W for k in range(1, days + 1)]
        await asyncio.gather(*jobs)
        self._rebuild_dxy()

    async def _oanda_history(self) -> None:
        cli = self._oanda()
        if not cli:
            return
        for s in [x for x in self.names() if x in MARKETS or x in OANDA_ONLY]:
            inst = OANDA_ONLY.get(s, {}).get("inst", s)
            try:
                rows = await cli.candles(inst, "M1", 4000)
            except Exception:
                continue
            bars = self.m1.setdefault(s, {})
            for b in rows:
                bars[b["t"]] = b
            self.loaded.add(s)
        self._rebuild_dxy()

    async def _fred(self, http: httpx.AsyncClient) -> None:
        for s, meta in FRED.items():
            if s not in self.names():
                continue
            try:
                r = await http.get(FRED_CSV.format(sid=meta["sid"]))
                r.raise_for_status()
                rows = list(csv.reader(io.StringIO(r.text)))
                out = []
                for row in rows[1:]:
                    if len(row) < 2 or row[1] in (".", ""):
                        continue
                    try:
                        t = int(datetime.strptime(row[0], "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp() * 1000)
                        v = float(row[1])
                    except ValueError:
                        continue
                    out.append({"t": t, "o": v, "h": v, "l": v, "c": v, "v": 0.0})
                if out:
                    self.daily[s] = out[-3000:]
                    self.loaded.add(s)
                    last = out[-1]
                    self.hub.quote(f"ctx:{s}", last["t"], last["c"], last["c"], record=False)
            except Exception as exc:
                self.message = f"FRED {s}: {type(exc).__name__}"

    # ------------------------------------------------------------ tempo reale
    async def start(self):
        days = int(self.cfg.get("history_days", 4))
        async with httpx.AsyncClient(timeout=15, headers={"User-Agent": "Mozilla/5.0 Kairos"}) as http:
            asyncio.create_task(self._dukascopy_history(http, days))
            last_fred = 0.0
            last_oanda_hist = None
            while True:
                if time.time() - last_fred > 6 * 3600:
                    last_fred = time.time()
                    asyncio.create_task(self._fred(http))
                cli = self._oanda()
                if cli and last_oanda_hist is not cli:
                    last_oanda_hist = cli
                    asyncio.create_task(self._oanda_history())
                try:
                    if cli:
                        await self._poll_oanda(http, cli)
                    else:
                        await self._poll_swissquote(http)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    self.state, self.message = "error", f"{type(exc).__name__}: {exc}"
                await asyncio.sleep(2 if cli else float(self.cfg.get("poll_s", 4)))

    async def _poll_swissquote(self, http: httpx.AsyncClient) -> None:
        self.provider = "swissquote"
        ok = 0
        for s in MARKETS:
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
                    ok += 1
            except Exception:
                continue
        if ok:
            self.state, self.message = "live", f"Swissquote pubblico · {ok} mercati"
        else:
            self.state, self.message = "error", "Swissquote non raggiungibile"

    async def _poll_oanda(self, http: httpx.AsyncClient, cli) -> None:
        from .oanda import REST

        self.provider = "oanda"
        acc = await cli.ensure_account()
        names = {(OANDA_ONLY.get(s, {}).get("inst") or f"{s[:3]}_{s[3:]}"): s for s in self.names() if s in MARKETS or s in OANDA_ONLY}
        r = await http.get(f"{REST[cli.env]}/v3/accounts/{acc}/pricing", params={"instruments": ",".join(names)}, headers=cli.headers)
        r.raise_for_status()
        n = 0
        for p in r.json().get("prices", []):
            s = names.get(p.get("instrument"))
            if not s or not p.get("bids") or not p.get("asks"):
                continue
            self._price(s, int(float(p["time"]) * 1000), float(p["bids"][0]["price"]), float(p["asks"][0]["price"]))
            n += 1
        self.state, self.message = "live", f"OANDA · {n} mercati"

    async def bars(self, sym, tf, limit, end):
        if sym in FRED:
            rows = self.daily.get(sym, [])
            if end:
                rows = [b for b in rows if b["t"] <= end]
            return (resample(rows, tf) if tf > 86400 else rows)[-limit:]
        if tf < 60:
            return None
        if sym == "DXY":
            span_days = (limit * tf) / 86400
            if tf >= 3600 and span_days > 20:
                await self._ensure_dxy(5, max(1, min(36, int(span_days / 30) + 2)))
                rows = self._dxy_hourly()
                if end:
                    rows = [b for b in rows if b["t"] <= end]
                out = (resample(rows, tf) if tf != 3600 else rows)[-limit:]
                # se le candele orarie non arrivano (o sono poche) si ripiega sui 30 giorni a 1 minuto
                if len(out) >= min(limit, 24 * 25 * 3600 // tf):
                    return out
            await self._ensure_dxy(max(2, min(30, int(span_days) + 2)), 0)
        src = self.m1.get(sym, {})
        rows = [src[k] for k in sorted(src) if not end or k <= end]
        return (resample(rows, tf) if tf != 60 else rows)[-limit:]
