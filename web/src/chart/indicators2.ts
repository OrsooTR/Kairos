/* Indicatori 0.5: contesto (calendario, derivati, COT, correlazioni), order flow avanzato
   (TPO, profilo composito, ABS Zones su CVD 1m, imbalance impilate, muri del book) e liquidazioni. */
import * as data from '../data';
import type { Bar } from '../types';
import { fmtVol, hexA } from '../util';
import type { Cell, DrawCtx, IndDef, Input, Out } from './plugin';
import { big, countdown, num as fnum } from './hud';
import * as T from './ta';

const H = 3600_000, DAY = 86_400_000;
const sel = (key: string, label: string, def: string, options: string[]): Input => ({ key, label, type: 'select', def, options });
const num = (key: string, label: string, def: number, min?: number, max?: number, step?: number, type: 'int' | 'float' = 'float'): Input => ({ key, label, type, def, min, max, step });
const bool = (key: string, label: string, def: boolean): Input => ({ key, label, type: 'bool', def });

/** Periodo delle statistiche dei derivati adatto al timeframe del grafico. */
function derivPeriod(tfMs: number) {
  const m = tfMs / 60000;
  return m <= 5 ? '5m' : m <= 15 ? '15m' : m <= 30 ? '30m' : m <= 60 ? '1h' : m <= 240 ? '4h' : '1d';
}
function perpOf(chart: any): string {
  const s = chart.sym; if (!s) return 'XAUUSDT';
  if (s.key.startsWith('binance:') || s.key.startsWith('bybit:')) return s.name;
  return 'XAUUSDT';
}

function heat(q: number, alpha = 0.85, base = 0.12): string {
  const t = Math.min(1, Math.max(0, q));
  const stops = [[38, 20, 90], [214, 40, 120], [255, 159, 28], [255, 240, 160]];
  const seg = Math.min(2, Math.floor(t * 3)), f = t * 3 - seg, a = stops[seg], b = stops[seg + 1];
  return `rgba(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)},${(base + alpha * t).toFixed(3)})`;
}

function label(g: CanvasRenderingContext2D, txt: string, x: number, y: number, col: string, align: CanvasTextAlign = 'left') {
  g.font = '600 10px Inter, sans-serif'; g.textAlign = align; g.textBaseline = 'bottom'; g.fillStyle = col; g.fillText(txt, x, y);
}

// ------------------------------------------------------------------ sessioni per TPO
function sessionKey(t: number, mode: string): { key: number; name: string } {
  if (mode === 'Giornaliero (22 UTC)') return { key: Math.floor((t + 2 * H) / DAY), name: '' };
  const h = new Date(t).getUTCHours(), d = Math.floor(t / DAY);
  if (h < 7) return { key: d * 3, name: 'Asia' };
  if (h < 13) return { key: d * 3 + 1, name: 'Londra' };
  if (h < 21) return { key: d * 3 + 2, name: 'New York' };
  return { key: (d + 1) * 3 - 3 + 3, name: 'Asia' }; // 21-24 UTC: apre l'Asia del giorno dopo
}

/** Profili di volume: nodi ad alto e basso volume (picchi e valli locali). */
/**
 * Nodi del profilo per prominenza, non per semplice minimo locale.
 * HVN = picchi che emergono davvero dal profilo; LVN = la valle tra due HVN significativi, profonda almeno il 45%
 * rispetto al picco piu' basso dei due. Le code del profilo (dove il prezzo si e' appena esteso con poco volume)
 * non hanno un nodo sul lato esterno, quindi non producono LVN.
 */
function nodes(rows: { p: number; v: number }[], maxEach = 6) {
  const n = rows.length; if (n < 7) return { hvn: [] as number[], lvn: [] as number[] };
  // lisciatura gaussiana adattata al numero di righe
  const sig = Math.max(1.2, n / 60), rad = Math.ceil(sig * 2.5);
  const w = Array.from({ length: 2 * rad + 1 }, (_, k) => Math.exp(-((k - rad) ** 2) / (2 * sig * sig)));
  const sm = rows.map((_, i) => { let s = 0, c = 0; for (let k = -rad; k <= rad; k++) { const j = i + k; if (j < 0 || j >= n) continue; s += rows[j].v * w[k + rad]; c += w[k + rad]; } return s / c; });
  const top = Math.max(...sm) || 1;
  const minSep = Math.max(3, Math.round(n * 0.04));
  // picchi con la loro prominenza topografica
  const peaks: { i: number; prom: number }[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (!(sm[i] >= sm[i - 1] && sm[i] > sm[i + 1])) continue;
    let l = sm[i], r = sm[i];
    for (let j = i - 1; j >= 0 && sm[j] <= sm[i]; j--) l = Math.min(l, sm[j]);
    for (let j = i + 1; j < n && sm[j] <= sm[i]; j++) r = Math.min(r, sm[j]);
    const prom = sm[i] - Math.max(l, r);
    if (prom >= top * 0.12 && sm[i] >= top * 0.25) peaks.push({ i, prom });
  }
  // il POC e' sempre un nodo
  const poc = sm.indexOf(top);
  if (!peaks.some(p => p.i === poc)) peaks.push({ i: poc, prom: top });
  peaks.sort((a, b) => b.prom - a.prom);
  const hv: number[] = [];
  for (const p of peaks) if (hv.every(j => Math.abs(j - p.i) >= minSep)) hv.push(p.i);
  hv.sort((a, b) => a - b);
  // valli tra HVN consecutivi
  const valleys: { i: number; depth: number }[] = [];
  for (let k = 0; k + 1 < hv.length; k++) {
    const a = hv[k], b = hv[k + 1];
    let m = a; for (let j = a; j <= b; j++) if (sm[j] < sm[m]) m = j;
    const ref = Math.min(sm[a], sm[b]);
    const depth = 1 - sm[m] / ref;
    if (depth >= 0.45 && m - a >= 2 && b - m >= 2) valleys.push({ i: m, depth });
  }
  valleys.sort((a, b) => b.depth - a.depth);
  const lv = valleys.slice(0, maxEach).map(v => v.i).sort((a, b) => a - b);
  const hvTop = hv.map(i => ({ i, v: sm[i] })).sort((a, b) => b.v - a.v).slice(0, maxEach).map(x => x.i).sort((a, b) => a - b);
  return { hvn: hvTop.map(i => rows[i].p), lvn: lv.map(i => rows[i].p) };
}

