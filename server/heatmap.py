"""Heatmap della liquidita' in stile Bookmap.

Per ogni sorgente (Binance futures, Binance spot, Bybit linear) Kairos tiene il book COMPLETO ricostruito dagli
aggiornamenti differenziali (snapshot REST + diff a 100 ms), non solo i 20 livelli migliori. Ogni mezzo secondo
il book viene fotografato in una "colonna": quantita' per fascia di prezzo entro l'1% dal mid, trade aggressivi
per livello (acquisti e vendite), best bid/ask, profondita' vicina, liquidita' aggiunta e ritirata, iceberg,
liquidazioni e muri che compaiono o spariscono.

Le colonne si accumulano su tre livelli di dettaglio (0,5 s, 5 s, 30 s). I primi restano in memoria compressi
per qualche ora; 5 s e 30 s finiscono anche su disco, cosi' la storia sopravvive ai riavvii.
"""
from __future__ import annotations

import asyncio
import calendar
import json
import math
import struct
import time
import zlib
from pathlib import Path

import httpx
import numpy as np
import websockets

SAMPLE_MS = 500
TIERS = (1, 10, 60)            # multipli del campione: 0,5 s, 5 s, 30 s
RANGE = 0.01                   # fasce registrate entro +-1% dal mid
NEAR = 0.0025                  # profondita' "vicina" per l'imbalance: +-0,25%
CHUNK_COLS = (120, 60, 60)     # colonne per blocco compresso (1 minuto, 5 minuti, 30 minuti)
MEM_HOURS = (3, 36, 24 * 8)    # ore tenute in memoria per livello
IDLE_S = 15 * 60               # una sorgente aperta solo dal pannello si ferma dopo 15 minuti senza uso

HDR = struct.Struct("<ddddffffffiIHHH")   # t bid ask last dep_b dep_a add_b add_a pull_b pull_a base nlev ntr nev n
EVT = struct.Struct("<Bbif")              # tipo lato indice quantita'
EV_ICE, EV_LIQ, EV_PULL, EV_WALL = 1, 2, 3, 4

VENUES = {
    "bf": ("Binance Futures", "perpetual"),
    "bs": ("Binance Spot", "spot"),
    "by": ("Bybit", "perpetual"),
    "fx": ("Futures L2", "futures"),      # book del feed futures collegato (alimentato da Kairos Futures, nessuna connessione propria)
}


def nice_bucket(mid: float, tick: float) -> float:
    """Fascia di prezzo della registrazione: circa 2 decimillesimi del prezzo, arrotondata a 1-2-2,5-5."""
    raw = max(tick or 0.0, mid * 2e-5)
    e = 10 ** math.floor(math.log10(raw))
    for m in (1, 2, 2.5, 5, 10):
        if m * e >= raw * (1 - 1e-9):
            v = m * e
            break
    if tick and v < tick:
        v = tick
    return float(f"{v:.10g}")


