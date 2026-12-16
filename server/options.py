"""Opzioni sull'oro: catena completa delle opzioni sull'ETF GLD.

Fonti, in ordine di preferenza (tutte gratuite):
  1. Alpaca (conto paper gratuito, chiavi in config.json): quotazioni indicative, IV e greche per contratto,
     open interest ufficiale del giorno prima;
  2. CBOE, quotazioni ritardate pubbliche (dal 2026 dietro protezione anti-bot: di solito non risponde);
  3. OCC, la camera di compensazione: open interest ufficiale per strike e scadenza, senza prezzi.
     In questo caso la volatilita' e' quella del GVZ, uguale per tutti gli strike (niente smile).

Da qui Kairos ricava:
  - superficie di volatilita' implicita (moneyness x scadenza), smile e term structure;
  - skew: risk reversal e butterfly a 25 delta, ATM IV, expected move per scadenza;
  - gamma exposure dei market maker (GEX) per strike e per scadenza, livello di gamma zero (flip),
    call wall e put wall, max pain, rapporto put/call.
I prezzi GLD vengono convertiti in prezzi XAUUSD con il rapporto oro/GLD misurato allo stesso istante.
"""
from __future__ import annotations

import json
import math
import re
import time
from datetime import datetime, timezone

import httpx
import numpy as np

CBOE_URL = "https://cdn.cboe.com/api/global/delayed_quotes/options/{sym}.json"
OCC_URL = "https://marketdata.theocc.com/series-search"
ALPACA_DATA = "https://data.alpaca.markets"
ALPACA_TRADE = {"paper": "https://paper-api.alpaca.markets", "live": "https://api.alpaca.markets"}
OZ_PER_SHARE = 0.0916  # once d'oro per azione GLD (circa; cala lentamente con le commissioni del fondo)


class OptionsSourceError(Exception):
    pass
OPT_RE = re.compile(r"^([A-Z.]+?)(\d{6})([CP])(\d{8})$")
UA = {"User-Agent": "Mozilla/5.0 Kairos", "Accept": "application/json"}
R = 0.04  # tasso privo di rischio approssimato, serve solo per il gamma ipotetico del flip


def _f(v, d=0.0) -> float:
    try:
        x = float(v)
        return x if math.isfinite(x) else d
    except (TypeError, ValueError):
        return d


def bs_gamma(s: np.ndarray, k: np.ndarray, t: np.ndarray, iv: np.ndarray) -> np.ndarray:
    t = np.maximum(t, 1 / 365)
    v = np.maximum(iv, 1e-4)
    d1 = (np.log(s / k) + (R + 0.5 * v * v) * t) / (v * np.sqrt(t))
    return np.exp(-0.5 * d1 * d1) / (np.sqrt(2 * np.pi) * s * v * np.sqrt(t))