// ------------------------------------------------------------------ ABS Zones su CVD 1m
interface Zone { t: number; t1: number; top: number; bot: number; bull: boolean; how: string[]; score: number; end: number | null; tests: number; sig: number[]; }

function absZones(m1: Bar[], inp: any): Zone[] {
  const n = m1.length; if (n < 40) return [];
  const v = Float64Array.from(m1, T.vol), d = Float64Array.from(m1, T.delta), av = T.sma(v, 30), a = T.atr(m1, 14);
  if (!d.some(x => isFinite(x))) return [];
  // CVD azzerato ogni giorno alle 22 UTC (apertura della sessione dell'oro)
  const cvd = new Float64Array(n); let s = 0, day = -1;
  for (let i = 0; i < n; i++) { const k = Math.floor((m1[i].t + 2 * H) / DAY); if (k !== day) { day = k; s = 0; } if (isFinite(d[i])) s += d[i]; cvd[i] = s; }
  const sens = inp.sens as number, zones: Zone[] = [], L = 3;
  const add = (i: number, bull: boolean, top: number, bot: number, how: string, score: number) => {
    if (!(top > bot)) top = bot + Math.max(a[i] * 0.15, 1e-9);
    const last = zones[zones.length - 1];
    if (last && last.bull === bull && m1[i].t - last.t1 <= 10 * 60_000 && bot <= last.top && top >= last.bot) {
      last.top = Math.max(last.top, top); last.bot = Math.min(last.bot, bot); last.t1 = m1[i].t;
      if (!last.how.includes(how)) last.how.push(how);
      last.score = Math.min(100, Math.max(last.score, score) + 10); return;
    }
    zones.push({ t: m1[i].t, t1: m1[i].t, top, bot, bull, how: [how], score: Math.round(Math.min(100, score)), end: null, tests: 0, sig: [] });
  };
  // 1) divergenza prezzo / CVD sui minimi e massimi locali
  if (inp.div) {
    let lastLow = -1, lastHigh = -1;
    for (let i = L; i < n - L; i++) {
      let isLow = true, isHigh = true;
      for (let k = 1; k <= L; k++) { if (m1[i - k].l < m1[i].l || m1[i + k].l < m1[i].l) isLow = false; if (m1[i - k].h > m1[i].h || m1[i + k].h > m1[i].h) isHigh = false; }
      if (isLow) {
        if (lastLow >= 0 && i - lastLow <= 90 && m1[i].l < m1[lastLow].l && cvd[i] > cvd[lastLow] + sens * 0.15 * (av[i] || 1)) {
          add(i, true, Math.min(m1[i].o, m1[i].c), m1[i].l, 'divergenza CVD', 55 + 30 * Math.min(1, (cvd[i] - cvd[lastLow]) / Math.max(1, av[i] * 3)));
        }
        lastLow = i;
      }
      if (isHigh) {
        if (lastHigh >= 0 && i - lastHigh <= 90 && m1[i].h > m1[lastHigh].h && cvd[i] < cvd[lastHigh] - sens * 0.15 * (av[i] || 1)) {
          add(i, false, m1[i].h, Math.max(m1[i].o, m1[i].c), 'divergenza CVD', 55 + 30 * Math.min(1, (cvd[lastHigh] - cvd[i]) / Math.max(1, av[i] * 3)));
        }
        lastHigh = i;
      }
    }
  }
  // 2) volume alto, corpo piccolo, delta contrario: gli aggressori vengono assorbiti
  if (inp.spike) {
    for (let i = 31; i < n; i++) {
      const b = m1[i]; if (!isFinite(d[i]) || !(av[i - 1] > 0) || !(a[i] > 0)) continue;
      if (v[i] < (1 + sens) * av[i - 1] || Math.abs(b.c - b.o) > 0.35 * a[i] || Math.abs(d[i]) < 0.2 * v[i]) continue;
      if (d[i] < 0 && b.c >= b.o - 0.1 * a[i]) add(i, true, Math.min(b.o, b.c), b.l, 'volume assorbito', 40 * (v[i] / av[i - 1] - 1) + 60 * Math.abs(d[i]) / v[i]);
      else if (d[i] > 0 && b.c <= b.o + 0.1 * a[i]) add(i, false, b.h, Math.max(b.o, b.c), 'volume assorbito', 40 * (v[i] / av[i - 1] - 1) + 60 * Math.abs(d[i]) / v[i]);
    }
  }
  // 3) esaurimento: delta forte su 5 minuti ma il prezzo non si muove nella sua direzione
  if (inp.exh) {
    const ds = T.make(n, 0); for (let i = 0; i < n; i++) ds[i] = isFinite(d[i]) ? d[i] : 0;
    const sd = T.stdev(ds, 60);
    for (let i = 65; i < n; i++) {
      let sum = 0, hi = -Infinity, lo = Infinity; for (let k = i - 4; k <= i; k++) { sum += ds[k]; hi = Math.max(hi, m1[k].h); lo = Math.min(lo, m1[k].l); }
      const thr = (2.6 - sens * 0.5) * sd[i] * Math.sqrt(5); if (!(thr > 0)) continue;
      const move = m1[i].c - m1[i - 4].o;
      if (sum < -thr && move >= -0.1 * a[i]) add(i, true, lo + (hi - lo) * 0.35, lo, 'vendite esaurite', 50 + 25 * Math.min(1, -sum / thr - 1));
      else if (sum > thr && move <= 0.1 * a[i]) add(i, false, hi, hi - (hi - lo) * 0.35, 'acquisti esauriti', 50 + 25 * Math.min(1, sum / thr - 1));
    }
  }
  // rotture, test e segnali di rifiuto (ritorno nella zona e chiusura fuori dal lato giusto)
  for (const z of zones) {
    let k = m1.findIndex(b => b.t > z.t1); if (k < 0) continue;
    let inside = false;
    for (; k < n; k++) {
      const b = m1[k];
      if (z.bull ? b.c < z.bot : b.c > z.top) { z.end = b.t; break; }
      const touch = z.bull ? b.l <= z.top : b.h >= z.bot;
      if (touch && !inside) { z.tests++; inside = true; }
      if (inside && (z.bull ? b.c > z.top : b.c < z.bot)) { z.sig.push(b.t); inside = false; }
    }
  }
  return zones;
}

// ------------------------------------------------------------------ mappa liquidazioni stimata
export type LiqLev = { p: number; w: number; long: boolean; t0: number; t1: number | null; i0: number; i1: number };
const liqMemo = new WeakMap<object, { key: string; levs: LiqLev[] }>();

