"""Costruzione di barre OHLCV da tick e da barre piu' piccole."""
from __future__ import annotations

import numpy as np


def bars_from_records(arr: np.ndarray, tf_sec: int, prefer: str = "auto") -> list[dict]:
    """arr: record del TickStore. prefer: 'trade' usa i trade, 'bid' usa le quote, 'auto' sceglie."""
    if len(arr) == 0:
        return []
    trades = arr[~np.isnan(arr["p"])]
    quotes = arr[~np.isnan(arr["bid"])]
    use_trades = prefer == "trade" or (prefer == "auto" and len(trades) > 0 and len(quotes) == 0)
    if prefer == "auto" and len(trades) and len(quotes):
        use_trades = False  # con le quote il grafico segue il bid, come le piattaforme forex
    step = tf_sec * 1000
    if use_trades:
        t, price, q, side = trades["t"], trades["p"], trades["q"], trades["side"]
    else:
        t, price = quotes["t"], quotes["bid"]
        q = np.ones(len(t))
        side = np.zeros(len(t), dtype=np.int8)
    if len(t) == 0:
        return []
    bucket = (t // step) * step
    starts = np.flatnonzero(np.r_[True, bucket[1:] != bucket[:-1]])
    o = price[starts]
    h = np.maximum.reduceat(price, starts)
    lo = np.minimum.reduceat(price, starts)
    ends = np.r_[starts[1:] - 1, len(price) - 1]
    c = price[ends]
    v = np.add.reduceat(q, starts)
    bv = np.add.reduceat(np.where(side > 0, q, 0.0), starts) if use_trades else None
    out = []
    for i, s in enumerate(starts):
        bar = {"t": int(bucket[s]), "o": float(o[i]), "h": float(h[i]), "l": float(lo[i]), "c": float(c[i]), "v": float(v[i])}
        if bv is not None:
            bar["bv"] = float(bv[i])
        out.append(bar)
    # Volume dei trade anche sulle barre costruite dalle quote, se presenti nello stesso archivio
    if not use_trades and len(trades):
        tb = (trades["t"] // step) * step
        idx = {b["t"]: b for b in out}
        for tt, qq, ss in zip(tb, trades["q"], trades["side"]):
            b = idx.get(int(tt))
            if b is not None:
                b["fv"] = b.get("fv", 0.0) + float(qq)
                if ss > 0:
                    b["fbv"] = b.get("fbv", 0.0) + float(qq)
    return out


def resample(bars: list[dict], tf_sec: int) -> list[dict]:
    """Aggrega barre ordinate in un timeframe multiplo."""
    step = tf_sec * 1000
    out: list[dict] = []
    for b in bars:
        t = (b["t"] // step) * step
        if out and out[-1]["t"] == t:
            r = out[-1]
            r["h"] = max(r["h"], b["h"])
            r["l"] = min(r["l"], b["l"])
            r["c"] = b["c"]
            for k in ("v", "bv", "fv", "fbv"):
                if k in b:
                    r[k] = r.get(k, 0.0) + b[k]
        else:
            nb = dict(b)
            nb["t"] = t
            out.append(nb)
    return out


def merge_flow(bars: list[dict], flow: list[dict]) -> list[dict]:
    """Aggiunge a barre senza volume reale (spot) il volume del perpetual allineato per tempo."""
    idx = {b["t"]: b for b in flow}
    for b in bars:
        f = idx.get(b["t"])
        if f is not None:
            b["fv"] = f.get("v", 0.0)
            if "bv" in f:
                b["fbv"] = f["bv"]
    return bars
