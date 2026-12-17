/* Kit dei pannelli dedicati: finestra grande staccabile, riquadri, schede, tabelle ordinabili e grafici con tooltip. */
import type { Cell } from '../chart/plugin';
import { el, niceStep } from '../util';
import { modal } from './overlays';
import { DEC, LOCALE } from '../i18n';

export const C = { up: '#2BD99F', down: '#FF5C6C', a: '#3FA9F5', b: '#FF9F1C', c: '#B388FF', d: '#00E5D4', e: '#FF6FB5', f: '#C6F432', g: '#D9DEE5', mute: '#8B95A4', grid: '#141922', axis: '#2B323E' };
export const css = (n: string, d: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d;

// -------------------------------------------------------------------- finestra
export interface Win { bg: HTMLElement; box: HTMLElement; cards: HTMLElement; tabs: HTMLElement; view: HTMLElement; foot: HTMLElement; stamp: HTMLElement; onClose(fn: () => void): void; }

/** Finestra grande con intestazione, riquadri, schede e piede. In modalita' "pannello staccato" occupa tutta la finestra. */
export function bigWindow(id: string, title: string, sub: string): Win {
  const cards = el('div', { class: 'pk-cards' }), tabs = el('div', { class: 'vol-tabs' }), view = el('div', { class: 'pk-view' }), foot = el('div', { class: 'muted vol-foot' });
  const stamp = el('span', { class: 'pk-stamp muted' });
  const detached = document.body.classList.contains('panel-mode');
  const head = el('div', { class: 'modal-h pk-h' }, el('span', {}, title), el('span', { class: 'pk-sub' }, sub), el('span', { class: 'flex1' }), stamp,
    detached ? null : el('button', { class: 'btn sm', title: 'Apri in una finestra separata (es. su un altro monitor)', onclick: () => detachPanel(id, title) }, '⧉ Stacca'),
    detached ? null : el('button', { class: 'x', title: 'Chiudi', onclick: () => bg.remove() }, '✕'));
  const box = el('div', { class: 'pk' }, cards, tabs, view, foot);
  const bg = modal(head, box, undefined, 1320);
  bg.querySelector('.modal')!.classList.add('xl', 'pk-modal');
  const closers: (() => void)[] = [];
  const obs = new MutationObserver(() => { if (!document.body.contains(bg)) { closers.forEach(f => { try { f(); } catch { /* */ } }); obs.disconnect(); } });
  obs.observe(document.body, { childList: true });
  return { bg, box, cards, tabs, view, foot, stamp, onClose: fn => closers.push(fn) };
}

export function detachPanel(id: string, title: string) {
  const native = (window as any).pywebview?.api;
  if (native?.open_window) native.open_window(`panel=${id}`, 'Kairos · ' + title);
  else window.open(`/?panel=${id}`, '_blank', 'width=1320,height=860');
}

export function tabBar(host: HTMLElement, list: [string, string][], cur: () => string, set: (k: string) => void) {
  const draw = () => host.replaceChildren(...list.map(([k, l]) => el('button', { class: 'vt' + (k === cur() ? ' on' : ''), onclick: () => { set(k); draw(); } }, l)));
  draw(); return draw;
}

export function card(k: string, v: string, sub = '', color = '', extra?: HTMLElement | null) {
  return el('div', { class: 'stat-card pk-card' }, el('div', { class: 'k' }, k), el('div', { class: 'v num', style: color ? `color:${color}` : undefined }, v), sub ? el('div', { class: 'meta' }, sub) : null, extra || null);
}

/** Barra orizzontale tipo "indicatore a lancetta" per valori 0-100 (indice COT, IV rank…). */
export function gauge(v: number, lo = 20, hi = 80) {
  const w = el('div', { class: 'pk-gauge' });
  w.append(el('i', { class: 'z lo', style: `width:${lo}%` }), el('i', { class: 'z hi', style: `left:${hi}%;width:${100 - hi}%` }));
  if (isFinite(v)) w.append(el('b', { style: `left:${Math.max(0, Math.min(100, v))}%` }));
  return w;
}

// -------------------------------------------------------------------- tabella
export interface Col { k: string; label: string; num?: boolean; w?: string; title?: string; }
type CellObj = Exclude<Cell, string | number | null>;
const normC = (c: Cell): CellObj => (c === null || c === undefined ? { t: '—', dim: true } : typeof c === 'object' ? c : { t: String(c) });

/** Tabella HTML con intestazione fissa e ordinamento per colonna. sortVals: valore numerico per ordinare (opzionale). */
export function dataTable(cols: Col[], rows: { cells: Cell[]; sort?: (number | string)[]; cls?: string; title?: string }[], opts: { maxH?: number; sortable?: boolean; compact?: boolean } = {}) {
  let sk = -1, dir = 1;
  const wrap = el('div', { class: 'pk-tbl-wrap', style: opts.maxH ? `max-height:${opts.maxH}px` : undefined });
  const draw = () => {
    const rs = [...rows];
    if (sk >= 0) rs.sort((a, b) => {
      const va = a.sort?.[sk] ?? normC(a.cells[sk]).t, vb = b.sort?.[sk] ?? normC(b.cells[sk]).t;
      return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * dir;
    });
    const t = el('table', { class: 'pk-tbl' + (opts.compact ? ' compact' : '') });
    t.append(el('thead', {}, el('tr', {}, ...cols.map((c, i) => el('th', { class: (c.num ? 'num' : '') + (i === sk ? ' sorted' : ''), style: c.w ? `width:${c.w}` : undefined, title: c.title,
      onclick: opts.sortable === false ? undefined : () => { if (sk === i) dir = -dir; else { sk = i; dir = c.num ? -1 : 1; } draw(); } }, c.label + (i === sk ? (dir > 0 ? ' ▲' : ' ▼') : ''))))));
    const tb = el('tbody');
    for (const r of rs) {
      const tr = el('tr', { class: r.cls || '', title: r.title });
      r.cells.forEach((c0, i) => {
        const c = normC(c0), td = el('td', { class: (cols[i]?.num ? 'num' : '') + (c.dim ? ' dim' : '') + (c.b ? ' b' : '') + (c.dim && c.a === 'l' ? ' wrap' : '') }, c.t);
        let style = '';
        if (c.c) style += `color:${c.c};`;
        if (c.bg) style += `background:${c.bg};`;
        if (c.bar !== undefined && isFinite(c.bar)) {
          const b = Math.max(-1, Math.min(1, c.bar)), col = c.barColor || (b >= 0 ? 'rgba(43,217,159,.2)' : 'rgba(255,92,108,.2)');
          style += b >= 0 ? `background:linear-gradient(90deg, ${col} ${Math.abs(b) * 100}%, transparent ${Math.abs(b) * 100}%);` : `background:linear-gradient(270deg, ${col} ${Math.abs(b) * 100}%, transparent ${Math.abs(b) * 100}%);`;
        }
        if (c.a) style += `text-align:${c.a === 'l' ? 'left' : c.a === 'r' ? 'right' : 'center'};`;
        if (style) td.setAttribute('style', style);
        tr.append(td);
      });
      tb.append(tr);
    }
    t.append(tb); wrap.replaceChildren(t);
  };
  draw();
  return wrap;
}

// -------------------------------------------------------------------- grafico 2D con tooltip
export interface Series {
  label: string; color: string; pts: [number, number][];
  kind?: 'line' | 'step' | 'area' | 'bars' | 'dots';
  right?: boolean;           // asse destro
  width?: number; dash?: number[];
  neg?: string;              // colore delle barre negative
  fmt?: (v: number) => string;
  hidden?: boolean;
}
export interface PlotOpts {
  title?: string; time?: boolean; xFmt?: (v: number) => string; yFmt?: (v: number) => string; yFmtR?: (v: number) => string;
  zero?: boolean; hlines?: { y: number; label?: string; color?: string; right?: boolean; dash?: number[] }[];
  vlines?: { x: number; label?: string; color?: string }[]; bands?: { lo: number; hi: number; color: string }[];
  yMin?: number; yMax?: number; legend?: boolean; barW?: number; stacked?: boolean;
}

/** Grafico su canvas con assi, legenda cliccabile, crosshair e tooltip; si ridisegna da solo quando cambia dimensione. */
export class Plot {
  cv: HTMLCanvasElement; tip: HTMLElement; root: HTMLElement; leg: HTMLElement;
  series: Series[] = []; o: PlotOpts = {}; hx: number | null = null; ro: ResizeObserver;
  geo: { X: (v: number) => number; Y: (v: number, r?: boolean) => number; ix: (px: number) => number; L: number; R: number; T: number; B: number; W: number; H: number } | null = null;
  constructor(host: HTMLElement, cls = '') {
    this.cv = el('canvas', { class: 'pk-cv' }) as HTMLCanvasElement;
    this.tip = el('div', { class: 'pk-tip' }); this.leg = el('div', { class: 'pk-leg' });
    this.root = el('div', { class: 'pk-plot ' + cls }, this.cv, this.tip, this.leg);
    host.append(this.root);
    this.cv.addEventListener('mousemove', e => { const r = this.cv.getBoundingClientRect(); this.hx = e.clientX - r.left; this.draw(); });
    this.cv.addEventListener('mouseleave', () => { this.hx = null; this.tip.style.display = 'none'; this.draw(); });
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.root);
  }
  set(series: Series[], o: PlotOpts = {}) { this.series = series; this.o = o; this.drawLegend(); this.draw(); }
  destroy() { this.ro.disconnect(); }
  private drawLegend() {
    if (this.o.legend === false) { this.leg.replaceChildren(); return; }
    this.leg.replaceChildren(...this.series.filter(s => s.label).map(s => el('span', { class: 'pk-chip' + (s.hidden ? ' off' : ''), onclick: () => { s.hidden = !s.hidden; this.drawLegend(); this.draw(); } }, el('i', { style: `background:${s.color}` }), s.label)));
  }
  draw() {
    const cv = this.cv, dpr = devicePixelRatio || 1, r = cv.getBoundingClientRect(); if (!r.width || !r.height) return;
    if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
    const g = cv.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width, H = r.height, o = this.o, ser = this.series.filter(s => !s.hidden && s.pts.length);
    const hasR = ser.some(s => s.right);
    const L = 58, R = hasR ? 58 : 14, T = o.title ? 24 : 10, B = 24;
    g.clearRect(0, 0, W, H);
    if (o.title) { g.font = '600 11.5px Inter, sans-serif'; g.fillStyle = css('--text', '#D9DEE5'); g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(o.title, 10, 6); }
    const all = ser.flatMap(s => s.pts);
    if (!all.length) { g.fillStyle = C.mute; g.font = '12px Inter'; g.textAlign = 'left'; g.fillText('Nessun dato', L, T + 20); this.geo = null; return; }
    let x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0]));
    const bars = ser.filter(s => s.kind === 'bars');
    // passo minimo tra due x consecutive delle barre: da qui larghezza e margini
    let gap = Infinity;
    for (const s of bars) { const xs = [...new Set(s.pts.map(p => p[0]))].sort((a, b) => a - b); for (let i = 1; i < xs.length; i++) gap = Math.min(gap, xs[i] - xs[i - 1]); }
    if (bars.length) { const pad = isFinite(gap) ? gap / 2 : (x1 - x0) * 0.05 || 1; x0 -= pad; x1 += pad; }
    if (x1 === x0) x1 = x0 + 1;
    const rng = (list: Series[]) => {
      let lo = Infinity, hi = -Infinity;
      const pos = new Map<number, number>(), neg = new Map<number, number>();
      for (const s of list) {
        const stack = o.stacked && s.kind === 'bars';
        for (const [x, y] of s.pts) {
          if (!isFinite(y)) continue;
          if (stack) { const m = y >= 0 ? pos : neg; m.set(x, (m.get(x) || 0) + y); } else { lo = Math.min(lo, y); hi = Math.max(hi, y); }
        }
      }
      for (const v of [...pos.values(), ...neg.values()]) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      return [lo, hi];
    };
    let [y0, y1] = rng(ser.filter(s => !s.right));
    for (const h of o.hlines || []) if (!h.right) { y0 = Math.min(y0, h.y); y1 = Math.max(y1, h.y); }
    if (o.zero || bars.some(s => !s.right) || ser.some(s => s.kind === 'area' && !s.right)) { y0 = Math.min(y0, 0); y1 = Math.max(y1, 0); }
    if (o.yMin !== undefined) y0 = o.yMin; if (o.yMax !== undefined) y1 = o.yMax;
    if (!isFinite(y0)) { y0 = 0; y1 = 1; }
    let py = (y1 - y0) * 0.08 || Math.abs(y1) * 0.1 || 1; if (o.yMin === undefined) y0 -= py; if (o.yMax === undefined) y1 += py;
    let [r0, r1] = rng(ser.filter(s => s.right)); py = (r1 - r0) * 0.08 || Math.abs(r1) * 0.01 || 1; r0 -= py; r1 += py;
    const X = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
    const bw = o.barW ?? (bars.length ? Math.max(1, (isFinite(gap) ? (gap / (x1 - x0)) * (W - L - R) : (W - L - R) / 20) * 0.78) : 0);
    const Y = (v: number, right = false) => right ? T + (1 - (v - r0) / (r1 - r0)) * (H - T - B) : T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    this.geo = { X, Y, ix: px => x0 + ((px - L) / (W - L - R)) * (x1 - x0), L, R, T, B, W, H };
    // griglia e assi
    g.font = '10.5px Inter, sans-serif'; g.lineWidth = 1;
    for (const b of o.bands || []) { g.fillStyle = b.color; const a = Y(b.hi), c = Y(b.lo); g.fillRect(L, Math.min(a, c), W - L - R, Math.abs(c - a)); }
    const ticks = (a: number, b: number) => { const st = niceStep(b - a, Math.max(3, Math.floor((H - T - B) / 48))); const out: number[] = []; for (let v = Math.ceil(a / st) * st; v <= b + st * 1e-9; v += st) out.push(Math.abs(v) < st * 1e-9 ? 0 : v); return out; };
    for (const v of ticks(y0, y1)) {
      const y = Math.round(Y(v)) + 0.5;
      g.strokeStyle = C.grid; g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke();
      g.fillStyle = C.mute; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText((o.yFmt || fmtShort)(v), L - 6, y);
    }
    if (hasR) for (const vr of ticks(r0, r1)) { g.fillStyle = C.mute; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText((o.yFmtR || fmtShort)(vr), W - R + 6, Y(vr, true)); }
    const xf = o.xFmt || (o.time ? timeFmt(x1 - x0) : fmtShort);
    const nx = Math.max(2, Math.min(8, Math.floor((W - L - R) / 90)));
    for (let k = 0; k <= nx; k++) { const v = x0 + ((x1 - x0) * k) / nx; g.fillStyle = C.mute; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(xf(v), X(v), H - B + 6); }
    if (y0 < 0 && y1 > 0) { g.strokeStyle = C.axis; const y = Math.round(Y(0)) + 0.5; g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke(); }
    // serie
    const stackPos = new Map<number, number>(), stackNeg = new Map<number, number>();
    let bi = 0; const nb = o.stacked ? 1 : bars.length;
    for (const s of ser) {
      const rt = !!s.right;
      if (s.kind === 'bars') {
        const w = Math.max(1, bw / nb), off = o.stacked ? -bw / 2 : -bw / 2 + bi * w;
        if (rt) { /* barre sull'asse destro: non impilate */ }
        for (const [x, y] of s.pts) {
          if (!isFinite(y)) continue;
          let base = 0;
          if (o.stacked) { const m = y >= 0 ? stackPos : stackNeg; base = m.get(x) || 0; m.set(x, base + y); }
          g.fillStyle = y < 0 && s.neg ? s.neg : s.color;
          const ya = Y(base + y, rt), yb = Y(base, rt);
          g.fillRect(X(x) + off, Math.min(ya, yb), Math.max(1, w - (w > 3 ? 1 : 0)), Math.max(1, Math.abs(yb - ya)));
        }
        bi++; continue;
      }
      if (s.kind === 'dots') { g.fillStyle = s.color; for (const [x, y] of s.pts) if (isFinite(y)) { g.beginPath(); g.arc(X(x), Y(y, rt), s.width || 2.5, 0, Math.PI * 2); g.fill(); } continue; }
      const pts = s.pts.filter(p => isFinite(p[1]));
      if (!pts.length) continue;
      if (s.kind === 'area') {
        const yb = Y(Math.max(rt ? r0 : y0, Math.min(rt ? r1 : y1, 0)), rt);
        const grd = g.createLinearGradient(0, T, 0, H - B); grd.addColorStop(0, hexAlpha(s.color, 0.32)); grd.addColorStop(1, hexAlpha(s.color, 0.02));
        g.fillStyle = grd; g.beginPath(); g.moveTo(X(pts[0][0]), yb);
        for (const [x, y] of pts) g.lineTo(X(x), Y(y, rt));
        g.lineTo(X(pts[pts.length - 1][0]), yb); g.closePath(); g.fill();
      }
      g.strokeStyle = s.color; g.lineWidth = s.width || 1.6; g.setLineDash(s.dash || []); g.beginPath();
      pts.forEach(([x, y], i) => {
        if (!i) { g.moveTo(X(x), Y(y, rt)); return; }
        if (s.kind === 'step') g.lineTo(X(x), Y(pts[i - 1][1], rt));
        g.lineTo(X(x), Y(y, rt));
      });
      g.stroke(); g.setLineDash([]);
    }
    for (const h of o.hlines || []) {
      const y = Math.round(Y(h.y, h.right)) + 0.5; g.strokeStyle = h.color || C.mute; g.setLineDash(h.dash || [4, 4]);
      g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke(); g.setLineDash([]);
      if (h.label) { g.fillStyle = h.color || C.mute; g.textAlign = 'right'; g.textBaseline = 'bottom'; g.font = '600 10px Inter, sans-serif'; g.fillText(h.label, W - R - 4, y - 2); }
    }
    const vl = [...(o.vlines || [])].filter(v => v.x >= x0 && v.x <= x1).sort((a, b) => a.x - b.x);
    let lastX = -1e9, row = 0;
    for (const v of vl) {
      const x = Math.round(X(v.x)) + 0.5; g.strokeStyle = v.color || C.b; g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke(); g.setLineDash([]);
      row = x - lastX < 70 ? row + 1 : 0; lastX = x;
      if (v.label) { g.fillStyle = v.color || C.b; g.textAlign = 'left'; g.textBaseline = 'top'; g.font = '600 10px Inter, sans-serif'; g.fillText(v.label, x + 3, T + 2 + row * 12); }
    }
    // crosshair e tooltip
    if (this.hx !== null && this.hx > L && this.hx < W - R) {
      const xv = this.geo.ix(this.hx);
      let best: number | null = null;
      for (const s of ser) for (const [x] of s.pts) if (best === null || Math.abs(x - xv) < Math.abs(best - xv)) best = x;
      if (best !== null) {
        const xx = Math.round(X(best)) + 0.5;
        g.strokeStyle = 'rgba(217,222,229,.35)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(xx, T); g.lineTo(xx, H - B); g.stroke(); g.setLineDash([]);
        const lines = [`<b>${xf(best)}</b>`];
        for (const s of ser) {
          const p = s.pts.find(q => q[0] === best); if (!p || !isFinite(p[1])) continue;
          g.fillStyle = s.color; g.beginPath(); g.arc(X(p[0]), Y(p[1], s.right), 3, 0, Math.PI * 2); g.fill();
          lines.push(`<span><i style="background:${p[1] < 0 && s.neg ? s.neg : s.color}"></i>${s.label}</span><span class="num">${(s.fmt || (s.right ? o.yFmtR : o.yFmt) || fmtShort)(p[1])}</span>`);
        }
        this.tip.innerHTML = lines[0] + '<div class="g">' + lines.slice(1).join('') + '</div>';
        this.tip.style.display = 'block';
        const tw = this.tip.offsetWidth;
        this.tip.style.left = (this.hx + 14 + tw > W ? this.hx - tw - 14 : this.hx + 14) + 'px';
        this.tip.style.top = T + 6 + 'px';
      }
    } else this.tip.style.display = 'none';
  }
}

