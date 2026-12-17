/* Strumenti di disegno: definizione, rendering, hit-test e trascinamento. Ancorati a (tempo, prezzo). */
import type { Drawing, Pt } from '../types';
import { fmtNum, fmtPrice, fmtVol, hexA } from '../util';
import { vol, vwapFrom } from './ta';

export interface ToolDef { id: string; name: string; icon: string; n: number; key?: string; }

export const TOOLS: ToolDef[] = [
  { id: 'trend', name: 'Linea di tendenza', icon: 'trend', n: 2, key: 'Alt+T' },
  { id: 'ray', name: 'Raggio', icon: 'ray', n: 2 },
  { id: 'hline', name: 'Linea orizzontale', icon: 'hline', n: 1, key: 'Alt+H' },
  { id: 'hray', name: 'Raggio orizzontale', icon: 'hray', n: 1 },
  { id: 'vline', name: 'Linea verticale', icon: 'vline', n: 1, key: 'Alt+V' },
  { id: 'rect', name: 'Rettangolo', icon: 'rect', n: 2, key: 'Alt+R' },
  { id: 'fib', name: 'Ritracciamento di Fibonacci', icon: 'fib', n: 2, key: 'Alt+F' },
  { id: 'long', name: 'Posizione long', icon: 'long', n: 1 },
  { id: 'short', name: 'Posizione short', icon: 'short', n: 1 },
  { id: 'prange', name: 'Intervallo di prezzo', icon: 'prange', n: 2 },
  { id: 'drange', name: 'Intervallo di date', icon: 'drange', n: 2 },
  { id: 'avwap', name: 'VWAP ancorato', icon: 'avwap', n: 1 },
  { id: 'vprofile', name: 'Volume profile a intervallo fisso', icon: 'vprofile', n: 2 },
  { id: 'text', name: 'Testo', icon: 'text', n: 1 },
];

const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];

type C = any; // Chart (evita import circolare)

function seg(px: number, py: number, ax: number, ay: number, bx: number, by: number, ray = false) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = ray ? Math.max(0, t) : Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function extend(ax: number, ay: number, bx: number, by: number, w: number): [number, number] {
  const dx = bx - ax; if (Math.abs(dx) < 1e-9) return [bx, by > ay ? 1e5 : -1e5];
  const k = (by - ay) / dx, x = dx > 0 ? w : 0; return [x, ay + k * (x - ax)];
}

export function screenPts(d: Drawing, c: C) { return d.pts.map(p => ({ x: c.xt(p.t), y: c.ym(p.p) })); }

export function handles(d: Drawing, c: C): { x: number; y: number; part: string }[] {
  const s = screenPts(d, c);
  if (d.type === 'hline') return [{ x: c.plotW - 40, y: s[0].y, part: 'p0' }];
  if (d.type === 'vline') return [{ x: s[0].x, y: c.panes[0].top + 30, part: 'p0' }];
  if (d.type === 'long' || d.type === 'short') {
    return [{ x: s[0].x, y: s[0].y, part: 'p0' }, { x: s[1].x, y: s[1].y, part: 'p1' }, { x: s[2].x, y: s[2].y, part: 'p2' }];
  }
  if (d.type === 'rect' || d.type === 'prange' || d.type === 'drange' || d.type === 'vprofile') {
    return [{ x: s[0].x, y: s[0].y, part: 'p0' }, { x: s[1].x, y: s[1].y, part: 'p1' },
      { x: s[0].x, y: s[1].y, part: 'c01' }, { x: s[1].x, y: s[0].y, part: 'c10' }];
  }
  return s.map((p, i) => ({ x: p.x, y: p.y, part: 'p' + i }));
}

