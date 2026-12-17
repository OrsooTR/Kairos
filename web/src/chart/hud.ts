/* Tabelle informative disegnate sul grafico (angoli dei riquadri) e formattazione comune delle celle. */
import { hexA } from '../util';
import type { Cell, TableSpec } from './plugin';
import type { ChartTheme } from './theme';
import { DEC, LOCALE } from '../i18n';

const SIZES = { s: 10, m: 11, l: 12.5 };

function norm(c: Cell): { t: string; c?: string; bg?: string; b?: boolean; a?: 'l' | 'r' | 'c'; dim?: boolean; bar?: number; barColor?: string } {
  if (c === null || c === undefined) return { t: '—', dim: true };
  if (typeof c === 'string' || typeof c === 'number') return { t: String(c) };
  return c;
}

/** Misura e disegna una tabella. anchor: angolo di riferimento (x,y) della tabella. Ritorna l'altezza. */
export function drawTable(g: CanvasRenderingContext2D, spec: TableSpec, x: number, y: number, right: boolean, bottom: boolean, size: 's' | 'm' | 'l', th: ChartTheme, maxW: number, maxH = Infinity): { w: number; h: number } {
  // se non c'e' spazio: prima carattere piu' piccolo, poi meno righe
  let fs = SIZES[size] || 11;
  const need = (f: number, nr: number) => { const r = Math.round(f * 1.72); return (spec.title ? r : 0) + (spec.head ? r : 0) + nr * r + (spec.foot ? Math.round(r * 0.9) : 0) + 2; };
  while (fs > 9 && need(fs, spec.rows.length) > maxH) fs -= 1;
  let rowsSrc = spec.rows;
  if (need(fs, rowsSrc.length) > maxH) {
    let k = rowsSrc.length; while (k > 1 && need(fs, k) > maxH) k--;
    const hidden = rowsSrc.length - k + 1;
    rowsSrc = [...rowsSrc.slice(0, k - 1), [{ t: `… altre ${hidden} righe`, dim: true }]];
    if (need(fs, rowsSrc.length) > maxH && spec.foot) spec = { ...spec, foot: undefined };
  }
  const rh = Math.round(fs * 1.72), padX = Math.round(fs * 0.75), mono = `${fs}px "JetBrains Mono", Consolas, monospace`, sans = `600 ${fs}px Inter, sans-serif`;
  const rows = rowsSrc.map(r => r.map(norm)), head = spec.head?.map(norm);
  const nc = Math.max(head?.length || 0, ...rows.map(r => r.length));
  const widths = new Array(nc).fill(0);
  const isNum = (t: string) => /^[−+\-]?[\d.,]+[%kKMBx×σ]*$|^[−+\-]?\$/.test(t.trim());
  const meas = (cell: ReturnType<typeof norm>, k: number, hd = false) => {
    g.font = hd || cell.b || !isNum(cell.t) ? sans : mono;
    widths[k] = Math.max(widths[k], g.measureText(cell.t).width);
  };
  head?.forEach((c, k) => meas(c, k, true));
  rows.forEach(r => r.forEach((c, k) => meas(c, k)));
  let titleW = 0;
  if (spec.title) { g.font = `700 ${fs - 0.5}px Inter, sans-serif`; titleW = g.measureText(spec.title.toUpperCase()).width + 14; }
  let footW = 0;
  if (spec.foot) { g.font = `${fs - 1}px Inter, sans-serif`; footW = Math.min(g.measureText(spec.foot).width, 420); }
  let W = widths.reduce((a, b) => a + b, 0) + padX * 2 * nc;
  W = Math.max(W, titleW + padX * 2, footW + padX * 2);
  if (W > maxW) { const k = maxW / W; for (let i = 0; i < nc; i++) widths[i] *= k; W = maxW; }
  const extra = W - (widths.reduce((a, b) => a + b, 0) + padX * 2 * nc);
  if (extra > 0 && nc) widths[0] += extra;
  const H = (spec.title ? rh : 0) + (head ? rh : 0) + rows.length * rh + (spec.foot ? Math.round(rh * 0.9) : 0) + 2;
  const X = Math.round(right ? x - W : x) + 0.5, Y = Math.round(bottom ? y - H : y) + 0.5;
  // fondo
  g.fillStyle = hexA(th.bg, 0.9); g.fillRect(X, Y, W, H);
  g.strokeStyle = hexA(th.text3, 0.35); g.lineWidth = 1; g.strokeRect(X, Y, W, H);
  let cy = Y + 1;
  if (spec.title) {
    g.fillStyle = hexA(spec.color || th.accent, 0.16); g.fillRect(X, cy - 1, W, rh);
    g.fillStyle = spec.color || th.accent; g.fillRect(X, cy - 1, 2, rh);
    g.font = `700 ${fs - 0.5}px Inter, sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillStyle = th.text;
    g.fillText(spec.title.toUpperCase(), X + padX + 2, cy + rh / 2);
    cy += rh;
  }
  const drawRow = (r: ReturnType<typeof norm>[], hd: boolean, zebra: boolean) => {
    if (zebra) { g.fillStyle = hexA(th.text3, 0.06); g.fillRect(X + 1, cy, W - 2, rh); }
    let cx = X;
    for (let k = 0; k < nc; k++) {
      const c = r[k]; const cw = widths[k] + padX * 2;
      if (c) {
        if (c.bg) { g.fillStyle = c.bg; g.fillRect(cx + 1, cy + 1, cw - 2, rh - 2); }
        if (c.bar !== undefined && isFinite(c.bar)) {
          const b = Math.max(-1, Math.min(1, c.bar)), bw = (cw - 6) * Math.abs(b);
          g.fillStyle = hexA(c.barColor || (b >= 0 ? th.up : th.down), 0.22);
          g.fillRect(b >= 0 ? cx + 3 : cx + cw - 3 - bw, cy + 3, bw, rh - 6);
        }
        const num = !hd && !c.b && isNum(c.t);
        g.font = hd ? `600 ${fs - 1}px Inter, sans-serif` : c.b ? sans : num ? mono : `${fs}px Inter, sans-serif`;
        g.fillStyle = c.c || (hd || c.dim ? th.text3 : th.text);
        const a = c.a || (k === 0 ? 'l' : 'r');
        g.textAlign = a === 'l' ? 'left' : a === 'r' ? 'right' : 'center'; g.textBaseline = 'middle';
        let t = c.t;
        const avail = cw - padX * 2 + 2;
        if (g.measureText(t).width > avail) { while (t.length > 1 && g.measureText(t + '…').width > avail) t = t.slice(0, -1); t += '…'; }
        g.fillText(hd ? t.toUpperCase() : t, a === 'l' ? cx + padX : a === 'r' ? cx + cw - padX : cx + cw / 2, cy + rh / 2 + 0.5);
      }
      cx += cw;
    }
    cy += rh;
  };
  if (head) { drawRow(head, true, false); g.fillStyle = hexA(th.text3, 0.25); g.fillRect(X + 1, cy - 1, W - 2, 1); }
  rows.forEach((r, i) => drawRow(r, false, i % 2 === 1));
  if (spec.foot) {
    g.font = `${fs - 1}px Inter, sans-serif`; g.fillStyle = th.text3; g.textAlign = 'left'; g.textBaseline = 'middle';
    let t = spec.foot; const avail = W - padX * 2; if (g.measureText(t).width > avail) { while (t.length > 1 && g.measureText(t + '…').width > avail) t = t.slice(0, -1); t += '…'; }
    g.fillText(t, X + padX, cy + rh * 0.45);
  }
  return { w: W, h: H };
}

// -------------------------------------------------------------- formattazione comune
export const sign = (v: number, d = 2) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d });
export function big(v: number | null | undefined, d = 1): string {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  if (a >= 1e9) return s + (a / 1e9).toFixed(d).replace('.', DEC) + 'B';
  if (a >= 1e6) return s + (a / 1e6).toFixed(d).replace('.', DEC) + 'M';
  if (a >= 1e3) return s + (a / 1e3).toFixed(d).replace('.', DEC) + 'k';
  return s + a.toFixed(a < 10 ? 2 : 0).replace('.', DEC);
}
export const bigS = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + big(v, d));
export const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !isFinite(v) ? '—' : (Number(v.toFixed(d)) === 0 ? 0 : v).toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d }));
export const pct = (v: number | null | undefined, d = 1, s = false) => (v === null || v === undefined || !isFinite(v) ? '—' : (s && v > 0 ? '+' : '') + num(v, d) + '%');
export function countdown(ms: number): string {
  if (!isFinite(ms)) return '—';
  const neg = ms < 0; ms = Math.abs(ms);
  const d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  const out = d > 0 ? `${d}g ${h}h` : h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(s).padStart(2, '0')}`;
  return neg ? '−' + out : out;
}
/** Colore per un valore con segno (verde/rosso del tema). */
export const sc = (th: ChartTheme, v: number | null | undefined) => (v === null || v === undefined || !isFinite(v) || v === 0 ? th.text2 : v > 0 ? th.up : th.down);
/** Percentile di v dentro un array. */
export function pctRank(arr: number[], v: number): number {
  const a = arr.filter(x => isFinite(x)); if (!a.length || !isFinite(v)) return NaN;
  return (100 * a.filter(x => x <= v).length) / a.length;
}
/** Posizione di v tra minimo e massimo (0 - 100), come l'indice COT. */
export function rangeIdx(arr: number[], v: number): number {
  const a = arr.filter(x => isFinite(x)); if (!a.length || !isFinite(v)) return NaN;
  const lo = Math.min(...a), hi = Math.max(...a); return hi > lo ? (100 * (v - lo)) / (hi - lo) : 50;
}