# ------------------------------------------------------------------ colonne
class Col:
    __slots__ = ("t", "bid", "ask", "last", "dep_b", "dep_a", "add_b", "add_a", "pull_b", "pull_a", "base", "lv", "ti", "tb", "ts", "ev", "n")

    def __init__(self):
        self.t = 0.0; self.bid = self.ask = self.last = float("nan")
        self.dep_b = self.dep_a = self.add_b = self.add_a = self.pull_b = self.pull_a = 0.0
        self.base = 0; self.lv = np.zeros(0, np.float32)
        self.ti = np.zeros(0, np.int32); self.tb = np.zeros(0, np.float32); self.ts = np.zeros(0, np.float32)
        self.ev: list[tuple[int, int, int, float]] = []
        self.n = 1

    def encode(self) -> bytes:
        nt = len(self.ti)
        parts = [HDR.pack(self.t, self.bid, self.ask, self.last, self.dep_b, self.dep_a, self.add_b, self.add_a, self.pull_b, self.pull_a,
                          int(self.base), len(self.lv), nt, len(self.ev), min(self.n, 65535)),
                 self.lv.astype("<f4").tobytes(), self.ti.astype("<i4").tobytes(), self.tb.astype("<f4").tobytes(), self.ts.astype("<f4").tobytes()]
        parts += [EVT.pack(k, s, i, q) for k, s, i, q in self.ev]
        body = b"".join(parts)
        return struct.pack("<I", len(body)) + body

    @staticmethod
    def decode(buf: bytes, off: int = 0) -> tuple["Col", int]:
        (ln,) = struct.unpack_from("<I", buf, off)
        p = off + 4
        c = Col()
        (c.t, c.bid, c.ask, c.last, c.dep_b, c.dep_a, c.add_b, c.add_a, c.pull_b, c.pull_a, c.base, nl, nt, ne, c.n) = HDR.unpack_from(buf, p)
        p += HDR.size
        c.lv = np.frombuffer(buf, "<f4", nl, p).copy(); p += 4 * nl
        c.ti = np.frombuffer(buf, "<i4", nt, p).copy(); p += 4 * nt
        c.tb = np.frombuffer(buf, "<f4", nt, p).copy(); p += 4 * nt
        c.ts = np.frombuffer(buf, "<f4", nt, p).copy(); p += 4 * nt
        c.ev = [EVT.unpack_from(buf, p + k * EVT.size) for k in range(ne)]
        return c, off + 4 + ln

    def crop(self, lo: int, hi: int) -> "Col":
        """Solo le fasce tra gli indici lo e hi (inclusi), per spedire meno dati."""
        c = Col()
        for k in ("t", "bid", "ask", "last", "dep_b", "dep_a", "add_b", "add_a", "pull_b", "pull_a", "n"):
            setattr(c, k, getattr(self, k))
        a = max(lo, self.base); b = min(hi + 1, self.base + len(self.lv))
        c.base = a
        c.lv = self.lv[a - self.base:b - self.base] if b > a else np.zeros(0, np.float32)
        m = (self.ti >= lo) & (self.ti <= hi)
        c.ti, c.tb, c.ts = self.ti[m], self.tb[m], self.ts[m]
        c.ev = [e for e in self.ev if lo <= e[2] <= hi]
        return c


def merge(cols: list[Col], t: float) -> Col:
    """Unisce colonne consecutive: liquidita' media, trade e liquidita' aggiunta/ritirata sommati, eventi tutti."""
    out = Col()
    out.t = t
    if not cols:
        return out
    tot = sum(c.n for c in cols)
    lo = min(c.base for c in cols if len(c.lv)) if any(len(c.lv) for c in cols) else 0
    hi = max(c.base + len(c.lv) for c in cols if len(c.lv)) if any(len(c.lv) for c in cols) else 0
    acc = np.zeros(max(0, hi - lo), np.float64)
    for c in cols:
        if len(c.lv):
            acc[c.base - lo:c.base - lo + len(c.lv)] += c.lv.astype(np.float64) * c.n
    out.base = lo
    out.lv = (acc / max(1, tot)).astype(np.float32)
    ti = np.concatenate([c.ti for c in cols]) if cols else np.zeros(0, np.int32)
    if len(ti):
        tb = np.concatenate([c.tb for c in cols]); ts = np.concatenate([c.ts for c in cols])
        u, inv = np.unique(ti, return_inverse=True)
        out.ti = u.astype(np.int32)
        out.tb = np.bincount(inv, tb, len(u)).astype(np.float32)
        out.ts = np.bincount(inv, ts, len(u)).astype(np.float32)
    last = cols[-1]
    out.bid, out.ask, out.last = last.bid, last.ask, last.last
    out.dep_b = sum(c.dep_b * c.n for c in cols) / tot
    out.dep_a = sum(c.dep_a * c.n for c in cols) / tot
    for k in ("add_b", "add_a", "pull_b", "pull_a"):
        setattr(out, k, sum(getattr(c, k) for c in cols))
    out.ev = [e for c in cols for e in c.ev][:500]
    out.n = tot
    return out


