/* Funzioni di analisi tecnica su Float64Array. NaN = valore non disponibile. */
import type { Bar } from '../types';

export type S = Float64Array;
const nan = () => NaN;
export const make = (n: number, v = NaN) => new Float64Array(n).fill(v);

export function src(bars: Bar[], kind: string): S {
  const n = bars.length, o = make(n);
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    o[i] = kind === 'open' ? b.o : kind === 'high' ? b.h : kind === 'low' ? b.l
      : kind === 'hl2' ? (b.h + b.l) / 2 : kind === 'hlc3' ? (b.h + b.l + b.c) / 3 : kind === 'ohlc4' ? (b.o + b.h + b.l + b.c) / 4 : b.c;
  }
  return o;
}
export const vol = (b: Bar) => (b.fv !== undefined ? b.fv : b.v) || 0;
export const buyVol = (b: Bar): number | undefined => (b.fbv !== undefined ? b.fbv : b.bv);
export const delta = (b: Bar): number => { const bv = buyVol(b); return bv === undefined ? NaN : 2 * bv - vol(b); };

export function sma(x: S, p: number): S {
  const n = x.length, o = make(n); let s = 0, c = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i]; if (!isNaN(v)) { s += v; c++; }
    if (i >= p) { const w = x[i - p]; if (!isNaN(w)) { s -= w; c--; } }
    if (i >= p - 1 && c === p) o[i] = s / p;
  }
  return o;
}
export function ema(x: S, p: number): S {
  const n = x.length, o = make(n), k = 2 / (p + 1); let prev = NaN, seed = 0, c = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i]; if (isNaN(v)) { o[i] = prev; continue; }
    if (isNaN(prev)) { seed += v; c++; if (c === p) { prev = seed / p; o[i] = prev; } continue; }
    prev = v * k + prev * (1 - k); o[i] = prev;
  }
  return o;
}
export function rma(x: S, p: number): S {
  const n = x.length, o = make(n); let prev = NaN, seed = 0, c = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i]; if (isNaN(v)) { o[i] = prev; continue; }
    if (isNaN(prev)) { seed += v; c++; if (c === p) { prev = seed / p; o[i] = prev; } continue; }
    prev = (prev * (p - 1) + v) / p; o[i] = prev;
  }
  return o;
}
export function wma(x: S, p: number): S {
  const n = x.length, o = make(n), den = (p * (p + 1)) / 2;
  for (let i = p - 1; i < n; i++) {
    let s = 0, bad = false;
    for (let j = 0; j < p; j++) { const v = x[i - j]; if (isNaN(v)) { bad = true; break; } s += v * (p - j); }
    if (!bad) o[i] = s / den;
  }
  return o;
}
export function hma(x: S, p: number): S {
  const a = wma(x, Math.max(1, Math.round(p / 2))), b = wma(x, p), d = make(x.length);
  for (let i = 0; i < x.length; i++) d[i] = 2 * a[i] - b[i];
  return wma(d, Math.max(1, Math.round(Math.sqrt(p))));
}
export function vwma(bars: Bar[], x: S, p: number): S {
  const n = x.length, o = make(n);
  for (let i = p - 1; i < n; i++) {
    let s = 0, w = 0;
    for (let j = i - p + 1; j <= i; j++) { const v = vol(bars[j]); s += x[j] * v; w += v; }
    o[i] = w > 0 ? s / w : x[i];
  }
  return o;
}
export function ma(kind: string, x: S, p: number, bars?: Bar[]): S {
  switch (kind) {
    case 'EMA': return ema(x, p); case 'WMA': return wma(x, p); case 'HMA': return hma(x, p);
    case 'RMA': return rma(x, p); case 'VWMA': return bars ? vwma(bars, x, p) : sma(x, p);
    case 'DEMA': { const e = ema(x, p), e2 = ema(e, p); return e.map((v, i) => 2 * v - e2[i]) as S; }
    case 'TEMA': { const e = ema(x, p), e2 = ema(e, p), e3 = ema(e2, p); return e.map((v, i) => 3 * v - 3 * e2[i] + e3[i]) as S; }
    default: return sma(x, p);
  }
}
export function stdev(x: S, p: number): S {
  const n = x.length, o = make(n);
  for (let i = p - 1; i < n; i++) {
    let s = 0, s2 = 0;
    for (let j = i - p + 1; j <= i; j++) { s += x[j]; s2 += x[j] * x[j]; }
    const m = s / p; o[i] = Math.sqrt(Math.max(0, s2 / p - m * m));
  }
  return o;
}
export function highest(x: S, p: number): S {
  const n = x.length, o = make(n);
  for (let i = p - 1; i < n; i++) { let m = -Infinity; for (let j = i - p + 1; j <= i; j++) if (x[j] > m) m = x[j]; o[i] = m; }
  return o;
}
export function lowest(x: S, p: number): S {
  const n = x.length, o = make(n);
  for (let i = p - 1; i < n; i++) { let m = Infinity; for (let j = i - p + 1; j <= i; j++) if (x[j] < m) m = x[j]; o[i] = m; }
  return o;
}
export function tr(bars: Bar[]): S {
  const o = make(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], pc = i ? bars[i - 1].c : b.c;
    o[i] = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
  }
  return o;
}
export const atr = (bars: Bar[], p: number) => rma(tr(bars), p);
export function rsi(x: S, p: number): S {
  const n = x.length, up = make(n), dn = make(n);
  for (let i = 1; i < n; i++) { const d = x[i] - x[i - 1]; up[i] = Math.max(d, 0); dn[i] = Math.max(-d, 0); }
  const ru = rma(up, p), rd = rma(dn, p), o = make(n);
  for (let i = 0; i < n; i++) o[i] = rd[i] === 0 ? 100 : ru[i] === 0 ? 0 : 100 - 100 / (1 + ru[i] / rd[i]);
  return o;
}
export function stoch(bars: Bar[], k: number, ks: number, d: number) {
  const h = highest(src(bars, 'high'), k), l = lowest(src(bars, 'low'), k), c = src(bars, 'close'), raw = make(bars.length);
  for (let i = 0; i < bars.length; i++) raw[i] = h[i] === l[i] ? 50 : (100 * (c[i] - l[i])) / (h[i] - l[i]);
  const K = sma(raw, ks); return { k: K, d: sma(K, d) };
}
export function cci(bars: Bar[], p: number): S {
  const x = src(bars, 'hlc3'), m = sma(x, p), o = make(x.length);
  for (let i = p - 1; i < x.length; i++) {
    let md = 0; for (let j = i - p + 1; j <= i; j++) md += Math.abs(x[j] - m[i]); md /= p;
    o[i] = md === 0 ? 0 : (x[i] - m[i]) / (0.015 * md);
  }
  return o;
}
export function dmi(bars: Bar[], p: number, smooth: number) {
  const n = bars.length, pdm = make(n, 0), mdm = make(n, 0);
  for (let i = 1; i < n; i++) {
    const up = bars[i].h - bars[i - 1].h, dn = bars[i - 1].l - bars[i].l;
    pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0;
  }
  const t = rma(tr(bars), p), pp = rma(pdm, p), mm = rma(mdm, p), plus = make(n), minus = make(n), dx = make(n);
  for (let i = 0; i < n; i++) {
    plus[i] = (100 * pp[i]) / t[i]; minus[i] = (100 * mm[i]) / t[i];
    const s = plus[i] + minus[i]; dx[i] = s === 0 ? 0 : (100 * Math.abs(plus[i] - minus[i])) / s;
  }
  return { plus, minus, adx: rma(dx, smooth) };
}
export function vwapSession(bars: Bar[], anchorMs = 86400000, bands: number[] = []) {
  const n = bars.length, v = make(n), out: S[] = bands.map(() => make(n)), outL: S[] = bands.map(() => make(n));
  let pv = 0, vv = 0, p2v = 0, sess = -1;
  for (let i = 0; i < n; i++) {
    const b = bars[i], s = Math.floor(b.t / anchorMs);
    if (s !== sess) { sess = s; pv = 0; vv = 0; p2v = 0; }
    const tp = (b.h + b.l + b.c) / 3, w = Math.max(vol(b), 1e-9);
    pv += tp * w; vv += w; p2v += tp * tp * w;
    v[i] = pv / vv;
    const sd = Math.sqrt(Math.max(0, p2v / vv - v[i] * v[i]));
    bands.forEach((k, j) => { out[j][i] = v[i] + k * sd; outL[j][i] = v[i] - k * sd; });
  }
  return { vwap: v, up: out, dn: outL };
}
export function vwapFrom(bars: Bar[], startIdx: number): S {
  const o = make(bars.length); let pv = 0, vv = 0;
  for (let i = Math.max(0, startIdx); i < bars.length; i++) {
    const b = bars[i], w = Math.max(vol(b), 1e-9); pv += ((b.h + b.l + b.c) / 3) * w; vv += w; o[i] = pv / vv;
  }
  return o;
}
export function supertrend(bars: Bar[], p: number, mult: number) {
  const n = bars.length, a = atr(bars, p), line = make(n), dir = make(n);
  let up = NaN, dn = NaN, d = 1;
  for (let i = 0; i < n; i++) {
    const b = bars[i], hl2 = (b.h + b.l) / 2;
    if (isNaN(a[i])) continue;
    let nu = hl2 - mult * a[i], nd = hl2 + mult * a[i];
    const pc = i ? bars[i - 1].c : b.c;
    if (!isNaN(up) && pc > up) nu = Math.max(nu, up);
    if (!isNaN(dn) && pc < dn) nd = Math.min(nd, dn);
    if (d === 1 && b.c < nu) d = -1; else if (d === -1 && b.c > nd) d = 1;
    up = nu; dn = nd; dir[i] = d; line[i] = d === 1 ? up : dn;
  }
  return { line, dir };
}
export function psar(bars: Bar[], start: number, inc: number, max: number): S {
  const n = bars.length, o = make(n); if (n < 2) return o;
  let long = bars[1].c >= bars[0].c, af = start, ep = long ? bars[0].h : bars[0].l, sar = long ? bars[0].l : bars[0].h;
  for (let i = 1; i < n; i++) {
    const b = bars[i];
    sar = sar + af * (ep - sar);
    if (long) {
      sar = Math.min(sar, bars[i - 1].l, i > 1 ? bars[i - 2].l : bars[i - 1].l);
      if (b.l < sar) { long = false; sar = ep; ep = b.l; af = start; }
      else if (b.h > ep) { ep = b.h; af = Math.min(max, af + inc); }
    } else {
      sar = Math.max(sar, bars[i - 1].h, i > 1 ? bars[i - 2].h : bars[i - 1].h);
      if (b.h > sar) { long = true; sar = ep; ep = b.h; af = start; }
      else if (b.l < ep) { ep = b.l; af = Math.min(max, af + inc); }
    }
    o[i] = sar;
  }
  return o;
}
export function macd(x: S, f: number, s: number, sig: number) {
  const a = ema(x, f), b = ema(x, s), m = make(x.length);
  for (let i = 0; i < x.length; i++) m[i] = a[i] - b[i];
  const sg = ema(m, sig), h = make(x.length);
  for (let i = 0; i < x.length; i++) h[i] = m[i] - sg[i];
  return { macd: m, signal: sg, hist: h };
}
export function obv(bars: Bar[]): S {
  const o = make(bars.length); let s = 0;
  for (let i = 0; i < bars.length; i++) { if (i) s += bars[i].c > bars[i - 1].c ? vol(bars[i]) : bars[i].c < bars[i - 1].c ? -vol(bars[i]) : 0; o[i] = s; }
  return o;
}
export function mfi(bars: Bar[], p: number): S {
  const n = bars.length, o = make(n), tp = src(bars, 'hlc3');
  for (let i = p; i < n; i++) {
    let pos = 0, neg = 0;
    for (let j = i - p + 1; j <= i; j++) { const f = tp[j] * vol(bars[j]); if (tp[j] > tp[j - 1]) pos += f; else if (tp[j] < tp[j - 1]) neg += f; }
    o[i] = neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
  }
  return o;
}
export function willr(bars: Bar[], p: number): S {
  const h = highest(src(bars, 'high'), p), l = lowest(src(bars, 'low'), p), o = make(bars.length);
  for (let i = 0; i < bars.length; i++) o[i] = h[i] === l[i] ? -50 : (-100 * (h[i] - bars[i].c)) / (h[i] - l[i]);
  return o;
}
export function roc(x: S, p: number): S { const o = make(x.length); for (let i = p; i < x.length; i++) o[i] = (100 * (x[i] - x[i - p])) / x[i - p]; return o; }
export function chop(bars: Bar[], p: number): S {
  const t = tr(bars), h = highest(src(bars, 'high'), p), l = lowest(src(bars, 'low'), p), o = make(bars.length);
  for (let i = p - 1; i < bars.length; i++) { let s = 0; for (let j = i - p + 1; j <= i; j++) s += t[j]; o[i] = (100 * Math.log10(s / (h[i] - l[i] || 1e-9))) / Math.log10(p); }
  return o;
}
export function linreg(x: S, p: number) {
  const n = x.length, o = make(n), slope = make(n);
  for (let i = p - 1; i < n; i++) {
    let sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (let j = 0; j < p; j++) { const y = x[i - p + 1 + j]; sx += j; sy += y; sxy += j * y; sxx += j * j; }
    const m = (p * sxy - sx * sy) / (p * sxx - sx * sx), b = (sy - m * sx) / p;
    o[i] = b + m * (p - 1); slope[i] = m;
  }
  return { value: o, slope };
}
export function cvd(bars: Bar[], resetMs = 0) {
  const n = bars.length, o = make(n), op = make(n); let s = 0, sess = -1;
  for (let i = 0; i < n; i++) {
    if (resetMs) { const k = Math.floor(bars[i].t / resetMs); if (k !== sess) { sess = k; s = 0; } }
    const d = delta(bars[i]); op[i] = s; if (!isNaN(d)) s += d; o[i] = s;
  }
  return { open: op, close: o };
}
export function zigzag(bars: Bar[], pct: number) {
  const pts: { i: number; p: number; hi: boolean }[] = [];
  if (!bars.length) return pts;
  let dir = 0, ext = bars[0].c, exti = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    if (dir >= 0 && b.h > ext) { ext = b.h; exti = i; if (dir === 0) dir = 1; }
    if (dir <= 0 && b.l < ext) { ext = b.l; exti = i; if (dir === 0) dir = -1; }
    if (dir === 1 && b.l < ext * (1 - pct / 100)) { pts.push({ i: exti, p: ext, hi: true }); dir = -1; ext = b.l; exti = i; }
    else if (dir === -1 && b.h > ext * (1 + pct / 100)) { pts.push({ i: exti, p: ext, hi: false }); dir = 1; ext = b.h; exti = i; }
  }
  pts.push({ i: exti, p: ext, hi: dir === 1 });
  return pts;
}
export { nan };