/** Primo indice j >= s con bars[j].l <= p (long) o bars[j].h >= p (short), saltando blocchi interi con min/max precalcolati. */
function firstTouch(lo: Float64Array, hi: Float64Array, bMin: Float64Array, bMax: Float64Array, B: number, s: number, p: number, long: boolean): number {
  const n = lo.length; let j = s;
  while (j < n) {
    if (j % B === 0) {
      const k = j / B;
      if (long ? bMin[k] > p : bMax[k] < p) { j += B; continue; }
    }
    if (long ? lo[j] <= p : hi[j] >= p) return j;
    j++;
  }
  return -1;
}

/** Prima posizione con t > x (upper) o t >= x (lower) in un array ordinato di barre. */
function bsearch(bars: { t: number }[], x: number, upper: boolean) {
  let lo = 0, hi = bars.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (upper ? bars[m].t <= x : bars[m].t < x) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * Livelli stimati. Prezzi d'entrata e tocchi si leggono su "path": le candele a 5 minuti dei giorni precedenti (px)
 * seguite dalle barre del grafico, cosi' la mappa ha subito qualche giorno di storia anche se il grafico ne ha meno.
 * i0 / i1 sono riportati sugli indici delle barre del grafico.
 */
export function liqLevels(bars: Bar[], tfMs: number, oi: [number, number][], taker: [number, number, number][], inp: any, px?: Bar[]): LiqLev[] {
  const n = bars.length;
  if (!oi?.length || !n) return [];
  const pre = px?.length ? px.slice(0, bsearch(px, bars[0].t, false)) : [];
  const lb = bars[n - 1], key = `${n}:${bars[0].t}:${lb.t}:${lb.h}:${lb.l}:${oi.length}:${oi[oi.length - 1][0]}:${inp.minLev}:${pre.length}:${pre[0]?.t ?? 0}`;
  const memo = liqMemo.get(oi);
  if (memo && memo.key === key) return memo.levs;
  const path: Bar[] = pre.length ? pre.concat(bars) : bars, m = path.length;
  const levs: LiqLev[] = [];
  const lev = [[10, 0.3], [25, 0.3], [50, 0.25], [100, 0.15]];
  const tk = new Map<number, number>(); for (const [t, b, s] of taker || []) if (b + s > 0) tk.set(t, b / (b + s));
  const tol = Math.max(tfMs, pre.length ? 300_000 : 0) * 3 + 30 * 60_000;
  const pj0: number[] = [];
  let bi = 0;
  for (let k = 1; k < oi.length; k++) {
    const dOi = oi[k][1] - oi[k - 1][1]; if (!(dOi > 0)) continue;
    const t = oi[k][0];
    while (bi + 1 < m && path[bi + 1].t <= t) bi++;
    if (path[bi].t > t || t - path[bi].t > tol) continue;
    const entry = path[bi].c, longShare = tk.get(t) ?? 0.5, i0 = bsearch(bars, t, true);
    for (const [L, w] of lev) {
      if (L < inp.minLev) continue;
      levs.push({ p: entry * (1 - 1 / L), w: dOi * longShare * w, long: true, t0: t, t1: null, i0, i1: n }); pj0.push(bi + 1);
      levs.push({ p: entry * (1 + 1 / L), w: dOi * (1 - longShare) * w, long: false, t0: t, t1: null, i0, i1: n }); pj0.push(bi + 1);
    }
  }
  // un livello sparisce quando il prezzo lo raggiunge (le posizioni vengono liquidate)
  const lo = Float64Array.from(path, b => b.l), hi = Float64Array.from(path, b => b.h), B = 64, nb = Math.ceil(m / B);
  const bMin = new Float64Array(nb).fill(Infinity), bMax = new Float64Array(nb).fill(-Infinity);
  for (let i = 0; i < m; i++) { const k = (i / B) | 0; if (lo[i] < bMin[k]) bMin[k] = lo[i]; if (hi[i] > bMax[k]) bMax[k] = hi[i]; }
  levs.forEach((L, q) => {
    const j = firstTouch(lo, hi, bMin, bMax, B, pj0[q], L.p, L.long);
    if (j >= 0) { L.t1 = path[j].t; L.i1 = bsearch(bars, L.t1, false); }
  });
  liqMemo.set(oi, { key, levs });
  return levs;
}

/** Livelli ancora attivi raggruppati per fascia di prezzo (per tabella ed etichette). */
function liqActive(levs: LiqLev[], row: number, round = false) {
  const m = new Map<number, number>();
  for (const L of levs) if (L.t1 === null) { const r = round ? Math.round(L.p / row) : Math.floor(L.p / row); m.set(r, (m.get(r) || 0) + L.w); }
  return m;
}

/** Immagine della mappa (una cella per candela e fascia di prezzo), ricostruita solo quando cambiano vista o dati. */
const liqImg = new WeakMap<object, { key: string; cv: HTMLCanvasElement; binLo: number; binHi: number; row: number }>();
function heatRGB(q: number, alpha = 0.55): [number, number, number, number] {
  const t = Math.min(1, Math.max(0, q));
  const stops = [[38, 20, 90], [214, 40, 120], [255, 159, 28], [255, 240, 160]];
  const seg = Math.min(2, Math.floor(t * 3)), f = t * 3 - seg, a = stops[seg], b = stops[seg + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, Math.round(255 * alpha * t)];
}
const HEAT_LUT = Array.from({ length: 256 }, (_, i) => heatRGB(i / 255));

import { CTX_INDICATORS } from './indicators3';

export const EXTRA_INDICATORS: IndDef[] = [
  ...CTX_INDICATORS,
  // ============================================================ order flow avanzato
  {
    id: 'tpo', name: 'Market profile (TPO) per sessione', short: 'TPO', cat: 'Volume e order flow', pane: 'main', drawBehind: true,
    desc: 'Profilo a lettere ogni 30 minuti per sessione Asia, Londra e New York (o giornaliero): POC, value area 70%, initial balance e single print.',
    inputs: [sel('mode', 'Sessioni', 'Asia / Londra / New York', ['Asia / Londra / New York', 'Giornaliero (22 UTC)']), num('row', 'Dimensione riga (0 = auto)', 0, 0, 1000, 0.1), num('period', 'Periodo TPO (minuti)', 30, 5, 240, 5, 'int'), bool('letters', 'Lettere', true),
      { key: 'cVa', label: 'Value area', type: 'color', def: '#3FA9F5', group: 'Colori' }, { key: 'cPoc', label: 'POC', type: 'color', def: '#FF9F1C', group: 'Colori' }],
    compute: ({ bars, chart, inp, tfMs }) => {
      const per = Math.max(inp.period * 60_000, tfMs);
      const row = inp.row > 0 ? inp.row : Math.max(chart.sym?.tick || 0.01, chart.autoRow() * 2);
      const out: any[] = [];
      let cur: any = null;
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i], sk = sessionKey(b.t, inp.mode);
        if (!cur || cur.key !== sk.key) { cur = { key: sk.key, name: sk.name, i0: i, i1: i, t0: b.t, rows: new Map<number, number[]>(), ibHi: -Infinity, ibLo: Infinity }; out.push(cur); }
        cur.i1 = i;
        const p = Math.floor((b.t - cur.t0) / per);
        if (p < 2) { cur.ibHi = Math.max(cur.ibHi, b.h); cur.ibLo = Math.min(cur.ibLo, b.l); }
        for (let r = Math.floor(b.l / row + 1e-7); r <= Math.floor(b.h / row + 1e-7); r++) {
          let arr = cur.rows.get(r); if (!arr) { arr = []; cur.rows.set(r, arr); }
          if (arr[arr.length - 1] !== p) arr.push(p);
        }
      }
      for (const s of out) {
        const rs = [...s.rows.entries()].sort((a: any, b: any) => a[0] - b[0]) as [number, number[]][];
        if (!rs.length) continue;
        let tot = 0, pi = 0; rs.forEach(([, a], k) => { tot += a.length; if (a.length > rs[pi][1].length) pi = k; });
        let lo = pi, hi = pi, acc = rs[pi][1].length;
        while (acc < tot * 0.7 && (lo > 0 || hi < rs.length - 1)) {
          const A = lo > 0 ? rs[lo - 1][1].length : -1, B = hi < rs.length - 1 ? rs[hi + 1][1].length : -1;
          if (A >= B) { lo--; acc += A; } else { hi++; acc += B; }
        }
        s.list = rs; s.poc = (rs[pi][0] + 0.5) * row; s.vah = (rs[hi][0] + 1) * row; s.val = rs[lo][0] * row; s.row = row;
        s.maxN = Math.max(...rs.map(([, a]) => a.length));
      }
      return { s: {}, plots: [], extra: out };
    },
    draw: (d, out, inp) => {
      const g = d.g, th = d.theme, letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
      for (const s of out.extra) {
        if (!s.list || s.i1 < d.from || s.i0 > d.to) continue;
        const x0 = d.x(s.i0) - d.bs / 2, x1 = d.x(s.i1) + d.bs / 2, span = Math.max(8, x1 - x0);
        const bw = Math.max(1, Math.min(12, (span * 0.9) / Math.max(1, s.maxN)));
        const rh = Math.abs(d.y(0) - d.y(s.row));
        g.font = `600 ${Math.max(7, Math.min(10, Math.floor(rh) - 1))}px "JetBrains Mono", monospace`; g.textAlign = 'center'; g.textBaseline = 'middle';
        for (const [r, ps] of s.list as [number, number[]][]) {
          const pTop = (r + 1) * s.row, yT = d.y(pTop), yB = d.y(r * s.row), hh = Math.max(1, yB - yT - (rh > 4 ? 1 : 0));
          const inVA = pTop <= s.vah + 1e-9 && r * s.row >= s.val - 1e-9, single = ps.length === 1;
          ps.forEach((p, k) => {
            const x = x0 + k * bw, col = single ? th.warn : inVA ? (inp.cVa || th.palette[0]) : th.text3;
            g.fillStyle = hexA(col, inVA ? 0.32 : 0.14); g.fillRect(x, yT, bw - (bw > 3 ? 1 : 0), hh);
            if (inp.letters && bw >= 8 && rh >= 9) { g.fillStyle = hexA(th.text, 0.75); g.fillText(letters[p % letters.length], x + bw / 2, yT + hh / 2); }
          });
        }
        g.strokeStyle = inp.cPoc || th.warn; g.lineWidth = 1.5; let y = Math.round(d.y(s.poc)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
        g.strokeStyle = hexA(th.text2, 0.6); g.lineWidth = 1; g.setLineDash([3, 3]);
        for (const v of [s.vah, s.val]) { y = Math.round(d.y(v)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); }
        g.setLineDash([]);
        if (isFinite(s.ibHi)) { g.fillStyle = hexA(th.accent, 0.8); g.fillRect(x0 - 3, d.y(s.ibHi), 2, d.y(s.ibLo) - d.y(s.ibHi)); }
        if (s.name && span > 50) label(g, s.name, x0 + 2, d.y(s.vah) - 3, hexA(th.text2, 0.9));
      }
    },
    table: (out, _inp, chart) => {
      const ss = (out.extra as any[]).filter(x => x.list); if (!ss.length) return null;
      const L = ss[ss.length - 1], P = ss[ss.length - 2], th = chart.theme, singles = L.list.filter(([, a]: any) => a.length === 1).length;
      const r = (s: any): Cell[] => [{ t: s.name || 'Sessione', b: true }, fnum(s.poc, 1), fnum(s.vah, 1), fnum(s.val, 1), isFinite(s.ibHi) ? fnum(s.ibHi - s.ibLo, 1) : '—'];
      return { title: 'Market profile', color: th.warn, head: ['', 'POC', 'VAH', 'VAL', 'IB'], rows: [r(L), ...(P ? [r(P)] : [])], foot: `${singles} single print nella sessione in corso` };
    },
  },
  {
    id: 'compvp', name: 'Volume profile composito multi-giorno (HVN e LVN)', short: 'VP comp.', cat: 'Volume e order flow', pane: 'main', drawBehind: true,
    desc: 'Profilo dei volumi degli ultimi N giorni con nodi ad alto volume (HVN, dove il prezzo si ferma) e a basso volume (LVN, dove il prezzo scorre).',
    inputs: [num('days', 'Giorni', 5, 1, 60, 1, 'int'), num('width', 'Larghezza %', 22, 5, 60, 1, 'int'), num('row', 'Dimensione riga (0 = auto)', 0, 0, 1000, 0.1), bool('lines', 'Linee HVN/LVN su tutto il grafico', true),
      { key: 'color', label: 'Colore del profilo', type: 'color', def: '#3FA9F5', group: 'Colori' }, { key: 'cPoc', label: 'POC', type: 'color', def: '#FF9F1C', group: 'Colori' }, { key: 'cLvn', label: 'LVN', type: 'color', def: '#FF6FB5', group: 'Colori' }],
    compute: ({ bars, chart, inp }) => {
      if (!bars.length) return { s: {}, plots: [], extra: null };
      const tEnd = bars[bars.length - 1].t, t0 = tEnd - inp.days * DAY;
      let i0 = bars.findIndex(b => b.t >= t0); if (i0 < 0) i0 = 0;
      const pr = chart.profile(i0, bars.length - 1, inp.row || Math.max(chart.sym?.tick || 0.01, chart.autoRow()));
      if (!pr) return { s: {}, plots: [], extra: null };
      return { s: {}, plots: [], extra: { pr, i0, ...nodes(pr.rows) } };
    },
    draw: (d, out, inp) => {
      const e = out.extra; if (!e) return;
      const g = d.g, th = d.theme, pr = e.pr, maxV = Math.max(...pr.rows.map((r: any) => r.v)), W = (d.plotW * inp.width) / 100;
      for (const r of pr.rows) {
        const yA = d.y(r.p + pr.step / 2), yB = d.y(r.p - pr.step / 2), hh = Math.max(1, yB - yA - (yB - yA > 3 ? 1 : 0));
        const inVA = r.p >= pr.val && r.p <= pr.vah, w = (r.v / maxV) * W;
        g.fillStyle = hexA(inp.color || th.palette[0], inVA ? 0.34 : 0.15); g.fillRect(d.plotW - w, yA, w, hh);
      }
      const line = (p: number, col: string, dash: number[], txt: string, full: boolean) => {
        const y = Math.round(d.y(p)) + 0.5; g.strokeStyle = col; g.setLineDash(dash); g.lineWidth = 1;
        g.beginPath(); g.moveTo(full ? 0 : d.plotW - W, y); g.lineTo(d.plotW, y); g.stroke(); g.setLineDash([]);
        label(g, txt, d.plotW - W - 4, y - 1, col, 'right');
      };
      for (const p of e.hvn) line(p, hexA(inp.color || th.palette[0], 0.75), [], 'HVN', inp.lines);
      for (const p of e.lvn) line(p, hexA(inp.cLvn || th.palette[4], 0.75), [5, 4], 'LVN', inp.lines);
      line(pr.poc, inp.cPoc || th.warn, [], 'POC ' + inp.days + 'g', true);
      if (d.x(e.i0) > 0) { const x = Math.round(d.x(e.i0)) + 0.5; g.strokeStyle = hexA(th.text3, 0.5); g.setLineDash([2, 4]); g.beginPath(); g.moveTo(x, d.top); g.lineTo(x, d.top + d.height); g.stroke(); g.setLineDash([]); }
    },
    table: (out, inp, chart) => {
      const e = out.extra; if (!e) return null;
      const th = chart.theme, last = chart.bars[chart.bars.length - 1]?.c ?? NaN;
      const up = (arr: number[]) => arr.filter(p => p > last).sort((a, b) => a - b)[0], dn = (arr: number[]) => arr.filter(p => p < last).sort((a, b) => b - a)[0];
      const d = (p: number | undefined): Cell => (p === undefined ? '—' : { t: `${fnum(p, 1)} (${p >= last ? '+' : '−'}${fnum(Math.abs(p - last), 1)})`, c: p >= last ? th.up : th.down });
      return { title: `Volume profile ${inp.days}g`, color: th.palette[0], rows: [['POC', { t: fnum(e.pr.poc, 1), b: true }], ['Value area', `${fnum(e.pr.val, 1)} – ${fnum(e.pr.vah, 1)}`], ['HVN sopra', d(up(e.hvn))], ['HVN sotto', d(dn(e.hvn))], ['LVN sopra', d(up(e.lvn))], ['LVN sotto', d(dn(e.lvn))]] };
    },
  },
  {
    id: 'abszones', name: 'ABS Zones: assorbimento su CVD 1m (multi-metodo)', short: 'ABS 1m', cat: 'Volume e order flow', pane: 'main',
    desc: 'Analisi sempre sul minuto, visibile su ogni timeframe: divergenze prezzo/CVD, volume assorbito ed esaurimento del delta. Zone attive finché il prezzo non chiude oltre; triangoli = ritorno nella zona e rifiuto.',
    inputs: [bool('div', 'Divergenze prezzo / CVD', true), bool('spike', 'Volume alto assorbito', true), bool('exh', 'Esaurimento del delta', true),
      num('sens', 'Sensibilità (0,5 – 2)', 1, 0.5, 2, 0.1), num('minScore', 'Punteggio minimo', 50, 0, 100, 5, 'int'), bool('past', 'Mostra zone passate (rotte)', true), bool('signals', 'Segnali di rifiuto', true)],
    compute: ({ bars, chart, inp, tfMs }): Out => {
      const sym = chart.sym; if (!sym) return { s: {}, plots: [] };
      const cut = chart.replayT ?? Infinity;
      const m1 = tfMs === 60_000 ? bars : (data.ctxBars(sym.key, 60, 5000) || []).filter(b => b.t < cut);
      const zones = absZones(m1, inp).filter(z => z.score >= inp.minScore);
      // serie per gli alert: +1 segnale rialzista, -1 ribassista, sulla barra del grafico
      const sig = T.make(bars.length, 0);
      const idxOf = (t: number) => { let lo = 0, hi = bars.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].t <= t) lo = m; else hi = m - 1; } return lo; };
      for (const z of zones) for (const t of z.sig) if (bars.length && t >= bars[0].t) sig[idxOf(t)] = z.bull ? 1 : -1;
      return { s: { sig }, plots: [{ key: 'sig', label: 'Segnale', kind: 'none' as any, color: '#888', legend: false, scale: false }], extra: zones };
    },
    draw: (d, out, inp) => {
      const g = d.g, c = d.chart, th = d.theme;
      for (const z of out.extra as Zone[]) {
        if (z.end !== null && !inp.past) continue;
        const x0 = c.xt(z.t) - d.bs / 2, x1 = z.end === null ? d.plotW : c.xt(z.end);
        if (x1 < 0 || x0 > d.plotW) continue;
        const col = z.bull ? th.up : th.down, y0 = d.y(z.top), y1 = d.y(z.bot), live = z.end === null;
        g.fillStyle = hexA(col, live ? 0.16 : 0.05); g.fillRect(x0, y0, x1 - x0, Math.max(2, y1 - y0));
        g.strokeStyle = hexA(col, live ? 0.75 : 0.22); g.lineWidth = 1; g.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, x1 - x0, Math.max(2, y1 - y0));
        if (live) label(g, `ABS ${z.score} · ${z.how.join(' + ')}${z.tests ? ' · ' + z.tests + ' test' : ''}`, x0 + 2, y0 - 2, col);
        if (inp.signals) for (const t of z.sig) {
          const x = c.xt(t); if (x < 0 || x > d.plotW) continue;
          const y = z.bull ? d.y(z.bot) + 12 : d.y(z.top) - 12;
          g.fillStyle = col; g.beginPath();
          if (z.bull) { g.moveTo(x, y - 6); g.lineTo(x - 5, y + 3); g.lineTo(x + 5, y + 3); } else { g.moveTo(x, y + 6); g.lineTo(x - 5, y - 3); g.lineTo(x + 5, y - 3); }
          g.fill();
        }
      }
    },
    table: (out, _inp, chart) => {
      const zs = (out.extra as Zone[]).filter(z => z.end === null).slice(-6).reverse(); const th = chart.theme;
      if (!zs.length) return { title: 'ABS Zones attive', color: th.palette[0], rows: [[{ t: 'Nessuna zona attiva', dim: true }]] };
      return { title: 'ABS Zones attive', color: th.palette[0], head: ['Lato', 'Zona', 'Punti', 'Test', 'Da'], rows: zs.map(z => [{ t: z.bull ? 'Supporto' : 'Resistenza', c: z.bull ? th.up : th.down, b: true }, `${fnum(z.bot, 1)} – ${fnum(z.top, 1)}`, { t: String(z.score), bar: z.score / 100, barColor: z.bull ? 'rgba(43,217,159,.25)' : 'rgba(255,92,108,.25)' }, String(z.tests), countdown(Date.now() - z.t)]) };
    },
  },
  {
    id: 'imbstack', name: 'Imbalance impilate (stacked imbalance)', short: 'Stacked', cat: 'Volume e order flow', pane: 'main', needsTrades: true,
    desc: 'Dal footprint: almeno N livelli consecutivi con squilibrio diagonale ≥ rapporto. Le zone restano attive finché il prezzo non le attraversa.',
    inputs: [num('ratio', 'Rapporto squilibrio', 3, 1.5, 10, 0.5), num('stack', 'Livelli consecutivi', 3, 2, 10, 1, 'int'), num('row', 'Dimensione riga (0 = auto)', 0, 0, 1000, 0.05), bool('past', 'Mostra zone superate', false)],
    compute: ({ bars, chart, inp }) => {
      const row = inp.row || chart.autoRow(), zones: any[] = [];
      for (let i = Math.max(0, bars.length - 600); i < bars.length; i++) {
        const fp = chart.footprint(i, row); if (!fp) continue;
        const rs = [...fp.rows.keys()].sort((a: number, b: number) => a - b);
        for (const side of [1, -1]) {
          let run: number[] = [];
          const flush = () => {
            if (run.length >= inp.stack) zones.push({ i, buy: side > 0, bot: run[0] * row, top: (run[run.length - 1] + 1) * row, n: run.length, end: -1 });
            run = [];
          };
          for (const r of rs) {
            const e = fp.rows.get(r)!;
            let imb = false;
            if (side > 0) { const below = fp.rows.get(r - 1); imb = e[1] > 0 && e[1] >= inp.ratio * Math.max(below ? below[0] : 0, 1e-9) && !!below; }
            else { const above = fp.rows.get(r + 1); imb = e[0] > 0 && e[0] >= inp.ratio * Math.max(above ? above[1] : 0, 1e-9) && !!above; }
            if (imb && (!run.length || run[run.length - 1] === r - 1)) run.push(r);
            else { flush(); if (imb) run.push(r); }
          }
          flush();
        }
      }
      for (const z of zones) for (let k = z.i + 1; k < bars.length; k++) if (z.buy ? bars[k].l < z.bot : bars[k].h > z.top) { z.end = k; break; }
      return { s: {}, plots: [], extra: zones };
    },
    draw: (d, out, inp) => {
      const g = d.g, th = d.theme;
      for (const z of out.extra) {
        if (z.end !== -1 && !inp.past) continue;
        const x0 = d.x(z.i) - d.bs / 2, x1 = z.end === -1 ? d.plotW : d.x(z.end);
        if (x1 < 0 || x0 > d.plotW) continue;
        const col = z.buy ? th.up : th.down;
        g.fillStyle = hexA(col, z.end === -1 ? 0.2 : 0.06); g.fillRect(x0, d.y(z.top), x1 - x0, d.y(z.bot) - d.y(z.top));
        if (z.end === -1) label(g, `${z.n}× ${z.buy ? 'buy' : 'sell'} imb`, x0 + 2, d.y(z.top) - 1, col);
      }
    },
    table: (out, _inp, chart) => {
      const zs = (out.extra as any[]).filter(z => z.end === -1), th = chart.theme, last = chart.bars[chart.bars.length - 1]?.c ?? NaN;
      const up = zs.filter(z => !z.buy && z.bot > last).sort((a, b) => a.bot - b.bot)[0], dn = zs.filter(z => z.buy && z.top < last).sort((a, b) => b.top - a.top)[0];
      return { title: 'Imbalance impilate', color: th.palette[3], rows: [['Zone attive', `${zs.filter(z => z.buy).length} buy · ${zs.filter(z => !z.buy).length} sell`], ['Sell più vicina sopra', up ? { t: `${fnum(up.bot, 1)} – ${fnum(up.top, 1)}`, c: th.down } : '—'], ['Buy più vicina sotto', dn ? { t: `${fnum(dn.bot, 1)} – ${fnum(dn.top, 1)}`, c: th.up } : '—']] };
    },
  },
  {
    id: 'walls', name: 'Muri di liquidità nel book', short: 'Muri', cat: 'Volume e order flow', pane: 'main', needsBook: true,
    desc: 'Livelli del book con quantità molto sopra la mediana che restano esposti per un po\'. Linea piena = muro ancora presente; tratteggiata = ritirato o consumato.',
    inputs: [num('mult', 'Quantità ≥ mediana ×', 6, 2, 50, 0.5), num('secs', 'Presente da almeno (s)', 20, 1, 600, 1, 'int'), bool('gone', 'Mostra muri spariti', true)],
    compute: ({ chart, inp }) => {
      const snaps = chart.bookSnaps as { t: number; bids: [number, number][]; asks: [number, number][] }[];
      const shift = chart.sym?.book ? 0 : chart.basis || 0, row = chart.sym?.tick ? Math.max(chart.sym.tick, chart.autoRow() / 2) : 0.1;
      type Wall = { p: number; bid: boolean; t0: number; t1: number; q: number };
      const cur = new Map<string, Wall>(), all: Wall[] = [];
      for (const s of snaps) {
        const qs = s.bids.concat(s.asks).map(x => x[1]).sort((a, b) => a - b), med = qs[Math.floor(qs.length / 2)] || 0;
        if (!(med > 0)) continue;
        for (const [side, lv] of [[true, s.bids], [false, s.asks]] as [boolean, [number, number][]][]) {
          for (const [p, q] of lv) {
            if (q < inp.mult * med) continue;
            const r = Math.round((p + shift) / row), k = `${side ? 'b' : 'a'}${r}`, w = cur.get(k);
            if (w && s.t - w.t1 < 5000) { w.t1 = s.t; w.q = Math.max(w.q, q); continue; }
            const nw = { p: r * row, bid: side, t0: s.t, t1: s.t, q };
            cur.set(k, nw); all.push(nw);
          }
        }
      }
      const last = snaps.length ? snaps[snaps.length - 1].t : 0;
      const out = all.filter(w => w.t1 - w.t0 >= inp.secs * 1000).map(w => ({ ...w, live: last - w.t1 < 3000 }));
      return { s: {}, plots: [], extra: out };
    },
    draw: (d, out, inp) => {
      const g = d.g, c = d.chart, th = d.theme;
      for (const w of out.extra) {
        if (!w.live && !inp.gone) continue;
        const x0 = c.xt(w.t0), x1 = w.live ? d.plotW : c.xt(w.t1); if (x1 < 0 || x0 > d.plotW) continue;
        const col = w.bid ? th.up : th.down, y = Math.round(d.y(w.p)) + 0.5;
        g.strokeStyle = hexA(col, w.live ? 0.95 : 0.4); g.lineWidth = w.live ? 2 : 1; g.setLineDash(w.live ? [] : [4, 3]);
        g.beginPath(); g.moveTo(Math.max(0, x0), y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]);
        if (w.live) label(g, fmtVol(w.q), d.plotW - 4, y - 2, col, 'right');
      }
    },
    table: (out, _inp, chart) => {
      const ws = (out.extra as any[]).filter(w => w.live).sort((a, b) => b.q - a.q).slice(0, 6), th = chart.theme;
      if (!ws.length) return { title: 'Muri nel book', color: th.palette[0], rows: [[{ t: 'Nessun muro attivo', dim: true }]] };
      return { title: 'Muri nel book', color: th.palette[0], head: ['Lato', 'Prezzo', 'Quantità', 'Da'], rows: ws.map(w => [{ t: w.bid ? 'Bid' : 'Ask', c: w.bid ? th.up : th.down, b: true }, fnum(w.p, 2), big(w.q), countdown(w.t1 - w.t0)]) };
    },
  },
  {
    id: 'liqs', name: 'Liquidazioni dei perpetual (reali)', short: 'Liquidazioni', cat: 'Liquidazioni', pane: 'main', needsLiq: true, panel: 'liq',
    desc: 'Ogni liquidazione forzata sui perpetual XAUUSDT di Binance e Bybit, proiettata sul grafico spot. Rosso = long liquidati, verde = short liquidati. A destra il profilo per prezzo.',
    inputs: [num('min', 'Quantità minima', 0, 0, 1e6, 0.1), bool('profile', 'Profilo per prezzo a destra', true)],
    compute: ({ chart, inp }) => ({ s: {}, plots: [], extra: (chart.liqs as [number, number, number, number][]).filter(l => l[2] >= inp.min && l[0] < (chart.replayT ?? Infinity)) }),
    draw: (d, out, inp) => {
      const g = d.g, c = d.chart, th = d.theme, t0 = c.tIdx(d.from - 1), t1 = c.tIdx(d.to + 1), list = out.extra as [number, number, number, number][];
      const vis = list.filter(l => l[0] >= t0 && l[0] <= t1); if (!vis.length) return;
      const maxQ = Math.max(...vis.map(l => l[2]));
      for (const [t, p, q, s] of vis) {
        const r = Math.max(2, Math.min(18, Math.sqrt(q / maxQ) * 18)), col = s < 0 ? th.down : th.up;
        g.fillStyle = hexA(col, 0.35); g.strokeStyle = col; g.lineWidth = 1;
        g.beginPath(); g.rect(c.xt(t) - r / 2, d.y(p) - r / 2, r, r); g.fill(); g.stroke();
      }
      if (inp.profile) {
        const row = c.autoRow() * 2, agg = new Map<number, [number, number]>();
        for (const [, p, q, s] of vis) { const r = Math.floor(p / row), e = agg.get(r) || [0, 0]; e[s < 0 ? 0 : 1] += q; agg.set(r, e); }
        const mx = Math.max(...[...agg.values()].map(e => e[0] + e[1])), W = d.plotW * 0.12;
        agg.forEach(([lq, sq], r) => {
          const yT = d.y((r + 1) * row), hh = Math.max(1, d.y(r * row) - yT - 1);
          g.fillStyle = hexA(th.down, 0.55); g.fillRect(d.plotW - (lq / mx) * W, yT, (lq / mx) * W, hh);
          g.fillStyle = hexA(th.up, 0.55); g.fillRect(d.plotW - ((lq + sq) / mx) * W, yT, (sq / mx) * W, hh);
        });
      }
    },
    table: (out, _inp, chart) => {
      const list = out.extra as [number, number, number, number][], th = chart.theme, now = Date.now();
      const row = (h: number): Cell[] => { const r = list.filter(l => l[0] > now - h * 3600_000); const lu = r.filter(l => l[3] < 0).reduce((a, l) => a + l[1] * l[2], 0), su = r.filter(l => l[3] > 0).reduce((a, l) => a + l[1] * l[2], 0); return [`${h}h`, { t: '$' + big(lu), c: th.down }, { t: '$' + big(su), c: th.up }, String(r.length)]; };
      const mx = list.reduce<[number, number, number, number] | null>((a, l) => (!a || l[1] * l[2] > a[1] * a[2] ? l : a), null);
      return { title: 'Liquidazioni', color: th.down, head: ['', 'Long', 'Short', 'Eventi'], rows: [row(1), row(4), row(24)], foot: mx ? `più grande: ${mx[3] < 0 ? 'long' : 'short'} $${big(mx[1] * mx[2])} a ${fnum(mx[1], 2)}` : undefined };
    },
  },
  {
    id: 'liqmap', name: 'Mappa stimata dei livelli di liquidazione', short: 'Liq map', cat: 'Liquidazioni', pane: 'main', drawBehind: true, panel: 'liq',
    desc: 'Stima dove si trovano le liquidazioni: ogni aumento di open interest apre posizioni al prezzo corrente, con leve 10×–100×. I livelli spariscono quando il prezzo li tocca. È una stima, non un dato della venue.',
    inputs: [sel('venue', 'Open interest da', 'binance', ['binance', 'bybit']), num('minLev', 'Leva minima considerata', 10, 2, 100, 1, 'int'), num('contrast', 'Contrasto', 1, 0.3, 3, 0.1)],
    compute: ({ bars, chart, inp, tfMs }) => {
      const dv = data.derivs(inp.venue, perpOf(chart), derivPeriod(tfMs)), cut = chart.replayT ?? Infinity;
      // 5 giorni di candele a 5 minuti come base, anche se il grafico ha meno storia caricata
      const px = chart.sym?.key ? data.ctxBars(chart.sym.key, 300, 1500) || [] : [];
      const oi = (dv?.oi || []) as [number, number][];
      return { s: {}, plots: [], extra: liqLevels(bars, tfMs, isFinite(cut) ? oi.filter(r => r[0] < cut) : oi, (dv?.taker || []) as any, inp, isFinite(cut) ? px.filter(b => b.t < cut) : px) };
    },
    draw: (d, out, inp) => {
      const g = d.g, c = d.chart, levs = out.extra as LiqLev[]; if (!levs.length) return;
      const bars = c.bars, n = bars.length, from = Math.max(0, d.from), to = Math.min(n - 1, d.to); if (to < from) return;
      // prezzi visibili nel riquadro (scala lineare: due punti bastano)
      const pA = 1000, pB = 2000, yA = d.y(pA), yB = d.y(pB), k = (yB - yA) / (pB - pA);
      const pTop = pA + (d.top - yA) / k, pBot = pA + (d.top + d.height - yA) / k;
      let row = Math.max(c.autoRow(), (c.sym?.tick || 0.01) * 5);
      const span = Math.abs(pTop - pBot); if (span / row > 360) row = span / 360;
      const binLo = Math.floor(Math.min(pTop, pBot) / row) - 1, binHi = Math.floor(Math.max(pTop, pBot) / row) + 1;
      const key = `${from}:${to}:${row}:${binLo}:${binHi}:${inp.contrast}:${n}`;
      let img = liqImg.get(levs);
      if (!img || img.key !== key) {
        const C = to - from + 1, R = binHi - binLo + 1, W = C + 1;
        const diff = new Float32Array(R * W);
        for (const L of levs) {
          const s0 = Math.max(L.i0, from), e0 = Math.min(L.i1, to + 1); if (s0 >= e0) continue;
          const r = Math.floor(L.p / row) - binLo; if (r < 0 || r >= R) continue;
          diff[r * W + (s0 - from)] += L.w; diff[r * W + (e0 - from)] -= L.w;
        }
        const val = new Float32Array(R * C); let nz = 0;
        for (let r = 0; r < R; r++) { let acc = 0; for (let x = 0; x < C; x++) { acc += diff[r * W + x]; const v = acc > 1e-9 ? acc : 0; val[r * C + x] = v; if (v) nz++; } }
        const vals = new Float32Array(nz); let q = 0; for (let i = 0; i < val.length; i++) if (val[i]) vals[q++] = val[i];
        vals.sort();
        const cap = (vals[Math.floor((nz - 1) * 0.97)] || 1) / inp.contrast;
        const cv = img?.cv || document.createElement('canvas'); cv.width = C; cv.height = R;
        const cg = cv.getContext('2d')!, id = cg.createImageData(C, R), px = id.data;
        for (let r = 0; r < R; r++) for (let x = 0; x < C; x++) {
          const v = val[r * C + x]; if (!v) continue;
          const qq = Math.min(1, v / cap); if (qq < 0.1) continue;
          const [R0, G0, B0, A0] = HEAT_LUT[Math.round(qq * 255)], o = ((R - 1 - r) * C + x) * 4;
          px[o] = R0; px[o + 1] = G0; px[o + 2] = B0; px[o + 3] = A0;
        }
        cg.putImageData(id, 0, 0);
        img = { key, cv, binLo, binHi, row }; liqImg.set(levs, img);
      }
      const x0 = d.x(from) - d.bs / 2, x1 = d.x(to) + d.bs / 2, yTop = d.y((img.binHi + 1) * img.row), yBot = d.y(img.binLo * img.row);
      const sm = g.imageSmoothingEnabled; g.imageSmoothingEnabled = false;
      g.drawImage(img.cv, x0, yTop, x1 - x0, yBot - yTop);
      g.imageSmoothingEnabled = sm;
      const top = [...liqActive(levs, row).entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      for (const [r, w] of top) { const y = d.y((r + 0.5) * row); if (y > d.top && y < d.top + d.height) label(g, `liq ${fmtVol(w)}`, d.plotW - 4, y - 2, d.theme.warn, 'right'); }
    },
    table: (out, _inp, chart) => {
      const levs = out.extra as LiqLev[], th = chart.theme, last = chart.bars[chart.bars.length - 1]?.c ?? NaN; if (!levs.length) return null;
      const row = Math.max(chart.autoRow(), (chart.sym?.tick || 0.01) * 5) * 2, act = liqActive(levs, row, true);
      const all = [...act.entries()].map(([r, w]) => ({ p: r * row, w }));
      const up = all.filter(x => x.p > last).sort((a, b) => b.w - a.w).slice(0, 3).sort((a, b) => b.p - a.p), dn = all.filter(x => x.p < last).sort((a, b) => b.w - a.w).slice(0, 3).sort((a, b) => b.p - a.p);
      const mx = Math.max(1, ...all.map(x => x.w));
      const f = (x: { p: number; w: number }, c: string): Cell[] => [{ t: fnum(x.p, 1), c }, (x.p >= last ? '+' : '−') + fnum(Math.abs(x.p - last), 1), { t: big(x.w), bar: x.w / mx, barColor: 'rgba(255,159,28,.3)' }];
      return { title: 'Cluster di liquidazione stimati', color: th.warn, head: ['Livello', 'Distanza', 'Peso'], rows: [...up.map(x => f(x, th.up)), [{ t: '— prezzo ' + fnum(last, 1), dim: true }, '', ''], ...dn.map(x => f(x, th.down))] };
    },
  },
];