export function hit(d: Drawing, c: C, x: number, y: number): string | null {
  if (d.hidden) return null;
  for (const h of handles(d, c)) if (Math.hypot(h.x - x, h.y - y) < 7) return h.part;
  const s = screenPts(d, c), tol = 6;
  switch (d.type) {
    case 'trend': return seg(x, y, s[0].x, s[0].y, s[1].x, s[1].y) < tol ? 'body' : null;
    case 'ray': return seg(x, y, s[0].x, s[0].y, s[1].x, s[1].y, true) < tol ? 'body' : null;
    case 'hline': return Math.abs(y - s[0].y) < tol ? 'body' : null;
    case 'hray': return Math.abs(y - s[0].y) < tol && x >= s[0].x - tol ? 'body' : null;
    case 'vline': return Math.abs(x - s[0].x) < tol ? 'body' : null;
    case 'text': { const w = (d.text?.length || 4) * 7 + 12; return x > s[0].x - 4 && x < s[0].x + w && y > s[0].y - 18 && y < s[0].y + 4 ? 'body' : null; }
    case 'avwap': return Math.hypot(x - s[0].x, y - s[0].y) < 10 ? 'body' : null;
    case 'long': case 'short': {
      const x0 = Math.min(s[0].x, s[1].x), x1 = Math.max(s[0].x, s[1].x);
      const ys = [s[0].y, s[1].y, s[2].y];
      return x >= x0 && x <= x1 && y >= Math.min(...ys) && y <= Math.max(...ys) ? 'body' : null;
    }
    default: {
      const x0 = Math.min(s[0].x, s[1].x), x1 = Math.max(s[0].x, s[1].x), y0 = Math.min(s[0].y, s[1].y), y1 = Math.max(s[0].y, s[1].y);
      if (d.type === 'fib') {
        for (const f of FIB) { const yy = s[0].y + (s[1].y - s[0].y) * f; if (Math.abs(y - yy) < tol && x >= x0 - tol && x <= Math.max(x1, c.plotW)) return 'body'; }
        return null;
      }
      return x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol ? 'body' : null;
    }
  }
}

/** Applica uno spostamento a una copia dei punti originali. */
export function drag(d: Drawing, part: string, orig: Pt[], from: Pt, to: Pt): void {
  const dt = to.t - from.t, dp = to.p - from.p;
  if (part === 'body') { d.pts = orig.map(p => ({ t: p.t + dt, p: p.p + dp })); return; }
  const pts = orig.map(p => ({ ...p }));
  if (d.type === 'long' || d.type === 'short') {
    if (part === 'p0') { pts[0] = { t: orig[0].t + dt, p: orig[0].p + dp }; }
    if (part === 'p1') { pts[1] = { t: orig[1].t + dt, p: orig[1].p + dp }; pts[2].t = pts[1].t; }
    if (part === 'p2') { pts[2] = { t: orig[2].t + dt, p: orig[2].p + dp }; pts[1].t = pts[2].t; }
    d.pts = pts; return;
  }
  if (part === 'c01') { pts[0].t += dt; pts[1].p += dp; }
  else if (part === 'c10') { pts[1].t += dt; pts[0].p += dp; }
  else { const i = parseInt(part.slice(1), 10); pts[i] = { t: orig[i].t + dt, p: orig[i].p + dp }; }
  d.pts = pts;
}

function label(g: CanvasRenderingContext2D, txt: string, x: number, y: number, bg: string, fg: string, align: CanvasTextAlign = 'left') {
  g.font = '11px Inter, "Segoe UI", sans-serif';
  const w = g.measureText(txt).width + 10;
  const lx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  g.fillStyle = bg; g.beginPath(); g.roundRect(lx, y - 9, w, 18, 4); g.fill();
  g.fillStyle = fg; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(txt, lx + 5, y + 0.5);
}