def _ncdf(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def bs_price(s: float, k: float, t: float, iv: float, call: bool) -> float:
    t = max(t, 1 / 365); iv = max(iv, 1e-4)
    d1 = (math.log(s / k) + (R + 0.5 * iv * iv) * t) / (iv * math.sqrt(t)); d2 = d1 - iv * math.sqrt(t)
    if call:
        return s * _ncdf(d1) - k * math.exp(-R * t) * _ncdf(d2)
    return k * math.exp(-R * t) * _ncdf(-d2) - s * _ncdf(-d1)


def implied_vol(price: float, s: float, k: float, t: float, call: bool) -> float | None:
    """Volatilita' implicita per bisezione (Black-Scholes europeo: per GLD l'errore e' trascurabile)."""
    intrinsic = max(0.0, s - k) if call else max(0.0, k - s)
    if not (price > intrinsic + 1e-4) or s <= 0 or k <= 0:
        return None
    lo, hi = 0.01, 3.0
    for _ in range(60):
        mid = (lo + hi) / 2
        if bs_price(s, k, t, mid, call) > price:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def bs_point_greeks(s: float, k: float, t: float, iv: float, call: bool) -> tuple[float, float, float, float]:
    """delta, gamma, vega (per 1 punto), theta (per giorno)."""
    t = max(t, 1 / 365); iv = max(iv, 1e-4)
    st = iv * math.sqrt(t)
    d1 = (math.log(s / k) + (R + 0.5 * iv * iv) * t) / st; d2 = d1 - st
    pdf = math.exp(-0.5 * d1 * d1) / math.sqrt(2 * math.pi)
    delta = _ncdf(d1) if call else _ncdf(d1) - 1
    gamma = pdf / (s * st)
    vega = s * pdf * math.sqrt(t) / 100
    theta = (-s * pdf * iv / (2 * math.sqrt(t)) - (R * k * math.exp(-R * t) * (_ncdf(d2) if call else -_ncdf(-d2)))) / 365
    return delta, gamma, vega, theta


def bs_greeks(s: np.ndarray, k: np.ndarray, t: np.ndarray, iv: np.ndarray):
    """d1, d2, densita' e vanna/charm di Black-Scholes (senza dividendi). Vanna per 1 punto di vol, charm per giorno."""
    t = np.maximum(t, 1 / 365)
    v = np.maximum(iv, 1e-4)
    st = v * np.sqrt(t)
    d1 = (np.log(s / k) + (R + 0.5 * v * v) * t) / st
    d2 = d1 - st
    pdf = np.exp(-0.5 * d1 * d1) / np.sqrt(2 * np.pi)
    vanna = -pdf * d2 / v * 0.01
    charm = -pdf * (2 * R * t - d2 * st) / (2 * t * st) / 365
    return d1, d2, pdf, vanna, charm


class Options:
    def __init__(self, core):
        self.core = core
        self.cache: dict[str, tuple[float, dict]] = {}
        self.hist_path = None
        try:
            from .config import DATA_DIR
            self.hist_path = DATA_DIR / "options_hist.jsonl"
        except Exception:
            pass

    # ------------------------------------------------------------- storico locale
    def _snapshot(self, out: dict) -> None:
        """Salva i livelli principali: col tempo Kairos costruisce lo storico che CBOE non da' gratis."""
        if not self.hist_path or not out.get("ok"):
            return
        e30 = min(out["expiries"], key=lambda e: abs(e["dte"] - 30)) if out["expiries"] else {}
        g = out["gex"]
        row = {
            "t": out["t"], "spot": out["spot"], "xau": out.get("xau"), "atm30": e30.get("atm_iv"), "rr25": e30.get("rr25"), "bf25": e30.get("bf25"),
            "em30_x": e30.get("em_x"), "gex": g["total"], "dex": g.get("dex_total"), "vex": g.get("vex_total"),
            "flip_x": g.get("flip_x"), "call_wall_x": g.get("call_wall_x"), "put_wall_x": g.get("put_wall_x"),
            "max_pain_x": e30.get("max_pain_x"), "pc_oi": out["totals"]["put_oi"] / max(1, out["totals"]["call_oi"]),
        }
        try:
            last = None
            if self.hist_path.exists():
                with open(self.hist_path, "rb") as f:
                    f.seek(0, 2)
                    size = f.tell()
                    f.seek(max(0, size - 4000))
                    tail = f.read().decode("utf-8", "ignore").strip().splitlines()
                    if tail:
                        last = json.loads(tail[-1])
            if last and abs(row["t"] - last["t"]) < 10 * 60_000:
                return
            self.hist_path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.hist_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(row) + "\n")
        except (OSError, ValueError):
            pass

    def history(self, days: float = 30) -> list[dict]:
        if not self.hist_path or not self.hist_path.exists():
            return []
        start = (time.time() - days * 86400) * 1000
        out = []
        with open(self.hist_path, encoding="utf-8") as f:
            for line in f:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if r.get("t", 0) >= start:
                    out.append(r)
        return out

    async def _xau_at(self, t_ms: int) -> float | None:
        """Prezzo XAUUSD all'istante dei dati CBOE (barre 1m), per un rapporto oro/GLD corretto."""
        for key in ("spot:XAUUSD", "demo:XAUUSD"):
            try:
                bars = await self.core.bars(key, 60, 240, None)
            except Exception:
                continue
            if not bars:
                continue
            best = min(bars, key=lambda b: abs(b["t"] - t_ms))
            if abs(best["t"] - t_ms) < 3 * 3600_000:
                return best["c"]
            return bars[-1]["c"]
        return None

    # ------------------------------------------------------------- fonti
    def _alpaca_keys(self) -> tuple[str, str, str] | None:
        a = (self.core.cfg.get("sources", {}) or {}).get("alpaca", {}) or {}
        key, sec = (a.get("key") or "").strip(), (a.get("secret") or "").strip()
        return (key, sec, a.get("env") or "paper") if key and sec else None

    @staticmethod
    async def alpaca_check(key: str, secret: str) -> str:
        """Verifica le chiavi Alpaca: prova il conto paper, poi quello reale. Ritorna 'paper' o 'live'."""
        h = {"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret}
        async with httpx.AsyncClient(timeout=15, headers=h) as http:
            for env, base in ALPACA_TRADE.items():
                try:
                    r = await http.get(f"{base}/v2/account")
                except httpx.HTTPError:
                    continue
                if r.status_code == 200:
                    return env
            raise OptionsSourceError("chiavi Alpaca non valide (controlla Key ID e Secret)")

    async def _from_alpaca(self, sym: str, max_dte: int) -> tuple[list[dict], float, int]:
        key, sec, env = self._alpaca_keys()  # type: ignore[misc]
        h = {"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": sec, "Accept": "application/json"}
        today = datetime.now(timezone.utc)
        last_exp = (today.timestamp() + max_dte * 86400)
        exp_lte = datetime.fromtimestamp(last_exp, timezone.utc).strftime("%Y-%m-%d")
        async with httpx.AsyncClient(timeout=25, headers=h) as http:
            r = await http.get(f"{ALPACA_DATA}/v2/stocks/{sym}/snapshot", params={"feed": "iex"})
            if r.status_code in (401, 403):
                raise OptionsSourceError("Alpaca: chiavi rifiutate")
            r.raise_for_status()
            snap = r.json()
            spot = _f((snap.get("latestTrade") or {}).get("p")) or _f((snap.get("dailyBar") or {}).get("c")) or _f((snap.get("prevDailyBar") or {}).get("c"))
            if spot <= 0:
                raise OptionsSourceError("Alpaca: prezzo GLD non disponibile")
            lo_k, hi_k = round(spot * 0.7, 2), round(spot * 1.3, 2)
            # catena: quotazioni indicative, IV e greche (pagine da 1000 contratti)
            snaps: dict = {}
            token = None
            for _ in range(30):
                q = {"feed": "indicative", "limit": 1000, "expiration_date_lte": exp_lte, "strike_price_gte": lo_k, "strike_price_lte": hi_k}
                if token:
                    q["page_token"] = token
                r = await http.get(f"{ALPACA_DATA}/v1beta1/options/snapshots/{sym}", params=q)
                r.raise_for_status()
                js = r.json()
                snaps.update(js.get("snapshots") or {})
                token = js.get("next_page_token")
                if not token:
                    break
            # open interest ufficiale (del giorno prima) dall'elenco dei contratti
            oi: dict[str, float] = {}
            token = None
            base = ALPACA_TRADE.get(env, ALPACA_TRADE["paper"])
            for _ in range(10):
                q = {"underlying_symbols": sym, "expiration_date_lte": exp_lte, "strike_price_gte": lo_k, "strike_price_lte": hi_k, "limit": 10000}
                if token:
                    q["page_token"] = token
                try:
                    r = await http.get(f"{base}/v2/options/contracts", params=q)
                except httpx.HTTPError:
                    break
                if r.status_code != 200:
                    break
                js = r.json()
                for c in js.get("option_contracts") or []:
                    oi[c.get("symbol", "")] = _f(c.get("open_interest"))
                token = js.get("next_page_token")
                if not token:
                    break
        if not oi:
            try:
                occ = await self._occ_oi(sym)
                oi = {k: v for k, v in occ.items()}
            except Exception:
                pass
        now = time.time()
        rows = []
        for osym, x in snaps.items():
            m = OPT_RE.match(osym)
            if not m:
                continue
            exp = datetime.strptime(m.group(2), "%y%m%d").replace(hour=21, tzinfo=timezone.utc)
            dte = (exp.timestamp() - now) / 86400
            if dte < -0.5 or dte > max_dte:
                continue
            call, k = m.group(3) == "C", int(m.group(4)) / 1000
            qd = x.get("latestQuote") or x.get("latest_quote") or {}
            td = x.get("latestTrade") or x.get("latest_trade") or {}
            db = x.get("dailyBar") or x.get("daily_bar") or {}
            pb = x.get("prevDailyBar") or x.get("prev_daily_bar") or {}
            gk = x.get("greeks") or {}
            bid, ask, last = _f(qd.get("bp")), _f(qd.get("ap")), _f(td.get("p"))
            t_y = max(dte, 0.02) / 365
            iv = _f(x.get("impliedVolatility") or x.get("implied_volatility"))
            if not iv:
                mid = (bid + ask) / 2 if bid > 0 and ask > 0 else last
                iv = implied_vol(mid, spot, k, t_y, call) or 0.0
            if gk.get("delta") is not None and gk.get("gamma") is not None:
                delta, gamma, vega, theta = _f(gk.get("delta")), _f(gk.get("gamma")), _f(gk.get("vega")), _f(gk.get("theta"))
            elif iv:
                delta, gamma, vega, theta = bs_point_greeks(spot, k, t_y, iv, call)
            else:
                delta = gamma = vega = theta = 0.0
            occ_key = f"{sym}{m.group(2)}{m.group(3)}{m.group(4)}"
            rows.append({"exp": m.group(2), "dte": max(dte, 0.02), "type": m.group(3), "k": k, "iv": iv, "delta": delta, "gamma": gamma, "vega": vega, "theta": theta,
                         "oi": oi.get(osym, oi.get(occ_key, 0.0)), "vol": _f(db.get("v")), "bid": bid, "ask": ask, "last": last,
                         "chg": (_f(db.get("c")) - _f(pb.get("c"))) if db.get("c") and pb.get("c") else 0.0})
        # contratti senza prezzo utile: IV mediana della stessa scadenza, greche ricalcolate
        for e in {r["exp"] for r in rows}:
            ivs = sorted(r["iv"] for r in rows if r["exp"] == e and r["iv"] > 0)
            if not ivs:
                continue
            med = ivs[len(ivs) // 2]
            for r in rows:
                if r["exp"] == e and not r["iv"] > 0:
                    r["iv"] = med
                    r["delta"], r["gamma"], r["vega"], r["theta"] = bs_point_greeks(spot, r["k"], r["dte"] / 365, med, r["type"] == "C")
        rows = [r for r in rows if r["iv"] > 0]
        return rows, spot, int(now * 1000)

    async def _occ_oi(self, sym: str) -> dict[str, float]:
        """Open interest ufficiale OCC per contratto (chiave nello stesso formato OSI dei simboli opzione)."""
        async with httpx.AsyncClient(timeout=30, headers=UA) as http:
            r = await http.get(OCC_URL, params={"symbolType": "U", "symbol": sym})
            r.raise_for_status()
            text = r.content.decode("latin-1", "ignore")
        out: dict[str, float] = {}
        for line in text.splitlines():
            parts = [x.strip() for x in line.split("\t")]
            parts = [x for x in parts if x != ""]
            # GLD  2026 12 18 300 000  C P  1234  567  25000000
            if len(parts) < 9 or parts[0] != sym or not parts[1].isdigit():
                continue
            try:
                y, mo, d, ki, kd = int(parts[1]), int(parts[2]), int(parts[3]), int(parts[4]), parts[5]
                coi, poi = float(parts[7]), float(parts[8])
            except ValueError:
                continue
            k_milli = ki * 1000 + int((kd + "000")[:3])
            ymd = f"{y % 100:02d}{mo:02d}{d:02d}"
            if coi:
                out[f"{sym}{ymd}C{k_milli:08d}"] = coi
            if poi:
                out[f"{sym}{ymd}P{k_milli:08d}"] = poi
        if not out:
            raise OptionsSourceError("OCC: nessun dato per " + sym)
        return out

    async def _from_occ(self, sym: str, max_dte: int) -> tuple[list[dict], float, int]:
        """Solo open interest (ufficiale, fine giornata). Prezzo GLD stimato dall'oro, volatilita' dal GVZ."""
        oi = await self._occ_oi(sym)
        now = time.time()
        xau = await self._xau_at(int(now * 1000))
        if not xau:
            raise OptionsSourceError("OCC: prezzo dell'oro non disponibile per la conversione")
        ratio = None
        for r in reversed(self.history(30)):
            if r.get("spot") and r.get("xau"):
                ratio = r["xau"] / r["spot"]
                break
        spot = xau / ratio if ratio else xau * OZ_PER_SHARE
        iv = 0.18
        try:
            gv = await self.core.bars("ctx:GVZ", 86400, 10, None)
            if gv:
                iv = gv[-1]["c"] / 100
        except Exception:
            pass
        rows = []
        for osym, v in oi.items():
            m = OPT_RE.match(osym)
            if not m:
                continue
            exp = datetime.strptime(m.group(2), "%y%m%d").replace(hour=21, tzinfo=timezone.utc)
            dte = (exp.timestamp() - now) / 86400
            k = int(m.group(4)) / 1000
            if dte < -0.5 or dte > max_dte or not (0.6 * spot <= k <= 1.4 * spot):
                continue
            call = m.group(3) == "C"
            delta, gamma, vega, theta = bs_point_greeks(spot, k, max(dte, 0.02) / 365, iv, call)
            rows.append({"exp": m.group(2), "dte": max(dte, 0.02), "type": m.group(3), "k": k, "iv": iv, "delta": delta, "gamma": gamma, "vega": vega, "theta": theta,
                         "oi": v, "vol": 0.0, "bid": 0.0, "ask": 0.0, "last": 0.0, "chg": 0.0})
        return rows, spot, int(now * 1000)

    async def _from_cboe(self, sym: str, max_dte: int) -> tuple[list[dict], float, int]:
        async with httpx.AsyncClient(timeout=25, headers=UA, follow_redirects=True) as http:
            r = await http.get(CBOE_URL.format(sym=sym))
            if r.status_code == 403:
                raise OptionsSourceError("CBOE blocca l'accesso automatico (403)")
            r.raise_for_status()
            raw = r.json()
        d = raw.get("data", raw)
        spot = _f(d.get("current_price")) or _f(d.get("close"))
        ts = raw.get("timestamp") or d.get("last_trade_time") or ""
        try:
            t_data = int(datetime.fromisoformat(str(ts).replace(" ", "T")).replace(tzinfo=timezone.utc).timestamp() * 1000)
        except ValueError:
            t_data = int(time.time() * 1000)
        now = time.time()
        rows = []
        for o in d.get("options", []):
            m = OPT_RE.match(str(o.get("option", "")))
            if not m:
                continue
            exp = datetime.strptime(m.group(2), "%y%m%d").replace(hour=21, tzinfo=timezone.utc)
            dte = (exp.timestamp() - now) / 86400
            if dte < -0.5 or dte > max_dte:
                continue
            iv = _f(o.get("iv"))
            if iv > 3:
                iv /= 100
            rows.append({
                "exp": m.group(2), "dte": max(dte, 0.02), "type": m.group(3), "k": int(m.group(4)) / 1000,
                "iv": iv, "delta": _f(o.get("delta")), "gamma": _f(o.get("gamma")), "vega": _f(o.get("vega")), "theta": _f(o.get("theta")),
                "oi": _f(o.get("open_interest")), "vol": _f(o.get("volume")), "bid": _f(o.get("bid")), "ask": _f(o.get("ask")),
                "last": _f(o.get("last_trade_price")), "chg": _f(o.get("change")),
            })
        return rows, spot, t_data

    async def get(self, sym: str = "GLD", max_dte: int = 400) -> dict:
        sym = re.sub(r"[^A-Z_.]", "", sym.upper()) or "GLD"
        hit = self.cache.get(sym)
        if hit and time.time() - hit[0] < (120 if hit[1].get("source") != "occ" else 900):
            return hit[1]
        tries = (["alpaca"] if self._alpaca_keys() else []) + ["cboe", "occ"]
        errors = []
        out = None
        for src in tries:
            try:
                rows, spot, t_data = await getattr(self, "_from_" + src)(sym, max_dte)
                out = await self._analyze(sym, rows, spot, t_data, max_dte)
                if out.get("ok"):
                    out["source"] = src
                    out["notes"] = errors[:]
                    break
                errors.append(f"{src}: {out.get('error')}")
            except Exception as exc:  # una fonte che non va non deve fermare le altre
                msg = str(exc) if isinstance(exc, OptionsSourceError) else f"{type(exc).__name__}"
                if isinstance(exc, httpx.HTTPStatusError):
                    msg = f"errore {exc.response.status_code}"
                errors.append(f"{src}: {msg}")
                out = None
        if out is None or not out.get("ok"):
            out = {"sym": sym, "ok": False, "error": " · ".join(errors) or "nessuna fonte disponibile", "source": None, "has_alpaca": bool(self._alpaca_keys())}
        self.cache[sym] = (time.time(), out)
        if sym == "GLD" and out.get("ok"):
            self._snapshot(out)
        return out

    async def _analyze(self, sym: str, rows: list[dict], spot: float, t_data: int, max_dte: int) -> dict:
        now = time.time()
        if not rows or spot <= 0:
            return {"sym": sym, "ok": False, "error": "catena opzioni vuota"}
        xau = await self._xau_at(t_data)
        ratio = xau / spot if xau else None  # XAUUSD per 1 dollaro di GLD
        to_x = (lambda p: round(p * ratio, 2)) if ratio else (lambda p: None)

        exps = sorted({r["exp"] for r in rows})
        by_exp = {e: [r for r in rows if r["exp"] == e] for e in exps}

        # ---------------------------------------------------- smile e metriche per scadenza
        grid_m = [round(0.80 + 0.02 * i, 2) for i in range(21)]
        surface_rows, expiries, smiles = [], [], []
        for e in exps:
            rs = by_exp[e]
            dte = rs[0]["dte"]
            otm = sorted([(r["k"] / spot, r["iv"]) for r in rs if r["iv"] > 0.01 and (r["bid"] > 0 or r["oi"] > 0)
                          and ((r["type"] == "P" and r["k"] <= spot) or (r["type"] == "C" and r["k"] >= spot))])
            if len(otm) < 4:
                continue
            xs, ys = np.array([p[0] for p in otm]), np.array([p[1] for p in otm])
            row = [float(np.interp(m, xs, ys)) if xs[0] - 0.03 <= m <= xs[-1] + 0.03 else None for m in grid_m]
            atm = float(np.interp(1.0, xs, ys))

            def at_delta(kind: str, target: float):
                pts = sorted((r["delta"], r["iv"]) for r in rs if r["type"] == kind and r["iv"] > 0.01 and r["delta"] != 0)
                if len(pts) < 2:
                    return None
                dx, dy = np.array([p[0] for p in pts]), np.array([p[1] for p in pts])
                if not (dx[0] <= target <= dx[-1]):
                    return None
                return float(np.interp(target, dx, dy))

            c25, p25 = at_delta("C", 0.25), at_delta("P", -0.25)
            # max pain: il prezzo a scadenza che fa pagare meno ai venditori di opzioni
            strikes = sorted({r["k"] for r in rs})
            calls = [(r["k"], r["oi"]) for r in rs if r["type"] == "C"]
            puts = [(r["k"], r["oi"]) for r in rs if r["type"] == "P"]
            pain = [(K, sum(oi * max(0.0, K - k) for k, oi in calls) + sum(oi * max(0.0, k - K) for k, oi in puts)) for K in strikes]
            max_pain = min(pain, key=lambda x: x[1])[0] if pain else None
            coi, poi = sum(oi for _, oi in calls), sum(oi for _, oi in puts)
            cvol, pvol = sum(r["vol"] for r in rs if r["type"] == "C"), sum(r["vol"] for r in rs if r["type"] == "P")
            c10, p10 = at_delta("C", 0.10), at_delta("P", -0.10)
            em = spot * atm * math.sqrt(dte / 365)
            expiries.append({
                "exp": e, "dte": round(dte, 2), "atm_iv": atm, "rr25": (c25 - p25) if c25 and p25 else None,
                "bf25": ((c25 + p25) / 2 - atm) if c25 and p25 else None, "em": em, "em_x": to_x(em),
                "max_pain": max_pain, "max_pain_x": to_x(max_pain) if max_pain else None,
                "pc_oi": poi / coi if coi else None, "oi": coi + poi, "vol": sum(r["vol"] for r in rs),
                "call_oi": coi, "put_oi": poi, "call_vol": cvol, "put_vol": pvol, "pc_vol": pvol / cvol if cvol else None,
                "iv_c25": c25, "iv_p25": p25, "iv_c10": c10, "iv_p10": p10,
                "rr10": (c10 - p10) if c10 and p10 else None,
            })
            surface_rows.append((dte, row))
            smiles.append({"exp": e, "dte": round(dte, 2), "pts": [[round(x, 4), round(y, 4)] for x, y in otm]})

        # ---------------------------------------------------- gamma exposure (GEX)
        gex_rows = [r for r in rows if r["oi"] > 0 and r["dte"] <= 90]
        strikes = sorted({r["k"] for r in gex_rows if 0.75 * spot <= r["k"] <= 1.25 * spot})
        kidx = {k: i for i, k in enumerate(strikes)}
        g_exps = sorted({r["exp"] for r in gex_rows})[:12]
        eidx = {e: i for i, e in enumerate(g_exps)}
        call_g = np.zeros(len(strikes)); put_g = np.zeros(len(strikes))
        g3d = np.zeros((len(g_exps), len(strikes)))
        for r in gex_rows:
            if r["k"] not in kidx:
                continue
            # dollari di delta che i market maker devono coprire per ogni 1% di movimento (convenzione: lunghi call, corti put)
            g = r["gamma"] * r["oi"] * 100 * spot * spot * 0.01 * (1 if r["type"] == "C" else -1)
            if r["type"] == "C":
                call_g[kidx[r["k"]]] += g
            else:
                put_g[kidx[r["k"]]] += g
            if r["exp"] in eidx:
                g3d[eidx[r["exp"]], kidx[r["k"]]] += g
        net = call_g + put_g
        # esposizioni di secondo ordine per strike (stessa convenzione: call +, put -)
        dex = np.zeros(len(strikes)); vex = np.zeros(len(strikes)); cex = np.zeros(len(strikes))
        oi_c = np.zeros(len(strikes)); oi_p = np.zeros(len(strikes)); vol_c = np.zeros(len(strikes)); vol_p = np.zeros(len(strikes))
        sel = [r for r in gex_rows if r["k"] in kidx]
        if sel:
            K = np.array([r["k"] for r in sel]); T = np.array([r["dte"] / 365 for r in sel]); V = np.array([max(r["iv"], 0.02) for r in sel])
            _, _, _, vanna, charm = bs_greeks(np.full_like(K, spot), K, T, V)
            for j, r in enumerate(sel):
                i, sg = kidx[r["k"]], (1 if r["type"] == "C" else -1)
                dex[i] += r["delta"] * r["oi"] * 100 * spot
                vex[i] += sg * vanna[j] * r["oi"] * 100 * spot
                cex[i] += sg * charm[j] * r["oi"] * 100 * spot
                if r["type"] == "C":
                    oi_c[i] += r["oi"]; vol_c[i] += r["vol"]
                else:
                    oi_p[i] += r["oi"]; vol_p[i] += r["vol"]
        flip = None
        if gex_rows:
            K = np.array([r["k"] for r in gex_rows]); T = np.array([r["dte"] / 365 for r in gex_rows])
            V = np.array([max(r["iv"], 0.02) for r in gex_rows]); OI = np.array([r["oi"] for r in gex_rows])
            sign = np.array([1 if r["type"] == "C" else -1 for r in gex_rows])
            levels = np.linspace(spot * 0.88, spot * 1.12, 97)
            prof = [float(np.sum(sign * bs_gamma(np.full_like(K, s), K, T, V) * OI * 100 * s * s * 0.01)) for s in levels]
            cross = [i for i in range(1, len(prof)) if prof[i - 1] * prof[i] < 0]
            if cross:
                i = min(cross, key=lambda i: abs(levels[i] - spot))
                a, b = prof[i - 1], prof[i]
                flip = float(levels[i - 1] + (levels[i] - levels[i - 1]) * (-a) / (b - a))
            gex_profile = [[float(s), p] for s, p in zip(levels, prof)]
        else:
            gex_profile = []
        call_wall = strikes[int(np.argmax(call_g))] if strikes and call_g.max() > 0 else None
        put_wall = strikes[int(np.argmin(put_g))] if strikes and put_g.min() < 0 else None
        top = sorted(range(len(strikes)), key=lambda i: -abs(net[i]))[:6]

        # strike con piu' open interest complessivo (call + put): spesso un magnete per il prezzo
        tot_oi = oi_c + oi_p
        hvl = strikes[int(np.argmax(tot_oi))] if strikes and tot_oi.max() > 0 else None

        # ---------------------------------------------------- catena compatta per scadenza (strike entro +-25%)
        chain = []
        for e in exps:
            rs = [r for r in by_exp[e] if 0.75 * spot <= r["k"] <= 1.25 * spot]
            if not rs:
                continue
            ks = sorted({r["k"] for r in rs})
            cm = {r["k"]: r for r in rs if r["type"] == "C"}
            pm = {r["k"]: r for r in rs if r["type"] == "P"}
            f = lambda r: [r["bid"], r["ask"], r["last"], round(r["iv"], 4), round(r["delta"], 4), r["gamma"], r["theta"], r["oi"], r["vol"], r["chg"]] if r else None
            chain.append({"exp": e, "dte": round(rs[0]["dte"], 2), "rows": [[k, to_x(k), f(cm.get(k)), f(pm.get(k))] for k in ks]})

        # ---------------------------------------------------- attivita' insolita: volume alto rispetto all'open interest
        unusual = []
        for r in rows:
            if r["vol"] < 50:
                continue
            vr = r["vol"] / max(r["oi"], 1)
            if vr < 0.5:
                continue
            mid = (r["bid"] + r["ask"]) / 2 if r["bid"] > 0 and r["ask"] > 0 else r["last"]
            unusual.append({"exp": r["exp"], "dte": round(r["dte"], 1), "type": r["type"], "k": r["k"], "x": to_x(r["k"]), "vol": r["vol"], "oi": r["oi"],
                            "ratio": round(vr, 2), "iv": r["iv"], "delta": r["delta"], "mid": mid, "prem": mid * r["vol"] * 100, "chg": r["chg"]})
        unusual.sort(key=lambda u: -u["prem"])
        unusual = unusual[:60]

        surface_rows.sort()
        return {
            "sym": sym, "ok": True, "t": t_data, "spot": spot, "ratio": ratio, "xau": xau,
            "surface": {"m": grid_m, "dte": [round(x, 2) for x, _ in surface_rows], "iv": [row for _, row in surface_rows]},
            "expiries": expiries, "smiles": smiles,
            "gex": {
                "strikes": strikes, "strikes_x": [to_x(k) for k in strikes], "call": call_g.tolist(), "put": put_g.tolist(), "net": net.tolist(),
                "total": float(net.sum()), "flip": flip, "flip_x": to_x(flip) if flip else None,
                "call_wall": call_wall, "call_wall_x": to_x(call_wall) if call_wall else None,
                "put_wall": put_wall, "put_wall_x": to_x(put_wall) if put_wall else None,
                "top": [{"k": strikes[i], "x": to_x(strikes[i]), "net": float(net[i])} for i in top],
                "exps": g_exps, "dte": [round(next(r["dte"] for r in gex_rows if r["exp"] == e), 2) for e in g_exps], "grid": g3d.tolist(),
                "profile": gex_profile,
                "dex": dex.tolist(), "vex": vex.tolist(), "cex": cex.tolist(),
                "dex_total": float(dex.sum()), "vex_total": float(vex.sum()), "cex_total": float(cex.sum()),
                "oi_call": oi_c.tolist(), "oi_put": oi_p.tolist(), "vol_call": vol_c.tolist(), "vol_put": vol_p.tolist(),
                "hvl": hvl, "hvl_x": to_x(hvl) if hvl else None,
            },
            "chain": chain, "unusual": unusual,
            "totals": {"call_oi": sum(r["oi"] for r in rows if r["type"] == "C"), "put_oi": sum(r["oi"] for r in rows if r["type"] == "P"),
                       "call_vol": sum(r["vol"] for r in rows if r["type"] == "C"), "put_vol": sum(r["vol"] for r in rows if r["type"] == "P"),
                       "n": len(rows)},
        }
