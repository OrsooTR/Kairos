"""Dati di contesto gratuiti per l'oro, scaricati e tenuti in cache:

- calendario economico della settimana (feed pubblico di ForexFactory), con lo storico delle settimane viste;
- report Commitments of Traders della CFTC sull'oro COMEX (posizionamento settimanale);
- derivati dei perpetual XAUUSDT: open interest, funding, rapporto long/short, volumi taker (Binance e Bybit);
- liquidazioni forzate dei perpetual, ricevute in tempo reale dai feed e salvate su disco.
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import re
import time
from collections import deque
from datetime import datetime
from pathlib import Path

import httpx

FF_URLS = ["https://nfs.faireconomy.media/ff_calendar_thisweek.json", "https://nfs.faireconomy.media/ff_calendar_nextweek.json"]
CFTC_URL = "https://publicreporting.cftc.gov/resource/72hh-3qpy.json"
GOLD_CODE = "088691"  # oro COMEX
UA = {"User-Agent": "Mozilla/5.0 Kairos"}

# Dati effettivi delle principali uscite USA dalle serie ufficiali FRED (gratuite, senza chiave), nel formato del calendario.
# (regex sul titolo, serie, trasformazione, decimali, unita', massimo distacco tra osservazione e uscita in giorni)
FRED_ACT = [
    (r"^core cpi m/m", "CPILFESL", "mm", 1, "%", 50),
    (r"^cpi m/m", "CPIAUCSL", "mm", 1, "%", 50),
    (r"^core cpi y/y", "CPILFESL", "yy", 1, "%", 50),
    (r"^cpi y/y", "CPIAUCSL", "yy", 1, "%", 50),
    (r"^core ppi m/m", "PPIFES", "mm", 1, "%", 50),
    (r"^ppi m/m", "PPIFIS", "mm", 1, "%", 50),
    (r"^non-farm employment change", "PAYEMS", "diff", 0, "K", 40),
    (r"^unemployment rate", "UNRATE", "lvl", 1, "%", 40),
    (r"^average hourly earnings m/m", "CES0500000003", "mm", 1, "%", 40),
    (r"^unemployment claims", "ICSA", "lvlK", 0, "K", 9),
    (r"^core retail sales m/m", "RSFSXMV", "mm", 1, "%", 50),
    (r"^retail sales m/m", "RSAFS", "mm", 1, "%", 50),
    (r"^core pce price index m/m", "PCEPILFE", "mm", 1, "%", 65),
    (r"^pce price index m/m", "PCEPI", "mm", 1, "%", 65),
    (r"gdp q/q", "A191RL1Q225SBEA", "lvl", 1, "%", 125),
    (r"^jolts job openings", "JTSJOL", "lvlM", 2, "M", 70),
    (r"^federal funds rate", "DFEDTARU", "lvl", 2, "%", 2),
    (r"^durable goods orders m/m", "DGORDER", "mm", 1, "%", 50),
    (r"^housing starts", "HOUST", "lvlM", 2, "M", 50),
    (r"^building permits", "PERMIT", "lvlM", 2, "M", 50),
]


def _ts(s: str) -> int | None:
    try:
        return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)
    except (ValueError, AttributeError):
        return None


def _f(v) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


class Insights:
    def __init__(self, data_dir: Path, hub, cfg: dict):
        self.dir = data_dir
        self.hub = hub
        self.cfg = cfg
        self.calendar: dict[str, dict] = {}
        self.cal_updated = 0
        self.fred_cache: dict[str, tuple[float, list]] = {}
        self.cot: list[dict] = []
        self.cot_updated = 0
        self.derivs_cache: dict[tuple, tuple[float, dict]] = {}
        self.liq: dict[str, deque] = {}
        self.liq_dir = data_dir / "liq"
        self.liq_dir.mkdir(parents=True, exist_ok=True)
        self._load()
        hub.listeners.append(self.on_event)

    # -------------------------------------------------------------- cache
    def _load(self) -> None:
        for name, attr in (("calendar.json", "calendar"), ("cot.json", "cot")):
            p = self.dir / name
            if p.exists():
                try:
                    setattr(self, attr, json.loads(p.read_text(encoding="utf-8")))
                except ValueError:
                    pass

    def _save(self, name: str, obj) -> None:
        p = self.dir / name
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(obj), encoding="utf-8")
        tmp.replace(p)

    # ---------------------------------------------------------- calendario
    async def refresh_calendar(self, http: httpx.AsyncClient) -> None:
        got = 0
        for url in FF_URLS:
            try:
                r = await http.get(url)
                if r.status_code != 200:
                    continue
                for ev in r.json():
                    t = _ts(ev.get("date", ""))
                    if t is None:
                        continue
                    key = f"{ev.get('country')}|{ev.get('title')}|{t}"
                    old = self.calendar.get(key, {})
                    self.calendar[key] = {
                        "t": t, "title": ev.get("title", ""), "country": ev.get("country", ""),
                        "impact": ev.get("impact", ""), "forecast": ev.get("forecast", ""),
                        "previous": ev.get("previous", ""), "actual": ev.get("actual", "") or old.get("actual", ""),
                        **({"actual_src": old["actual_src"]} if old.get("actual_src") and not ev.get("actual") else {}),
                    }
                    got += 1
            except Exception as exc:
                print(f"[calendario] {type(exc).__name__}: {exc}")
        if got:
            cutoff = (time.time() - 120 * 86400) * 1000
            self.calendar = {k: v for k, v in self.calendar.items() if v["t"] >= cutoff}
            self.cal_updated = int(time.time() * 1000)
            self._save("calendar.json", self.calendar)

    async def _fred_series(self, http: httpx.AsyncClient, sid: str) -> list[tuple[int, float]]:
        hit = self.fred_cache.get(sid)
        if hit and time.time() - hit[0] < 90:
            return hit[1]
        r = await http.get(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}")
        r.raise_for_status()
        out = []
        for row in list(csv.reader(io.StringIO(r.text)))[1:]:
            if len(row) < 2 or row[1] in (".", ""):
                continue
            try:
                out.append((int(datetime.strptime(row[0], "%Y-%m-%d").timestamp() * 1000), float(row[1])))
            except ValueError:
                continue
        self.fred_cache[sid] = (time.time(), out)
        return out

    async def fill_actuals(self, http: httpx.AsyncClient) -> None:
        """Dopo un'uscita USA senza dato effettivo nel calendario, lo prende dalla serie ufficiale appena aggiornata."""
        now = time.time() * 1000
        changed = False
        for ev in self.calendar.values():
            if ev.get("actual") or ev.get("country") != "USD" or ev["t"] > now or now - ev["t"] > 8 * 3600_000:
                continue
            title = ev.get("title", "").lower()
            rule = next((r for r in FRED_ACT if re.search(r[0], title)), None)
            if rule is None:
                continue
            _, sid, tr, dec, unit, lag = rule
            try:
                obs = await self._fred_series(http, sid)
            except Exception:
                continue
            if len(obs) < 13:
                continue
            t_last, v = obs[-1]
            # l'ultima osservazione deve essere quella appena pubblicata (periodo di riferimento recente)
            if ev["t"] - t_last > lag * 86400_000:
                continue
            if tr == "mm":
                val = (v / obs[-2][1] - 1) * 100
            elif tr == "yy":
                val = (v / obs[-13][1] - 1) * 100
            elif tr == "diff":
                val = v - obs[-2][1]
            elif tr == "lvlK":
                val = v / 1000
            elif tr == "lvlM":
                val = v / 1000
            else:
                val = v
            ev["actual"] = f"{val:.{dec}f}{unit}"
            ev["actual_src"] = "FRED"
            changed = True
        if changed:
            self._save("calendar.json", self.calendar)

    def _release_window(self) -> bool:
        """C'e' un evento importante uscito da poco (o in arrivo a minuti) senza dato effettivo?"""
        now = time.time() * 1000
        return any(e.get("impact") in ("High", "Medium") and -5 * 60_000 < now - e["t"] < 3 * 3600_000 and not e.get("actual") for e in self.calendar.values())

    def calendar_list(self) -> dict:
        return {"events": sorted(self.calendar.values(), key=lambda e: e["t"]), "updated": self.cal_updated}

    # ----------------------------------------------------------------- COT
    async def refresh_cot(self, http: httpx.AsyncClient) -> None:
        try:
            r = await http.get(CFTC_URL, params={
                "$where": f"cftc_contract_market_code='{GOLD_CODE}'",
                "$order": "report_date_as_yyyy_mm_dd DESC", "$limit": "420"})
            r.raise_for_status()
            rows = r.json()
        except Exception as exc:
            print(f"[COT] {type(exc).__name__}: {exc}")
            return

        def pick(row: dict, base: str):
            """Campo del report per tutte le annate (suffisso _all), robusto ai doppi trattini bassi del dataset."""
            for k, v in row.items():
                n = k.replace("__", "_")
                if n.endswith("_old") or n.endswith("_other"):
                    continue
                if n == base or n == base + "_all":
                    return _f(v)
            return None

        fields = {
            "oi": "open_interest",
            "prod_long": "prod_merc_positions_long", "prod_short": "prod_merc_positions_short",
            "swap_long": "swap_positions_long", "swap_short": "swap_positions_short", "swap_spread": "swap_positions_spread",
            "mm_long": "m_money_positions_long", "mm_short": "m_money_positions_short", "mm_spread": "m_money_positions_spread",
            "other_long": "other_rept_positions_long", "other_short": "other_rept_positions_short", "other_spread": "other_rept_positions_spread",
            "nr_long": "nonrept_positions_long", "nr_short": "nonrept_positions_short",
            "traders": "traders_tot",
            "tr_prod_long": "traders_prod_merc_long", "tr_prod_short": "traders_prod_merc_short",
            "tr_swap_long": "traders_swap_long", "tr_swap_short": "traders_swap_short",
            "tr_mm_long": "traders_m_money_long", "tr_mm_short": "traders_m_money_short",
            "tr_other_long": "traders_other_rept_long", "tr_other_short": "traders_other_rept_short",
            "conc4_long": "conc_net_le_4_tdr_long", "conc4_short": "conc_net_le_4_tdr_short",
            "conc8_long": "conc_net_le_8_tdr_long", "conc8_short": "conc_net_le_8_tdr_short",
        }
        out = []
        for row in rows:
            t = _ts((row.get("report_date_as_yyyy_mm_dd") or "")[:10] + "T00:00:00+00:00")
            if t is None:
                continue
            rec = {"t": t}
            for name, base in fields.items():
                rec[name] = pick(row, base)
            out.append(rec)
        if out:
            self.cot = sorted(out, key=lambda x: x["t"])
            self.cot_updated = int(time.time() * 1000)
            self._save("cot.json", self.cot)

    # ------------------------------------------------------------- derivati
    HISTORY_DAYS = 5          # storia minima delle serie dei derivati al primo caricamento
    PERIOD_MS = {"5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000}

    async def _binance_pages(self, http, url: str, params: dict, period_ms: int, full: bool) -> list:
        """Serie storiche Binance (max 500 punti per richiesta): all'indietro con endTime fino a coprire HISTORY_DAYS."""
        rows: list = []
        end = None
        need = int(self.HISTORY_DAYS * 86_400_000 / period_ms) + 10 if full else 1
        for _ in range(8 if full else 1):
            q = dict(params, limit=500)
            if end is not None:
                q["endTime"] = end
            try:
                r = await http.get(url, params=q)
            except httpx.HTTPError:
                break
            if r.status_code != 200:
                break
            page = r.json()
            if not isinstance(page, list) or not page:
                break
            rows = page + rows
            if len(rows) >= need or len(page) < 500:
                break
            end = int(page[0]["timestamp"]) - 1
        return rows

    async def _bybit_pages(self, http, url: str, params: dict, period_ms: int, full: bool) -> list:
        """Serie storiche Bybit (max 200 punti per richiesta, con cursore)."""
        rows: list = []
        cursor = None
        need = int(self.HISTORY_DAYS * 86_400_000 / period_ms) + 10 if full else 1
        for _ in range(10 if full else 1):
            q = dict(params)
            if cursor:
                q["cursor"] = cursor
            try:
                r = await http.get(url, params=q)
            except httpx.HTTPError:
                break
            if r.status_code != 200:
                break
            res = r.json().get("result") or {}
            page = res.get("list") or []
            rows += page
            cursor = res.get("nextPageCursor")
            if not page or not cursor or len(rows) >= need:
                break
        return rows

    async def derivs(self, venue: str, sym: str, period: str = "5m") -> dict:
        key = (venue, sym, period)
        hit = self.derivs_cache.get(key)
        if hit and time.time() - hit[0] < 60:
            return hit[1]
        # la prima volta scarica almeno HISTORY_DAYS giorni; poi solo l'ultima pagina, unita a quanto gia' in memoria
        full = hit is None
        pms = self.PERIOD_MS.get(period, 300_000)
        out: dict = {"oi": [], "funding": [], "ls": [], "taker": [], "venue": venue, "sym": sym, "period": period}
        async with httpx.AsyncClient(timeout=15, headers=UA) as http:
            if venue == "binance":
                base = self.cfg.get("binance_rest", "https://fapi.binance.com")
                sp = {"symbol": sym, "period": period}
                oi, ls, tk, fr = await asyncio.gather(
                    self._binance_pages(http, f"{base}/futures/data/openInterestHist", sp, pms, full),
                    self._binance_pages(http, f"{base}/futures/data/globalLongShortAccountRatio", sp, pms, full),
                    self._binance_pages(http, f"{base}/futures/data/takerlongshortRatio", sp, pms, full),
                    http.get(f"{base}/fapi/v1/fundingRate", params={"symbol": sym, "limit": 500}),
                    return_exceptions=True)
                if isinstance(oi, list):
                    out["oi"] = [[int(x["timestamp"]), _f(x.get("sumOpenInterest"))] for x in oi]
                if isinstance(ls, list):
                    out["ls"] = [[int(x["timestamp"]), _f(x.get("longShortRatio"))] for x in ls]
                if isinstance(tk, list):
                    out["taker"] = [[int(x["timestamp"]), _f(x.get("buyVol")), _f(x.get("sellVol"))] for x in tk]
                if not isinstance(fr, Exception) and fr.status_code == 200 and isinstance(fr.json(), list):
                    out["funding"] = [[int(x["fundingTime"]), _f(x.get("fundingRate"))] for x in fr.json()]
            elif venue == "bybit":
                base = self.cfg.get("bybit_rest", "https://api.bybit.com")
                bp = {"5m": "5min", "15m": "15min", "30m": "30min", "1h": "1h", "4h": "4h", "1d": "1d"}.get(period, "5min")
                oi, ls, fr = await asyncio.gather(
                    self._bybit_pages(http, f"{base}/v5/market/open-interest", {"category": "linear", "symbol": sym, "intervalTime": bp, "limit": 200}, pms, full),
                    self._bybit_pages(http, f"{base}/v5/market/account-ratio", {"category": "linear", "symbol": sym, "period": bp, "limit": 500}, pms, full),
                    http.get(f"{base}/v5/market/funding/history", params={"category": "linear", "symbol": sym, "limit": 200}),
                    return_exceptions=True)
                if isinstance(oi, list):
                    out["oi"] = [[int(x["timestamp"]), _f(x.get("openInterest"))] for x in oi]
                if isinstance(ls, list):
                    for x in ls:
                        b, s_ = _f(x.get("buyRatio")), _f(x.get("sellRatio"))
                        if b is not None and s_:
                            out["ls"].append([int(x["timestamp"]), b / s_])
                if not isinstance(fr, Exception) and fr.status_code == 200:
                    rows = (fr.json().get("result") or {}).get("list") or []
                    out["funding"] = [[int(x["fundingRateTimestamp"]), _f(x.get("fundingRate"))] for x in rows]
        keep_from = (time.time() - 30 * 86400) * 1000
        for k in ("oi", "funding", "ls", "taker"):
            rows = list({r[0]: r for r in out[k] if all(v is not None for v in r)}.values())
            if hit and not full:
                merged = {r[0]: r for r in hit[1].get(k, [])}
                merged.update({r[0]: r for r in rows})
                rows = list(merged.values())
            out[k] = sorted([r for r in rows if r[0] >= keep_from])
        self.derivs_cache[key] = (time.time(), out)
        return out

    async def tickers(self, sym: str = "XAUUSDT") -> dict:
        """Istantanea dei perpetual: prezzo, mark, index, funding corrente e prossimo, open interest, volumi 24h."""
        key = ("tick", sym)
        hit = self.derivs_cache.get(key)
        if hit and time.time() - hit[0] < 15:
            return hit[1]
        out: list[dict] = []
        async with httpx.AsyncClient(timeout=10, headers=UA) as http:
            bb = self.cfg.get("binance_rest", "https://fapi.binance.com")
            yb = self.cfg.get("bybit_rest", "https://api.bybit.com")
            res = await asyncio.gather(
                http.get(f"{bb}/fapi/v1/premiumIndex", params={"symbol": sym}),
                http.get(f"{bb}/fapi/v1/ticker/24hr", params={"symbol": sym}),
                http.get(f"{bb}/fapi/v1/openInterest", params={"symbol": sym}),
                http.get(f"{yb}/v5/market/tickers", params={"category": "linear", "symbol": sym}),
                return_exceptions=True)
            ok = lambda r: not isinstance(r, Exception) and r.status_code == 200
            if ok(res[0]):
                pi = res[0].json()
                t24 = res[1].json() if ok(res[1]) else {}
                oi = res[2].json() if ok(res[2]) else {}
                last = _f(t24.get("lastPrice")) or _f(pi.get("markPrice"))
                o = _f(oi.get("openInterest"))
                out.append({
                    "venue": "binance", "sym": sym, "last": last, "mark": _f(pi.get("markPrice")), "index": _f(pi.get("indexPrice")),
                    "funding": _f(pi.get("lastFundingRate")), "next_funding": int(pi.get("nextFundingTime") or 0) or None,
                    "oi": o, "oi_value": o * last if o is not None and last else None,
                    "vol24": _f(t24.get("volume")), "turnover24": _f(t24.get("quoteVolume")), "chg24": _f(t24.get("priceChangePercent")),
                    "high24": _f(t24.get("highPrice")), "low24": _f(t24.get("lowPrice")),
                })
            if ok(res[3]):
                lst = (res[3].json().get("result") or {}).get("list") or []
                if lst:
                    x = lst[0]
                    pc = _f(x.get("price24hPcnt"))
                    out.append({
                        "venue": "bybit", "sym": sym, "last": _f(x.get("lastPrice")), "mark": _f(x.get("markPrice")), "index": _f(x.get("indexPrice")),
                        "funding": _f(x.get("fundingRate")), "next_funding": int(x.get("nextFundingTime") or 0) or None,
                        "oi": _f(x.get("openInterest")), "oi_value": _f(x.get("openInterestValue")),
                        "vol24": _f(x.get("volume24h")), "turnover24": _f(x.get("turnover24h")), "chg24": pc * 100 if pc is not None else None,
                        "high24": _f(x.get("highPrice24h")), "low24": _f(x.get("lowPrice24h")),
                    })
        data = {"venues": out, "t": int(time.time() * 1000)}
        self.derivs_cache[key] = (time.time(), data)
        return data

    def liq_summary(self, hours: float = 24) -> dict:
        """Tutte le liquidazioni registrate nelle ultime ore, per venue."""
        end = int(time.time() * 1000)
        start = end - int(hours * 3600_000)
        out = {}
        for f in sorted(self.liq_dir.glob("*.jsonl")):
            key = f.stem.replace("_", ":", 1)
            rows = self.liquidations(key, start, end)
            if rows:
                out[key] = rows
        for key, dq in self.liq.items():
            if key not in out:
                rows = [r for r in dq if r[0] >= start]
                if rows:
                    out[key] = rows
        return {"start": start, "end": end, "keys": out}

    # ---------------------------------------------------------- liquidazioni
    def on_event(self, kind: str, key: str, payload) -> None:
        if kind != "l":
            return
        t, p, q, side, mapped = payload
        dq = self.liq.setdefault(key, deque(maxlen=20000))
        dq.append([t, p, q, side])
        try:
            with open(self.liq_dir / f"{key.replace(':', '_')}.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps([t, p, q, side]) + "\n")
        except OSError:
            pass

    def liquidations(self, key: str, start: int, end: int) -> list[list]:
        path = self.liq_dir / f"{key.replace(':', '_')}.jsonl"
        out: list[list] = []
        if path.exists():
            try:
                with open(path, encoding="utf-8") as f:
                    for line in f:
                        try:
                            r = json.loads(line)
                        except ValueError:
                            continue
                        if start <= r[0] <= end:
                            out.append(r)
            except OSError:
                pass
        return out

    # ------------------------------------------------------------- ciclo
    async def run(self) -> None:
        async with httpx.AsyncClient(timeout=20, headers=UA) as http:
            last_cal = last_cot = 0.0
            while True:
                now = time.time()
                # intorno alle uscite importanti il calendario si aggiorna ogni 2 minuti e il dato effettivo arriva dalle fonti ufficiali
                hot = self._release_window()
                if now - last_cal > (120 if hot else 1800):
                    last_cal = now
                    await self.refresh_calendar(http)
                if hot:
                    try:
                        await self.fill_actuals(http)
                    except Exception as exc:
                        print(f"[calendario] dati effettivi: {type(exc).__name__}: {exc}")
                if now - last_cot > 6 * 3600:
                    last_cot = now
                    await self.refresh_cot(http)
                await asyncio.sleep(60)