export function render(g: CanvasRenderingContext2D, d: Drawing, c: C, selected: boolean): void {
  if (d.hidden) return;
  const s = screenPts(d, c), th = c.theme, col = d.color || th.accent, W = c.plotW, dig = c.sym?.digits ?? 2;
  g.save();
  g.strokeStyle = col; g.lineWidth = d.width || 1.5; g.fillStyle = col;
  const line = (ax: number, ay: number, bx: number, by: number) => { g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); };
  switch (d.type) {
    case 'trend': line(s[0].x, s[0].y, s[1].x, s[1].y); break;
    case 'ray': { const [ex, ey] = extend(s[0].x, s[0].y, s[1].x, s[1].y, W); line(s[0].x, s[0].y, ex, ey); break; }
    case 'hline': line(0, s[0].y, W, s[0].y); label(g, fmtPrice(d.pts[0].p, dig), W - 4, s[0].y, col, '#fff', 'right'); break;
    case 'hray': line(s[0].x, s[0].y, W, s[0].y); break;
    case 'vline': line(s[0].x, c.panes[0].top, s[0].x, c.h - c.timeH); break;
    case 'rect': {
      const x0 = Math.min(s[0].x, s[1].x), y0 = Math.min(s[0].y, s[1].y);
      g.fillStyle = hexA(col, 0.12); g.fillRect(x0, y0, Math.abs(s[1].x - s[0].x), Math.abs(s[1].y - s[0].y));
      g.strokeRect(x0, y0, Math.abs(s[1].x - s[0].x), Math.abs(s[1].y - s[0].y)); break;
    }
    case 'fib': {
      const x0 = Math.min(s[0].x, s[1].x);
      FIB.forEach((f, k) => {
        const p = d.pts[1].p + (d.pts[0].p - d.pts[1].p) * f, y = c.ym(p);
        g.strokeStyle = th.palette[k % th.palette.length]; g.globalAlpha = f === 0 || f === 1 ? 1 : 0.8;
        line(x0, y, W, y);
        g.globalAlpha = 1;
        g.fillStyle = th.palette[k % th.palette.length]; g.font = '11px Inter, sans-serif'; g.textBaseline = 'bottom'; g.textAlign = 'left';
        g.fillText(`${f} (${fmtPrice(p, dig)})`, x0 + 4, y - 2);
      });
      g.setLineDash([4, 4]); g.strokeStyle = hexA(col, 0.6); line(s[0].x, s[0].y, s[1].x, s[1].y); g.setLineDash([]);
      break;
    }
    case 'long': case 'short': {
      const isLong = d.type === 'long', x0 = Math.min(s[0].x, s[1].x), x1 = Math.max(s[0].x, s[1].x);
      const cx = (Math.max(0, x0) + Math.min(W, x1)) / 2;
      const e = d.pts[0].p, st = d.pts[1].p, tg = d.pts[2].p;
      g.fillStyle = hexA(th.up, 0.16); g.fillRect(x0, Math.min(s[0].y, s[2].y), x1 - x0, Math.abs(s[2].y - s[0].y));
      g.fillStyle = hexA(th.down, 0.16); g.fillRect(x0, Math.min(s[0].y, s[1].y), x1 - x0, Math.abs(s[1].y - s[0].y));
      g.strokeStyle = th.text2; g.lineWidth = 1; line(x0, s[0].y, x1, s[0].y);
      const risk = Math.abs(e - st), rew = Math.abs(tg - e), rr = risk ? rew / risk : 0;
      const pct = (v: number) => fmtNum((v / e) * 100, 2) + '%';
      label(g, `Target ${fmtPrice(tg, dig)}  ${fmtNum(rew, dig)} (${pct(rew)})`, cx, s[2].y + (isLong ? -12 : 12), th.up, '#fff', 'center');
      label(g, `Stop ${fmtPrice(st, dig)}  ${fmtNum(risk, dig)} (${pct(risk)})`, cx, s[1].y + (isLong ? 12 : -12), th.down, '#fff', 'center');
      if (selected || c.hoverDrawing === d) label(g, `${isLong ? 'Long' : 'Short'} ${fmtPrice(e, dig)}  R:R ${fmtNum(rr, 2)}`, cx, s[0].y, th.crossLabel, th.crossLabelText, 'center');
      break;
    }
    case 'prange': case 'drange': {
      const x0 = Math.min(s[0].x, s[1].x), y0 = Math.min(s[0].y, s[1].y), w = Math.abs(s[1].x - s[0].x), h = Math.abs(s[1].y - s[0].y);
      g.fillStyle = hexA(col, 0.12); g.fillRect(x0, y0, w, h);
      g.setLineDash([3, 3]);
      if (d.type === 'prange') { line(x0, s[0].y, x0 + w, s[0].y); line(x0, s[1].y, x0 + w, s[1].y); }
      else { line(s[0].x, y0, s[0].x, y0 + h); line(s[1].x, y0, s[1].x, y0 + h); }
      g.setLineDash([]);
      const dp = d.pts[1].p - d.pts[0].p;
      const i0 = Math.round(c.idxT(d.pts[0].t)), i1 = Math.round(c.idxT(d.pts[1].t));
      let v = 0; for (let i = Math.max(0, Math.min(i0, i1)); i <= Math.min(c.bars.length - 1, Math.max(i0, i1)); i++) v += vol(c.bars[i]);
      const ticks = Math.round(dp / (c.sym?.tick || 0.01));
      const txt = d.type === 'prange'
        ? `${dp >= 0 ? '+' : ''}${fmtNum(dp, dig)} (${fmtNum((dp / d.pts[0].p) * 100, 2)}%)  ${ticks} tick`
        : `${Math.abs(i1 - i0)} barre  ${durTxt(Math.abs(d.pts[1].t - d.pts[0].t))}  vol ${fmtVol(v)}`;
      label(g, txt, x0 + w / 2, y0 + h + 14, th.crossLabel, th.crossLabelText, 'center');
      break;
    }
    case 'avwap': {
      const start = Math.max(0, Math.round(c.idxT(d.pts[0].t)));
      const v = vwapFrom(c.bars, start);
      g.beginPath(); let on = false;
      for (let i = Math.max(start, c.from); i <= c.to; i++) {
        if (isNaN(v[i])) continue; const x = c.xi(i), y = c.ym(v[i]);
        if (!on) { g.moveTo(x, y); on = true; } else g.lineTo(x, y);
      }
      g.stroke();
      g.beginPath(); g.arc(s[0].x, s[0].y, 3.5, 0, Math.PI * 2); g.fill();
      break;
    }
    case 'vprofile': {
      const i0 = Math.max(0, Math.round(Math.min(c.idxT(d.pts[0].t), c.idxT(d.pts[1].t))));
      const i1 = Math.min(c.bars.length - 1, Math.round(Math.max(c.idxT(d.pts[0].t), c.idxT(d.pts[1].t))));
      const x0 = Math.min(s[0].x, s[1].x), x1 = Math.max(s[0].x, s[1].x);
      // righe fitte: circa una ogni 2-3 pixel dell'escursione dell'intervallo, multiple del tick
      let lo = Infinity, hi = -Infinity;
      for (let i = i0; i <= i1; i++) { const b = c.bars[i]; if (b) { if (b.l < lo) lo = b.l; if (b.h > hi) hi = b.h; } }
      const tick = c.sym?.tick || 0.01;
      let row = 0;
      if (hi > lo) {
        const px = Math.abs(c.ym(lo) - c.ym(hi)), n = Math.max(48, Math.min(400, Math.round(px / 2.5)));
        row = Math.max(tick, Math.round((hi - lo) / n / tick) * tick);
      }
      const prof = c.profile(i0, i1, row);
      if (prof) {
        const maxV = Math.max(...prof.rows.map((r: any) => r.v), 1e-9), wmax = (x1 - x0) * 0.92;
        const ink = th.text;
        for (const r of prof.rows) {
          const yA = c.ym(r.p + prof.step / 2), yB = c.ym(r.p - prof.step / 2);
          const hh = Math.max(1, yB - yA - (yB - yA > 3 ? 1 : 0));
          const inVA = r.p >= prof.val && r.p <= prof.vah, poc = r.p === prof.poc;
          g.fillStyle = hexA(ink, poc ? 0.75 : inVA ? 0.32 : 0.14);
          g.fillRect(x0, yA, Math.max(1, (r.v / maxV) * wmax), hh);
        }
        // POC, VAH e VAL: linee sottili con il prezzo a destra
        const lab = (p: number, txt: string, a: number, dash: number[]) => {
          const y = Math.round(c.ym(p)) + 0.5;
          g.strokeStyle = hexA(ink, a); g.lineWidth = 1; g.setLineDash(dash); line(x0, y, x1, y); g.setLineDash([]);
          g.font = '500 10px Inter, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillStyle = hexA(ink, Math.min(1, a + 0.2));
          g.fillText(`${txt} ${fmtPrice(p, c.sym?.digits ?? 2)}`, x1 - 3, y - 2);
        };
        lab(prof.poc, 'POC', 0.8, []); lab(prof.vah, 'VAH', 0.4, [3, 3]); lab(prof.val, 'VAL', 0.4, [3, 3]);
      }
      g.strokeStyle = hexA(th.text, 0.18); g.lineWidth = 1; g.strokeRect(x0 + 0.5, Math.min(s[0].y, s[1].y) + 0.5, x1 - x0, Math.abs(s[1].y - s[0].y));
      break;
    }
    case 'text': {
      g.font = '13px Inter, "Segoe UI", sans-serif'; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
      g.fillStyle = col; g.fillText(d.text || 'Testo', s[0].x, s[0].y);
      break;
    }
  }
  if (selected) {
    for (const h of handles(d, c)) {
      g.fillStyle = th.bg; g.strokeStyle = th.sel; g.lineWidth = 1.5;
      g.beginPath(); g.arc(h.x, h.y, 4.5, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }
  g.restore();
}

function durTxt(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60); if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}g ${h % 24}h`;
}

/** Punti iniziali per strumenti che si creano con un clic. */
export function initPts(type: string, p: Pt, c: C): Pt[] {
  if (type === 'long' || type === 'short') {
    const rng = (c.panes[0].max - c.panes[0].min) * 0.05, t1 = p.t + c.tfMs * 25;
    const sgn = type === 'long' ? 1 : -1;
    return [p, { t: t1, p: p.p - sgn * rng }, { t: t1, p: p.p + sgn * rng * 2 }];
  }
  return [p];
}