# ------------------------------------------------------------------ archivio per livello di dettaglio
class Tier:
    def __init__(self, level: int, folder: Path | None):
        self.level = level
        self.step = SAMPLE_MS * TIERS[level]
        self.chunk = CHUNK_COLS[level]
        self.keep_ms = MEM_HOURS[level] * 3600_000
        self.closed: list[tuple[float, float, bytes]] = []   # (t0, t1, colonne compresse)
        self.open: list[bytes] = []
        self.open_t: list[float] = []
        self.pending: list[Col] = []                          # campioni da unire per questo livello
        self.folder = folder

    def add(self, c: Col) -> None:
        self.open.append(c.encode()); self.open_t.append(c.t)
        if len(self.open) >= self.chunk:
            self._close()

    def _close(self) -> None:
        if not self.open:
            return
        blob = zlib.compress(b"".join(self.open), 6)
        t0, t1 = self.open_t[0], self.open_t[-1]
        self.closed.append((t0, t1, blob))
        self.open, self.open_t = [], []
        if self.folder is not None:
            try:
                self.folder.mkdir(parents=True, exist_ok=True)
                f = self.folder / (time.strftime("%Y%m%d_%H", time.gmtime(t0 / 1000)) + ".hm")
                with open(f, "ab") as fh:
                    fh.write(struct.pack("<ddI", t0, t1, len(blob)) + blob)
            except Exception:
                pass
        cut = t1 - self.keep_ms
        while self.closed and self.closed[0][1] < cut:
            self.closed.pop(0)

    def mem_start(self) -> float:
        if self.closed:
            return self.closed[0][0]
        return self.open_t[0] if self.open_t else float("inf")

    def read(self, t0: float, t1: float) -> list[Col]:
        out: list[Col] = []
        if t0 < self.mem_start() and self.folder is not None:
            out += self._read_disk(t0, min(t1, self.mem_start() - 1))
        for a, b, blob in self.closed:
            if b < t0 or a > t1:
                continue
            out += _decode_all(zlib.decompress(blob), t0, t1)
        if self.open:
            out += _decode_all(b"".join(self.open), t0, t1)
        return out

    def _read_disk(self, t0: float, t1: float) -> list[Col]:
        out: list[Col] = []
        if not self.folder.exists():
            return out
        h0 = int(t0 // 3600_000) - 1
        for f in sorted(self.folder.glob("*.hm")):
            try:
                h = calendar.timegm(time.strptime(f.stem, "%Y%m%d_%H")) // 3600
            except Exception:
                continue
            if h < h0 or h * 3600_000 > t1:
                continue
            data = f.read_bytes()
            p = 0
            while p + 20 <= len(data):
                a, b, ln = struct.unpack_from("<ddI", data, p)
                p += 20
                blob = data[p:p + ln]; p += ln
                if b < t0 or a > t1 or len(blob) < ln:
                    continue
                try:
                    out += _decode_all(zlib.decompress(blob), t0, t1)
                except Exception:
                    pass
        return out

    def prune_disk(self, keep_days: float) -> None:
        if self.folder is None or not self.folder.exists():
            return
        cut = time.time() - keep_days * 86400
        for f in self.folder.glob("*.hm"):
            try:
                if f.stat().st_mtime < cut:
                    f.unlink()
            except Exception:
                pass


def _decode_all(buf: bytes, t0: float, t1: float) -> list[Col]:
    out, p = [], 0
    while p < len(buf):
        c, p = Col.decode(buf, p)
        if t0 <= c.t <= t1:
            out.append(c)
    return out


# ------------------------------------------------------------------ motore di una sorgente
class Engine:
    def __init__(self, svc: "HeatmapService", key: str):
        self.svc = svc
        self.key = key
        self.venue, self.sym = key.split(":", 1)
        self.bids: dict[float, float] = {}
        self.asks: dict[float, float] = {}
        self.synced = False
        self.tick = 0.0
        self.bucket = 0.0
        self.last = float("nan")
        self.state, self.message = "connecting", ""
        self.t_last_msg = 0.0
        self.tr: dict[int, list[float]] = {}
        self.ev: list[tuple[int, int, int, float]] = []
        self.add_b = self.add_a = self.rem_b = self.rem_a = 0.0
        self.vol_b = self.vol_s = 0.0                        # volume aggressivo nel campione corrente
        self.ice: dict[tuple[int, float], list[float]] = {}  # (lato, prezzo) -> [massimo mostrato, eseguito, ultimo flag]
        self.traded_at: dict[float, float] = {}
        self.wall = float("inf")
        self.tiers = [Tier(k, None if k == 0 else svc.folder / key.replace(":", "_") / str(k)) for k in range(3)]
        self.subs: set[asyncio.Queue] = set()
        self.used = time.time()
        self.always = False
        self.task: asyncio.Task | None = None
        self.stats = {"msgs": 0, "trades": 0, "resync": 0}

    # ---------------------------------------------------------- avvio
    def start(self) -> None:
        if self.venue == "fx":
            return
        if self.task is None or self.task.done():
            runner = {"bf": self._binance_fut, "bs": self._binance_spot, "by": self._bybit}[self.venue]
            self.task = asyncio.create_task(runner())

    def stop(self) -> None:
        if self.task:
            self.task.cancel()
            self.task = None
        self.synced = False
        self.state = "stopped"

    def meta(self) -> dict:
        name, kind = VENUES[self.venue]
        return {"src": self.key, "venue": name, "kind": kind, "sym": self.sym, "tick": self.tick, "bucket": self.bucket,
                "state": self.state, "message": self.message, "synced": self.synced, "levels": len(self.bids) + len(self.asks),
                "from": (lambda v: v if v != float("inf") else None)(min((t.mem_start() for t in self.tiers), default=float("inf"))), "always": self.always,
                "last": self.last if self.last == self.last else None, "stats": self.stats}

    # ---------------------------------------------------------- aggiornamenti del book
    def _upd(self, side: int, p: float, q: float) -> None:
        book = self.bids if side > 0 else self.asks
        old = book.get(p, 0.0)
        if q <= 0:
            if old:
                del book[p]
        else:
            book[p] = q
        d = q - old
        if d > 0:
            if side > 0: self.add_b += d
            else: self.add_a += d
            # muro nuovo vicino al prezzo
            if d >= self.wall and self._near(p):
                self.ev.append((EV_WALL, side, self._idx(p), d))
        elif d < 0:
            if side > 0: self.rem_b -= d
            else: self.rem_a -= d
            # muro ritirato senza scambi a quel prezzo: possibile spoofing
            if old >= self.wall and q < old * 0.3 and self.traded_at.get(p, 0.0) < old * 0.2 and self._near(p):
                self.ev.append((EV_PULL, side, self._idx(p), -d))
        st = self.ice.get((side, p))
        if st is not None:
            if q <= 0:
                del self.ice[(side, p)]
            else:
                st[0] = max(st[0], q)
        elif q > 0 and self._near(p, 0.002):
            self.ice[(side, p)] = [q, 0.0, 0.0]

    def _trade(self, t: float, p: float, q: float, side: int) -> None:
        """side +1 = acquisto aggressivo (colpisce l'ask), -1 = vendita aggressiva."""
        self.last = p
        self.stats["trades"] += 1
        if not self.bucket:
            return
        i = self._idx(p)
        a = self.tr.setdefault(i, [0.0, 0.0])
        if side > 0:
            a[0] += q; self.vol_b += q
        else:
            a[1] += q; self.vol_s += q
        self.traded_at[p] = self.traded_at.get(p, 0.0) + q
        # iceberg: a un prezzo si scambia molto piu' di quanto il book abbia mai mostrato e il livello resta
        passive = -side
        st = self.ice.get((passive, p))
        if st is not None:
            st[1] += q
            shown = st[0]
            if st[1] > max(3 * shown, 1e-12) and st[1] >= self.wall * 0.25 and t - st[2] > 20_000:
                book = self.asks if passive < 0 else self.bids
                if book.get(p, 0.0) > 0:
                    self.ev.append((EV_ICE, passive, i, st[1]))
                    st[2] = t
                    st[1] = 0.0

    def _liq(self, p: float, q: float, side: int) -> None:
        """side -1 = liquidato un long (vendita forzata), +1 = liquidato uno short."""
        if self.bucket:
            self.ev.append((EV_LIQ, side, self._idx(p), q))

    def _snapshot(self, bids, asks) -> None:
        self.bids = {float(p): float(q) for p, q in bids if float(q) > 0}
        self.asks = {float(p): float(q) for p, q in asks if float(q) > 0}
        if not self.tick:
            self.tick = _tick_of([p for p, _ in list(bids)[:50]] + [p for p, _ in list(asks)[:50]])
        if self.bids and self.asks and not self.bucket:
            mid = (max(self.bids) + min(self.asks)) / 2
            # futures: un livello della heatmap = un tick del contratto (come nei DOM professionali)
            self.bucket = self.tick if self.venue == "fx" and self.tick else self.svc.bucket_for(self.sym, mid, self.tick)
        if self.venue == "fx":
            self.state = "live"
        self.synced = True
        self.ice.clear()

    def _idx(self, p: float) -> int:
        return int(math.floor(p / self.bucket + 1e-7))

    def _near(self, p: float, rng: float = 0.003) -> bool:
        m = self.last if self.last == self.last else None
        if m is None:
            return False
        return abs(p - m) <= m * rng

    # ---------------------------------------------------------- campionamento
    def sample(self, t: float) -> None:
        if not self.synced or not self.bucket or not self.bids or not self.asks:
            self._reset_acc()
            return
        bb, ba = max(self.bids), min(self.asks)
        if bb >= ba:
            # book momentaneamente incrociato (livelli vecchi non ancora cancellati): tolgo quelli superati dall'ultimo trade
            lp = self.last if self.last == self.last else (bb + ba) / 2
            for p in [p for p in self.bids if p > lp]:
                del self.bids[p]
            for p in [p for p in self.asks if p < lp]:
                del self.asks[p]
            if not self.bids or not self.asks:
                self._reset_acc()
                return
            bb, ba = max(self.bids), min(self.asks)
        mid = (bb + ba) / 2
        if self.last != self.last:
            self.last = mid
        lo_p, hi_p = mid * (1 - RANGE), mid * (1 + RANGE)
        lo, hi = self._idx(lo_p), self._idx(hi_p)
        n = hi - lo + 1
        bp = np.fromiter(self.bids.keys(), float, len(self.bids)); bq = np.fromiter(self.bids.values(), float, len(self.bids))
        ap = np.fromiter(self.asks.keys(), float, len(self.asks)); aq = np.fromiter(self.asks.values(), float, len(self.asks))
        pp = np.concatenate([bp, ap]); qq = np.concatenate([bq, aq])
        m = (pp >= lo_p) & (pp <= hi_p)
        idx = np.floor(pp[m] / self.bucket + 1e-7).astype(np.int64) - lo
        lv = np.bincount(np.clip(idx, 0, n - 1), qq[m], n).astype(np.float32)
        c = Col()
        c.t, c.bid, c.ask, c.last = t, bb, ba, self.last
        c.base, c.lv = lo, lv
        c.dep_b = float(bq[bp >= mid * (1 - NEAR)].sum())
        c.dep_a = float(aq[ap <= mid * (1 + NEAR)].sum())
        c.add_b, c.add_a = self.add_b, self.add_a
        c.pull_b = max(0.0, self.rem_b - self.vol_s)
        c.pull_a = max(0.0, self.rem_a - self.vol_b)
        if self.tr:
            ks = sorted(self.tr)
            c.ti = np.array(ks, np.int32)
            c.tb = np.array([self.tr[k][0] for k in ks], np.float32)
            c.ts = np.array([self.tr[k][1] for k in ks], np.float32)
        c.ev = self.ev[:200]
        # soglia dei muri: 8 volte la mediana delle quantita' vicine al prezzo
        near = qq[(pp >= mid * (1 - NEAR)) & (pp <= mid * (1 + NEAR))]
        if len(near) >= 8:
            self.wall = max(float(np.median(near)) * 8, 1e-12)
        self._reset_acc()
        # iceberg: dimentica i livelli lontani
        if len(self.ice) > 4000:
            self.ice = {k: v for k, v in self.ice.items() if self._near(k[1], 0.002)}
        self._store(c)

    def _reset_acc(self) -> None:
        self.tr = {}; self.ev = []
        self.add_b = self.add_a = self.rem_b = self.rem_a = 0.0
        self.vol_b = self.vol_s = 0.0
        self.traded_at = {}

    def _store(self, c: Col) -> None:
        raw = c.encode()
        for q in list(self.subs):
            try:
                q.put_nowait(raw)
            except asyncio.QueueFull:
                pass
        self.tiers[0].add(c)
        for k in (1, 2):
            tr = self.tiers[k]
            tr.pending.append(c)
            slot = c.t // tr.step
            if tr.pending and tr.pending[0].t // tr.step != slot:
                old = [x for x in tr.pending if x.t // tr.step != slot]
                tr.pending = [x for x in tr.pending if x.t // tr.step == slot]
                tr.add(merge(old, (old[0].t // tr.step) * tr.step))

    def history(self, t0: float, t1: float, res: float, lo: int | None, hi: int | None) -> list[Col]:
        lvl = 0
        for k in range(2, -1, -1):
            if SAMPLE_MS * TIERS[k] <= res * 1.0001:
                lvl = k
                break
        cols = self.tiers[lvl].read(t0, t1)
        if lvl == 0 and self.tiers[0].mem_start() > t0:
            # prima della memoria fine: completa con il livello da 5 s
            early = [c for c in self.tiers[1].read(t0, self.tiers[0].mem_start() - 1)]
            cols = early + cols
        step = max(res, SAMPLE_MS * TIERS[lvl])
        if step > SAMPLE_MS * TIERS[lvl] * 1.5 and cols:
            groups: dict[int, list[Col]] = {}
            for c in cols:
                groups.setdefault(int(c.t // step), []).append(c)
            cols = [merge(g, k * step) for k, g in sorted(groups.items())]
        if lo is not None and hi is not None:
            cols = [c.crop(lo, hi) for c in cols]
        return cols

    # ---------------------------------------------------------- connessioni
    async def _binance_fut(self) -> None:
        s = self.sym.lower()
        cfg = self.svc.cfg
        rest = cfg.get("binance_fapi", "https://fapi.binance.com")
        pub = f"{cfg.get('binance_ws_public', 'wss://fstream.binance.com/public/stream')}?streams={s}@depth@100ms"
        mkt = f"{cfg.get('binance_ws_market', 'wss://fstream.binance.com/market/stream')}?streams={s}@aggTrade/{s}@forceOrder"
        await asyncio.gather(self._binance_depth(pub, f"{rest}/fapi/v1/depth?symbol={self.sym}&limit=1000", fut=True), self._binance_trades(mkt))

    async def _binance_spot(self) -> None:
        s = self.sym.lower()
        base = self.svc.cfg.get("binance_ws_spot", "wss://stream.binance.com:9443/stream")
        await asyncio.gather(self._binance_depth(f"{base}?streams={s}@depth@100ms", f"https://api.binance.com/api/v3/depth?symbol={self.sym}&limit=5000", fut=False),
                             self._binance_trades(f"{base}?streams={s}@aggTrade"))

    async def _binance_depth(self, url: str, snap_url: str, fut: bool) -> None:
        """Book locale: snapshot REST + aggiornamenti differenziali, con le regole di continuita' di Binance."""
        while True:
            self.state, self.synced = "connecting", False
            try:
                async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_size=2**24) as ws:
                    buf: list[dict] = []
                    snap: dict | None = None
                    snap_task = asyncio.create_task(self._get_json(snap_url))
                    last_u = 0
                    async for raw in ws:
                        msg = json.loads(raw)
                        d = msg.get("data", msg)
                        if d.get("e") != "depthUpdate":
                            continue
                        self.stats["msgs"] += 1
                        self.t_last_msg = time.time()
                        if self.synced:
                            cont = int(d.get("pu", -1)) == last_u if fut else int(d["U"]) == last_u + 1
                            if cont:
                                self._apply_bin(d)
                                last_u = int(d["u"])
                                continue
                            # buco negli aggiornamenti: si riparte da uno snapshot nuovo
                            self.stats["resync"] += 1
                            self.synced = False
                            buf, snap = [], None
                            snap_task = asyncio.create_task(self._get_json(snap_url))
                        buf.append(d)
                        if snap is None:
                            if not snap_task.done():
                                continue
                            try:
                                snap = snap_task.result()
                            except Exception as exc:
                                self.message = f"snapshot: {type(exc).__name__}: {exc}"
                                await asyncio.sleep(2)
                                snap_task = asyncio.create_task(self._get_json(snap_url))
                                continue
                        lid = int(snap["lastUpdateId"])
                        lim = lid if fut else lid + 1
                        buf = [e for e in buf if int(e["u"]) >= lim]
                        if not buf:
                            continue
                        if int(buf[0]["U"]) > lim:
                            # snapshot piu' vecchio degli aggiornamenti in arrivo: ne serve un altro
                            snap = None
                            snap_task = asyncio.create_task(self._get_json(snap_url))
                            continue
                        self._snapshot([(float(p), float(q)) for p, q in snap["bids"]], [(float(p), float(q)) for p, q in snap["asks"]])
                        for e in buf:
                            self._apply_bin(e)
                            last_u = int(e["u"])
                        buf, snap = [], None
                        self.synced = True
                        self.state, self.message = "live", ""
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.state, self.message = "error", f"book: {type(exc).__name__}: {exc}"
            self.synced = False
            await asyncio.sleep(3)

    def _apply_bin(self, d: dict) -> None:
        for p, q in d.get("b", []):
            self._upd(1, float(p), float(q))
        for p, q in d.get("a", []):
            self._upd(-1, float(p), float(q))

    async def _binance_trades(self, url: str) -> None:
        while True:
            try:
                async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_size=2**22) as ws:
                    async for raw in ws:
                        msg = json.loads(raw)
                        d = msg.get("data", msg)
                        e = d.get("e")
                        if e == "aggTrade":
                            # m = il compratore e' il maker -> l'aggressore vende
                            self._trade(float(d["T"]), float(d["p"]), float(d["q"]), -1 if d.get("m") else 1)
                        elif e == "forceOrder":
                            o = d.get("o", {})
                            p = float(o.get("ap") or o.get("p") or 0); q = float(o.get("z") or o.get("q") or 0)
                            if p > 0 and q > 0:
                                self._liq(p, q, -1 if o.get("S") == "SELL" else 1)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.message = f"trade: {type(exc).__name__}: {exc}"
            await asyncio.sleep(3)

    async def _bybit(self) -> None:
        url = self.svc.cfg.get("bybit_ws", "wss://stream.bybit.com/v5/public/linear")
        depth = int(self.svc.cfg.get("bybit_depth", 200))
        while True:
            self.state, self.synced = "connecting", False
            try:
                async with websockets.connect(url, ping_interval=None, max_size=2**24) as ws:
                    await ws.send(json.dumps({"op": "subscribe", "args": [f"orderbook.{depth}.{self.sym}", f"publicTrade.{self.sym}", f"allLiquidation.{self.sym}"]}))
                    pinger = asyncio.create_task(self._bybit_ping(ws))
                    try:
                        async for raw in ws:
                            msg = json.loads(raw)
                            topic = msg.get("topic", "")
                            if topic.startswith("orderbook."):
                                self.stats["msgs"] += 1
                                self.t_last_msg = time.time()
                                d = msg.get("data", {})
                                if msg.get("type") == "snapshot" or d.get("u") == 1:
                                    self._snapshot([(float(p), float(q)) for p, q in d.get("b", [])], [(float(p), float(q)) for p, q in d.get("a", [])])
                                    self.state, self.message = "live", ""
                                elif self.synced:
                                    for p, q in d.get("b", []):
                                        self._upd(1, float(p), float(q))
                                    for p, q in d.get("a", []):
                                        self._upd(-1, float(p), float(q))
                            elif topic.startswith("publicTrade."):
                                for x in msg.get("data", []):
                                    self._trade(float(x["T"]), float(x["p"]), float(x["v"]), 1 if x.get("S") == "Buy" else -1)
                            elif topic.startswith("allLiquidation."):
                                for x in msg.get("data", []):
                                    p, q = float(x.get("p", 0)), float(x.get("v", 0))
                                    if p > 0 and q > 0:
                                        self._liq(p, q, -1 if x.get("S") == "Buy" else 1)
                    finally:
                        pinger.cancel()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.state, self.message = "error", f"{type(exc).__name__}: {exc}"
            self.synced = False
            await asyncio.sleep(3)

    async def _bybit_ping(self, ws) -> None:
        while True:
            await asyncio.sleep(18)
            await ws.send(json.dumps({"op": "ping"}))

    async def _get_json(self, url: str) -> dict:
        async with httpx.AsyncClient(timeout=20) as http:
            r = await http.get(url)
            r.raise_for_status()
            return r.json()


def _tick_of(prices: list[float]) -> float:
    dec = 0
    for p in prices:
        s = f"{p:.10f}".rstrip("0")
        if "." in s:
            dec = max(dec, len(s.split(".")[1]))
    return 10 ** -dec if dec else 1.0


# ------------------------------------------------------------------ servizio
class HeatmapService:
    def __init__(self, data_dir: Path, cfg: dict):
        self.cfg = cfg or {}
        self.folder = data_dir / "heatmap"
        self.engines: dict[str, Engine] = {}
        self.buckets: dict[str, float] = {}
        self.keep_days = float(self.cfg.get("keep_days", 3))
        self.fx_hook = None        # impostato da Kairos Futures
        # registrazione continua: le sorgenti aperte almeno una volta e quelle dei simboli seguiti restano registrate
        # in background (anche a pannello chiuso), cosi' la heatmap e' gia' piena quando la apri
        self.extra = None          # funzione che restituisce altre sorgenti da registrare (watchlist, grafici)
        self.fx_ready = None       # True quando un feed futures e' collegato (le sorgenti fx: servono solo allora)
        self.max_auto = int(self.cfg.get("auto_record_max", 16))
        self.auto_file = self.folder / "auto_record.json"
        try:
            self.opened: list[str] = [k for k in json.loads(self.auto_file.read_text()) if isinstance(k, str)][: self.max_auto]
        except Exception:
            self.opened = []

    def bucket_for(self, sym: str, mid: float, tick: float) -> float:
        base = sym.upper()
        if base not in self.buckets:
            self.buckets[base] = nice_bucket(mid, tick)
        return max(self.buckets[base], tick or 0)

    def get(self, key: str) -> Engine:
        key = key.strip()
        venue, _, sym = key.partition(":")
        if venue not in VENUES or not sym or not sym.replace("_", "").isalnum():
            raise ValueError(f"sorgente non valida: {key}")
        key = f"{venue}:{sym.upper()}"
        if venue == "fx":
            e = self.external(sym, 0.0)
            if self.fx_hook is not None:
                self.fx_hook(sym.upper())      # Kairos Futures sottoscrive il contratto e collega il book
            return e
        e = self.engines.get(key)
        if e is None:
            e = Engine(self, key)
            self.engines[key] = e
        e.used = time.time()
        e.start()
        return e

    def external(self, sym: str, tick: float) -> Engine:
        """Motore senza connessione propria: lo alimenta il book L2 di Kairos Futures (chiave fx:SIMBOLO)."""
        key = f"fx:{sym.upper()}"
        e = self.engines.get(key)
        if e is None:
            e = Engine(self, key)
            e.state, e.message = "connecting", "in attesa del book dal feed futures"
            self.engines[key] = e
        if tick and not e.tick:
            e.tick = float(tick)
        e.used = time.time()
        return e

    def remember(self, key: str) -> None:
        """Una sorgente aperta nel pannello resta registrata anche dopo: in cima alla lista, al massimo max_auto."""
        if self.cfg.get("auto_record", True) is False:
            return
        key = key.strip()
        venue, _, sym = key.partition(":")
        if venue not in VENUES or not sym:
            return
        key = f"{venue}:{sym.upper()}"
        if self.opened and self.opened[0] == key:
            return
        self.opened = [key] + [k for k in self.opened if k != key][: self.max_auto - 1]
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
            self.auto_file.write_text(json.dumps(self.opened))
        except OSError:
            pass
        self.ensure_recording()

    def wanted(self) -> list[str]:
        keys = list(self.cfg.get("record", ["bf:XAUUSDT", "by:XAUUSDT"]))
        if self.cfg.get("auto_record", True) is not False:
            keys += self.opened
            if self.extra is not None:
                try:
                    keys += list(self.extra())
                except Exception:
                    pass
        out, seen = [], set()
        for k in keys:
            k = k.strip()
            if k and k.upper() not in seen:
                seen.add(k.upper()); out.append(k)
        return out[: max(len(self.cfg.get("record", [])), self.max_auto + 8)]

    def ensure_recording(self) -> None:
        fx_ok = self.fx_ready() if self.fx_ready is not None else True
        for k in self.wanted():
            if k.startswith("fx:") and not fx_ok:
                continue
            try:
                self.get(k).always = True
            except ValueError:
                pass

    async def run(self) -> None:
        self.ensure_recording()
        prune_t = 0.0
        ens_t = time.time()
        while True:
            now = time.time() * 1000
            nxt = (now // SAMPLE_MS + 1) * SAMPLE_MS
            await asyncio.sleep(max(0.0, (nxt - now) / 1000))
            for e in list(self.engines.values()):
                try:
                    e.sample(nxt)
                except Exception as exc:
                    e.message = f"campione: {type(exc).__name__}: {exc}"
                if not e.always and not e.subs and time.time() - e.used > IDLE_S and e.task is not None:
                    e.stop()
            if time.time() - ens_t > 30:
                ens_t = time.time()
                self.ensure_recording()
            if time.time() - prune_t > 3600:
                prune_t = time.time()
                for e in self.engines.values():
                    for t in e.tiers[1:]:
                        t.prune_disk(self.keep_days)

    def status(self) -> list[dict]:
        return [e.meta() for e in self.engines.values()]