export function fmtShort(v: number): string {
  if (!isFinite(v)) return '—';
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  if (a >= 1e9) return s + (a / 1e9).toFixed(2).replace('.', DEC) + 'B';
  if (a >= 1e6) return s + (a / 1e6).toFixed(1).replace('.', DEC) + 'M';
  if (a >= 1e4) return s + (a / 1e3).toFixed(0) + 'k';
  if (a >= 100) return s + a.toFixed(0);
  if (a >= 1) return s + a.toFixed(2).replace('.', DEC);
  if (a < 1e-12) return '0';
  return s + a.toFixed(4).replace('.', DEC);
}
export function timeFmt(span: number) {
  return (v: number) => {
    const d = new Date(v);
    if (span > 120 * 86400_000) return d.toLocaleDateString(LOCALE, { month: 'short', year: '2-digit' });
    if (span > 3 * 86400_000) return d.toLocaleDateString(LOCALE, { day: '2-digit', month: 'short' });
    return d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  };
}
export function hexAlpha(c: string, a: number) {
  if (!c.startsWith('#')) return c;
  const h = c.slice(1), n = parseInt(h.length === 3 ? h.split('').map(x => x + x).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
/** Due colonne affiancate di riquadri (grafici o tabelle). */
export function grid(cols: string, ...kids: (HTMLElement | null)[]) { return el('div', { class: 'pk-grid', style: `grid-template-columns:${cols}` }, ...kids); }
export function box(title: string, ...kids: (HTMLElement | null | string)[]) { return el('div', { class: 'pk-box' }, title ? el('div', { class: 'pk-box-h' }, title) : null, ...kids); }

/** Richiama fn quando arrivano dati nuovi, ma solo se la firma dei dati che interessano e' cambiata. */
export function onDataChange(sig: () => string, fn: () => void, subscribe: (f: () => void) => () => void) {
  let last = sig();
  return subscribe(() => { const s = sig(); if (s !== last) { last = s; fn(); } });
}
