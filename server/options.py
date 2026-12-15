"""Opzioni sull'oro: catena completa delle opzioni sull'ETF GLD dalle quotazioni pubbliche CBOE (ritardo ~15 minuti).

Da qui Kairos ricava:
  - superficie di volatilita' implicita (moneyness x scadenza), smile e term structure;
  - skew: risk reversal e butterfly a 25 delta, ATM IV, expected move per scadenza;
  - gamma exposure dei market maker (GEX) per strike e per scadenza, livello di gamma zero (flip),
    call wall e put wall, max pain, rapporto put/call.
I prezzi GLD vengono convertiti in prezzi XAUUSD con il rapporto oro/GLD misurato allo stesso istante.
"""
from __future__ import annotations

import math
import re
import time
from datetime import datetime, timezone

import httpx
import numpy as np

CBOE_URL = "https://cdn.cboe.com/api/global/delayed_quotes/options/{sym}.json"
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


class Options:
    def __init__(self, core):
        self.core = core
        self.cache: dict[str, tuple[float, dict]] = {}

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

    async def get(self, sym: str = "GLD", max_dte: int = 400) -> dict:
        sym = re.sub(r"[^A-Z_.]", "", sym.upper()) or "GLD"
        hit = self.cache.get(sym)
        if hit and time.time() - hit[0] < 120:
            return hit[1]
        async with httpx.AsyncClient(timeout=25, headers=UA) as http:
            r = await http.get(CBOE_URL.format(sym=sym))
            r.raise_for_status()
            raw = r.json()
        out = await self._analyze(sym, raw, max_dte)
        self.cache[sym] = (time.time(), out)
        return out

    async def _analyze(self, sym: str, raw: dict, max_dte: int) -> dict:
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
                "iv": iv, "delta": _f(o.get("delta")), "gamma": _f(o.get("gamma")), "vega": _f(o.get("vega")),
                "oi": _f(o.get("open_interest")), "vol": _f(o.get("volume")), "bid": _f(o.get("bid")), "ask": _f(o.get("ask")),
            })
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
            em = spot * atm * math.sqrt(dte / 365)
            expiries.append({
                "exp": e, "dte": round(dte, 2), "atm_iv": atm, "rr25": (c25 - p25) if c25 and p25 else None,
                "bf25": ((c25 + p25) / 2 - atm) if c25 and p25 else None, "em": em, "em_x": to_x(em),
                "max_pain": max_pain, "max_pain_x": to_x(max_pain) if max_pain else None,
                "pc_oi": poi / coi if coi else None, "oi": coi + poi, "vol": sum(r["vol"] for r in rs),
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
            },
            "totals": {"call_oi": sum(r["oi"] for r in rows if r["type"] == "C"), "put_oi": sum(r["oi"] for r in rows if r["type"] == "P"),
                       "call_vol": sum(r["vol"] for r in rows if r["type"] == "C"), "put_vol": sum(r["vol"] for r in rows if r["type"] == "P"),
                       "n": len(rows)},
        }
