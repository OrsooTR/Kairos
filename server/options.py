"""Opzioni sull'oro: catena completa delle opzioni sull'ETF GLD dalle quotazioni pubbliche CBOE (ritardo ~15 minuti).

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
        if sym == "GLD":
            self._snapshot(out)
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
                "iv": iv, "delta": _f(o.get("delta")), "gamma": _f(o.get("gamma")), "vega": _f(o.get("vega")), "theta": _f(o.get("theta")),
                "oi": _f(o.get("open_interest")), "vol": _f(o.get("volume")), "bid": _f(o.get("bid")), "ask": _f(o.get("ask")),
                "last": _f(o.get("last_trade_price")), "chg": _f(o.get("change")),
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
