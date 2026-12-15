/* Indicatori 0.5: contesto (calendario, derivati, COT, correlazioni), order flow avanzato
   (TPO, profilo composito, ABS Zones su CVD 1m, imbalance impilate, muri del book) e liquidazioni. */
import * as data from '../data';
import type { Bar } from '../types';
import { fmtVol, hexA } from '../util';
import type { DrawCtx, IndDef, Input, Out } from './plugin';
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
function nodes(rows: { p: number; v: number }[]) {
  const n = rows.length, sm = rows.map((_, i) => { let s = 0, c = 0; for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) { s += rows[k].v; c++; } return s / c; });
  const mean = sm.reduce((a, b) => a + b, 0) / Math.max(1, n), hvn: number[] = [], lvn: number[] = [];
  for (let i = 2; i < n - 2; i++) {
    if (sm[i] >= sm[i - 1] && sm[i] >= sm[i + 1] && sm[i] >= sm[i - 2] && sm[i] >= sm[i + 2] && sm[i] > mean * 1.3) hvn.push(rows[i].p);
    if (sm[i] <= sm[i - 1] && sm[i] <= sm[i + 1] && sm[i] <= sm[i - 2] && sm[i] <= sm[i + 2] && sm[i] < mean * 0.55) lvn.push(rows[i].p);
  }
  return { hvn, lvn };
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
function liqLevels(bars: Bar[], tfMs: number, oi: [number, number][], taker: [number, number, number][], inp: any) {
  const levs: { p: number; w: number; long: boolean; t0: number; t1: number | null }[] = [];
  if (!oi?.length || !bars.length) return levs;
  const lev = [[10, 0.3], [25, 0.3], [50, 0.25], [100, 0.15]];
  const tk = new Map<number, number>(); for (const [t, b, s] of taker || []) if (b + s > 0) tk.set(t, b / (b + s));
  let bi = 0;
  for (let k = 1; k < oi.length; k++) {
    const dOi = oi[k][1] - oi[k - 1][1]; if (!(dOi > 0)) continue;
    const t = oi[k][0];
    while (bi + 1 < bars.length && bars[bi + 1].t <= t) bi++;
    if (bars[bi].t > t || t - bars[bi].t > tfMs * 3 + 30 * 60_000) continue;
    const entry = bars[bi].c, longShare = tk.get(t) ?? 0.5;
    for (const [L, w] of lev) {
      if (L < inp.minLev) continue;
      levs.push({ p: entry * (1 - 1 / L), w: dOi * longShare * w, long: true, t0: t, t1: null });
      levs.push({ p: entry * (1 + 1 / L), w: dOi * (1 - longShare) * w, long: false, t0: t, t1: null });
    }
  }
  // un livello sparisce quando il prezzo lo raggiunge (le posizioni vengono liquidate)
  for (const L of levs) {
    let i = bars.findIndex(b => b.t > L.t0); if (i < 0) continue;
    for (; i < bars.length; i++) if (L.long ? bars[i].l <= L.p : bars[i].h >= L.p) { L.t1 = bars[i].t; break; }
  }
  return levs;
}

export const EXTRA_INDICATORS: IndDef[] = [
  // ============================================================ contesto
  {
    id: 'calendar', name: 'Calendario economico sul grafico', short: 'Calendario', cat: 'Contesto oro', pane: 'main',
    desc: 'Linee verticali sugli eventi macro (CPI, NFP, FOMC…) dal calendario gratuito di ForexFactory, con le uscite in arrivo.',
    inputs: [sel('cur', 'Valute', 'USD', ['USD', 'USD+EUR', 'USD+EUR+GBP', 'Tutte']), sel('impact', 'Impatto minimo', 'Alto', ['Alto', 'Medio', 'Basso']), bool('labels', 'Mostra titoli', true)],
    compute: ({ inp }) => {
      const ev = data.calendar() || [];
      const curs = inp.cur === 'Tutte' ? null : inp.cur.split('+');
      const rank: Record<string, number> = { High: 3, Medium: 2, Low: 1, Holiday: 0 };
      const min = inp.impact === 'Alto' ? 3 : inp.impact === 'Medio' ? 2 : 1;
      return { s: {}, plots: [], extra: ev.filter(e => (!curs || curs.includes(e.country)) && (rank[e.impact] ?? 0) >= min) };
    },
    draw: (d: DrawCtx, out, inp) => {
      const g = d.g, c = d.chart, now = Date.now();
      const t0 = c.tIdx(d.from - 1), t1 = c.tIdx(d.to + 40);
      let lastX = -1e9, row = 0;
      for (const e of out.extra as data.CalEvent[]) {
        if (e.t < t0 || e.t > t1) continue;
        const x = Math.round(c.xt(e.t)) + 0.5; if (x < 0 || x > d.plotW) continue;
        const col = e.impact === 'High' ? d.theme.down : e.impact === 'Medium' ? d.theme.warn : d.theme.text3;
        const future = e.t > now;
        g.strokeStyle = hexA(col, future ? 0.9 : 0.45); g.lineWidth = 1; g.setLineDash(future ? [4, 3] : [2, 4]);
        g.beginPath(); g.moveTo(x, d.top); g.lineTo(x, d.top + d.height); g.stroke(); g.setLineDash([]);
        row = x - lastX < 120 ? (row + 1) % 4 : 0; lastX = x;
        if (inp.labels) {
          const y = d.top + 14 + row * 13;
          const txt = `${e.country} ${e.title}${e.actual ? ' · ' + e.actual : e.forecast ? ' · att. ' + e.forecast : ''}`;
          g.font = '600 10px Inter, sans-serif'; const w = Math.min(220, g.measureText(txt).width + 8);
          g.fillStyle = hexA(d.theme.bg, 0.82); g.fillRect(x + 2, y - 11, w, 13);
          g.fillStyle = col; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(txt.length > 40 ? txt.slice(0, 39) + '…' : txt, x + 5, y);
        }
      }
    },
  },
  {
    id: 'oi', name: 'Open interest dei perpetual', short: 'OI', cat: 'Contesto oro', pane: 'sub',
    desc: 'Contratti aperti sul perpetual XAUUSDT (Binance o Bybit). OI che sale con il prezzo = nuove posizioni nella direzione del movimento.',
    inputs: [sel('venue', 'Venue', 'binance', ['binance', 'bybit']), sel('style', 'Mostra', 'Open interest', ['Open interest', 'Variazione per barra'])],
    compute: ({ bars, chart, inp, tfMs, theme }): Out => {
      const dv = data.derivs(inp.venue, perpOf(chart), derivPeriod(tfMs));
      const oi = data.alignLast(bars, (dv?.oi || []) as any, tfMs);
      if (inp.style === 'Open interest') return { s: { oi }, plots: [{ key: 'oi', label: 'OI', kind: 'line', color: theme.palette[0], width: 1.5 }] };
      const ch = T.make(bars.length); for (let i = 1; i < bars.length; i++) ch[i] = oi[i] - oi[i - 1];
      return { s: { ch }, plots: [{ key: 'ch', label: 'ΔOI', kind: 'hist', color: theme.up, colors: Array.from(ch, v => (v >= 0 ? theme.up : theme.down)) }] };
    },
  },
  {
    id: 'funding', name: 'Funding rate dei perpetual', short: 'Funding', cat: 'Contesto oro', pane: 'sub',
    desc: 'Tasso di finanziamento (% ogni 8 ore). Positivo = i long pagano gli short: posizionamento sbilanciato al rialzo.',
    inputs: [sel('venue', 'Venue', 'binance', ['binance', 'bybit'])],
    compute: ({ bars, chart, inp, tfMs, theme }) => {
      const dv = data.derivs(inp.venue, perpOf(chart), derivPeriod(tfMs));
      const f = data.alignStep(bars, ((dv?.funding || []) as [number, number][]).map(([t, v]) => [t, v * 100]) as any, 1, 9 * H);
      return { s: { f }, plots: [{ key: 'f', label: 'Funding %', kind: 'hist', color: theme.up, colors: Array.from(f, v => (v >= 0 ? theme.up : theme.down)) }], levels: [{ v: 0.01 }] };
    },
  },
  {
    id: 'lsratio', name: 'Rapporto long/short dei conti', short: 'L/S', cat: 'Contesto oro', pane: 'sub',
    desc: 'Conti con posizione long diviso conti short sul perpetual. Valori estremi = folla sbilanciata da un lato.',
    inputs: [sel('venue', 'Venue', 'binance', ['binance', 'bybit'])],
    compute: ({ bars, chart, inp, tfMs, theme }) => {
      const dv = data.derivs(inp.venue, perpOf(chart), derivPeriod(tfMs));
      const ls = data.alignLast(bars, (dv?.ls || []) as any, tfMs);
      return { s: { ls }, plots: [{ key: 'ls', label: 'L/S', kind: 'line', color: theme.palette[2], width: 1.5 }], levels: [{ v: 1 }] };
    },
  },
  {
    id: 'takerflow', name: 'Rapporto acquisti/vendite aggressive (taker)', short: 'Taker B/S', cat: 'Contesto oro', pane: 'sub',
    desc: 'Volume dei taker in acquisto diviso volume in vendita, statistica ufficiale della venue (solo Binance).',
    inputs: [],
    compute: ({ bars, chart, tfMs, theme }) => {
      const dv = data.derivs('binance', perpOf(chart), derivPeriod(tfMs));
      const r = data.alignLast(bars, ((dv?.taker || []) as [number, number, number][]).map(([t, b, s]) => [t, s > 0 ? b / s : NaN]) as any, tfMs);
      return { s: { r }, plots: [{ key: 'r', label: 'B/S', kind: 'line', color: theme.palette[3], width: 1.5 }], levels: [{ v: 1 }] };
    },
  },
  {
    id: 'cot', name: 'COT CFTC: posizionamento sull\'oro', short: 'COT', cat: 'Contesto oro', pane: 'sub',
    desc: 'Report settimanale Commitments of Traders sull\'oro COMEX: posizione netta dei grandi speculatori (managed money) e dei produttori.',
    inputs: [sel('show', 'Mostra', 'Netto managed money', ['Netto managed money', 'Netto produttori', 'Entrambi', '% long managed money'])],
    compute: ({ bars, inp, theme }): Out => {
      const rows = data.cot() || [];
      const mm = data.alignStep(bars, rows.map(r => [r.t, r.mm_long - r.mm_short]) as any);
      const pr = data.alignStep(bars, rows.map(r => [r.t, r.prod_long - r.prod_short]) as any);
      const pct = data.alignStep(bars, rows.map(r => [r.t, (100 * r.mm_long) / Math.max(1, r.mm_long + r.mm_short)]) as any);
      if (inp.show === '% long managed money') return { s: { pct }, plots: [{ key: 'pct', label: '% long MM', kind: 'step', color: theme.palette[1], width: 1.5 }], levels: [{ v: 50 }], range: [0, 100] as [number, number] };
      const plots: any[] = [];
      if (inp.show !== 'Netto produttori') plots.push({ key: 'mm', label: 'MM netto', kind: 'step', color: theme.palette[0], width: 1.5 });
      if (inp.show !== 'Netto managed money') plots.push({ key: 'pr', label: 'Produttori netto', kind: 'step', color: theme.palette[4], width: 1.5 });
      return { s: { mm, pr }, plots, levels: [{ v: 0 }] };
    },
  },
  {
    id: 'corr', name: 'Correlazione mobile con un mercato di contesto', short: 'Corr', cat: 'Contesto oro', pane: 'sub',
    desc: 'Correlazione dei rendimenti barra per barra con DXY, argento, cambi o S&P 500. Vicino a -1 = si muovono in senso opposto.',
    inputs: [sel('sym', 'Mercato', 'DXY', ['DXY', 'XAGUSD', 'EURUSD', 'USDJPY', 'US500', 'US10Y_REAL']), num('len', 'Barre', 50, 10, 500, 1, 'int')],
    compute: ({ bars, inp, tfMs, theme }) => {
      const other = data.ctxBars(`ctx:${inp.sym}`, tfMs / 1000) || [];
      const om = new Map(other.map(b => [b.t, b.c]));
      const n = bars.length, out = T.make(n), xs: number[] = [], ys: number[] = [], idx: number[] = [];
      for (let i = 1; i < n; i++) {
        const a = om.get(bars[i].t), b = om.get(bars[i - 1].t);
        if (a === undefined || b === undefined || !(b > 0) || !(bars[i - 1].c > 0)) continue;
        xs.push(Math.log(bars[i].c / bars[i - 1].c)); ys.push(Math.log(a / b)); idx.push(i);
      }
      const L = inp.len;
      for (let k = L - 1; k < xs.length; k++) {
        let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let j = k - L + 1; j <= k; j++) { sx += xs[j]; sy += ys[j]; sxx += xs[j] * xs[j]; syy += ys[j] * ys[j]; sxy += xs[j] * ys[j]; }
        const cov = sxy / L - (sx / L) * (sy / L), vx = sxx / L - (sx / L) ** 2, vy = syy / L - (sy / L) ** 2;
        if (vx > 0 && vy > 0) out[idx[k]] = cov / Math.sqrt(vx * vy);
      }
      return { s: { c: out }, plots: [{ key: 'c', label: `ρ ${inp.sym}`, kind: 'line', color: theme.palette[1], width: 1.5 }], levels: [{ v: 0 }, { v: 0.5, dash: [2, 4] }, { v: -0.5, dash: [2, 4] }], range: [-1, 1] as [number, number] };
    },
  },
  {
    id: 'ctxline', name: 'Mercato di contesto sotto il grafico (DXY, argento…)', short: 'Contesto', cat: 'Contesto oro', pane: 'sub',
    inputs: [sel('sym', 'Mercato', 'DXY', ['DXY', 'XAGUSD', 'EURUSD', 'USDJPY', 'US500', 'US10Y', 'US10Y_REAL', 'GVZ'])],
    compute: ({ bars, inp, tfMs, theme }) => {
      const daily = inp.sym.startsWith('US10Y') || inp.sym === 'GVZ';
      const other = data.ctxBars(`ctx:${inp.sym}`, daily ? 86400 : tfMs / 1000) || [];
      const v = daily ? data.alignStep(bars, other.map(b => [b.t, b.c]) as any) : (() => { const m = new Map(other.map(b => [b.t, b.c])); return Float64Array.from(bars, b => m.get(b.t) ?? NaN); })();
      return { s: { v }, plots: [{ key: 'v', label: inp.sym, kind: daily ? 'step' : 'line', color: theme.palette[2], width: 1.5 }] };
    },
  },
  // ============================================================ order flow avanzato
  {
    id: 'tpo', name: 'Market profile (TPO) per sessione', short: 'TPO', cat: 'Volume e order flow', pane: 'main', drawBehind: true,
    desc: 'Profilo a lettere ogni 30 minuti per sessione Asia, Londra e New York (o giornaliero): POC, value area 70%, initial balance e single print.',
    inputs: [sel('mode', 'Sessioni', 'Asia / Londra / New York', ['Asia / Londra / New York', 'Giornaliero (22 UTC)']), num('row', 'Dimensione riga (0 = auto)', 0, 0, 1000, 0.1), num('period', 'Periodo TPO (minuti)', 30, 5, 240, 5, 'int'), bool('letters', 'Lettere', true)],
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
            const x = x0 + k * bw, col = single ? th.warn : inVA ? th.palette[0] : th.text3;
            g.fillStyle = hexA(col, inVA ? 0.32 : 0.14); g.fillRect(x, yT, bw - (bw > 3 ? 1 : 0), hh);
            if (inp.letters && bw >= 8 && rh >= 9) { g.fillStyle = hexA(th.text, 0.75); g.fillText(letters[p % letters.length], x + bw / 2, yT + hh / 2); }
          });
        }
        g.strokeStyle = th.warn; g.lineWidth = 1.5; let y = Math.round(d.y(s.poc)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
        g.strokeStyle = hexA(th.text2, 0.6); g.lineWidth = 1; g.setLineDash([3, 3]);
        for (const v of [s.vah, s.val]) { y = Math.round(d.y(v)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); }
        g.setLineDash([]);
        if (isFinite(s.ibHi)) { g.fillStyle = hexA(th.accent, 0.8); g.fillRect(x0 - 3, d.y(s.ibHi), 2, d.y(s.ibLo) - d.y(s.ibHi)); }
        if (s.name && span > 50) label(g, s.name, x0 + 2, d.y(s.vah) - 3, hexA(th.text2, 0.9));
      }
    },
  },
  {
    id: 'compvp', name: 'Volume profile composito multi-giorno (HVN e LVN)', short: 'VP comp.', cat: 'Volume e order flow', pane: 'main', drawBehind: true,
    desc: 'Profilo dei volumi degli ultimi N giorni con nodi ad alto volume (HVN, dove il prezzo si ferma) e a basso volume (LVN, dove il prezzo scorre).',
    inputs: [num('days', 'Giorni', 5, 1, 60, 1, 'int'), num('width', 'Larghezza %', 22, 5, 60, 1, 'int'), num('row', 'Dimensione riga (0 = auto)', 0, 0, 1000, 0.1), bool('lines', 'Linee HVN/LVN su tutto il grafico', true)],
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
        g.fillStyle = hexA(th.palette[0], inVA ? 0.34 : 0.15); g.fillRect(d.plotW - w, yA, w, hh);
      }
      const line = (p: number, col: string, dash: number[], txt: string, full: boolean) => {
        const y = Math.round(d.y(p)) + 0.5; g.strokeStyle = col; g.setLineDash(dash); g.lineWidth = 1;
        g.beginPath(); g.moveTo(full ? 0 : d.plotW - W, y); g.lineTo(d.plotW, y); g.stroke(); g.setLineDash([]);
        label(g, txt, d.plotW - W - 4, y - 1, col, 'right');
      };
      for (const p of e.hvn) line(p, hexA(th.palette[0], 0.75), [], 'HVN', inp.lines);
      for (const p of e.lvn) line(p, hexA(th.palette[4], 0.75), [5, 4], 'LVN', inp.lines);
      line(pr.poc, th.warn, [], 'POC ' + inp.days + 'g', true);
      if (d.x(e.i0) > 0) { const x = Math.round(d.x(e.i0)) + 0.5; g.strokeStyle = hexA(th.text3, 0.5); g.setLineDash([2, 4]); g.beginPath(); g.moveTo(x, d.top); g.lineTo(x, d.top + d.height); g.stroke(); g.setLineDash([]); }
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
  },
  {
    id: 'liqs', name: 'Liquidazioni dei perpetual (reali)', short: 'Liquidazioni', cat: 'Liquidazioni', pane: 'main', needsLiq: true,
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
  },
  {
    id: 'liqmap', name: 'Mappa stimata dei livelli di liquidazione', short: 'Liq map', cat: 'Liquidazioni', pane: 'main', drawBehind: true,
    desc: 'Stima dove si trovano le liquidazioni: ogni aumento di open interest apre posizioni al prezzo corrente, con leve 10×–100×. I livelli spariscono quando il prezzo li tocca. È una stima, non un dato della venue.',
    inputs: [sel('venue', 'Open interest da', 'binance', ['binance', 'bybit']), num('minLev', 'Leva minima considerata', 10, 2, 100, 1, 'int'), num('contrast', 'Contrasto', 1, 0.3, 3, 0.1)],
    compute: ({ bars, chart, inp, tfMs }) => {
      const dv = data.derivs(inp.venue, perpOf(chart), derivPeriod(tfMs)), cut = chart.replayT ?? Infinity;
      return { s: {}, plots: [], extra: liqLevels(bars, tfMs, ((dv?.oi || []) as any[]).filter(r => r[0] < cut), (dv?.taker || []) as any, inp) };
    },
    draw: (d, out, inp) => {
      const g = d.g, c = d.chart, levs = out.extra as ReturnType<typeof liqLevels>; if (!levs.length) return;
      const row = Math.max(c.autoRow(), (c.sym?.tick || 0.01) * 5), bars = c.bars;
      // griglia tempo x prezzo: somma dei livelli ancora attivi in ogni barra visibile
      const cols: Map<number, number>[] = [], all: number[] = [];
      for (let i = d.from; i <= d.to; i++) {
        const t = bars[i]?.t; if (t === undefined) { cols.push(new Map()); continue; }
        const m = new Map<number, number>();
        for (const L of levs) if (L.t0 <= t && (L.t1 === null || L.t1 > t)) { const r = Math.floor(L.p / row); m.set(r, (m.get(r) || 0) + L.w); }
        m.forEach(v => all.push(v)); cols.push(m);
      }
      all.sort((x, y) => x - y);
      const cap = (all[Math.floor((all.length - 1) * 0.97)] || 1) / inp.contrast;
      cols.forEach((m, k) => {
        const x = d.x(d.from + k) - d.bs / 2;
        m.forEach((v, r) => {
          const q = Math.min(1, v / cap); if (q < 0.1) return;
          const yT = d.y((r + 1) * row), yB = d.y(r * row);
          g.fillStyle = heat(q, 0.7, 0); g.fillRect(x, yT, Math.ceil(d.bs), Math.max(1, yB - yT));
        });
      });
      const active = new Map<number, number>();
      for (const L of levs) if (L.t1 === null) { const r = Math.floor(L.p / row); active.set(r, (active.get(r) || 0) + L.w); }
      const top = [...active.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      for (const [r, w] of top) { const y = d.y((r + 0.5) * row); if (y > d.top && y < d.top + d.height) label(g, `liq ${fmtVol(w)}`, d.plotW - 4, y - 2, d.theme.warn, 'right'); }
    },
  },
  // ============================================================ volatilità e opzioni
  {
    id: 'gexlv', name: 'Livelli opzioni: gamma zero, call wall, put wall, max pain', short: 'GEX', cat: 'Volatilità e opzioni', pane: 'main',
    desc: 'Dalle opzioni sull\'ETF GLD (CBOE, ritardo ~15 min) riportate in prezzi XAUUSD. Sopra il gamma zero i market maker frenano il prezzo, sotto lo spingono. Call e put wall fanno spesso da resistenza e supporto.',
    inputs: [bool('flip', 'Gamma zero (flip)', true), bool('walls', 'Call wall e put wall', true), num('top', 'Altri strike con più gamma', 4, 0, 6, 1, 'int'), bool('pain', 'Max pain (scadenza ~30g)', true)],
    compute: ({ inp }) => {
      const o = data.options(); if (!o?.ok) return { s: {}, plots: [], extra: [] };
      const lv: { p: number; label: string; kind: string; w: number }[] = [], g = o.gex;
      if (inp.flip && g.flip_x) lv.push({ p: g.flip_x, label: 'Gamma zero', kind: 'flip', w: 1.6 });
      if (inp.walls && g.call_wall_x) lv.push({ p: g.call_wall_x, label: 'Call wall', kind: 'call', w: 1.6 });
      if (inp.walls && g.put_wall_x) lv.push({ p: g.put_wall_x, label: 'Put wall', kind: 'put', w: 1.6 });
      const maxAbs = Math.max(1, ...g.top.map((t: any) => Math.abs(t.net)));
      for (const t of g.top.slice(0, inp.top)) if (t.x && !lv.some(l => Math.abs(l.p - t.x) < 0.5)) lv.push({ p: t.x, label: `GEX ${t.net >= 0 ? '+' : '−'}${fmtVol(Math.abs(t.net))}`, kind: t.net >= 0 ? 'pos' : 'neg', w: 0.6 + Math.abs(t.net) / maxAbs });
      if (inp.pain && o.expiries.length) { const e = o.expiries.reduce((a: any, b: any) => (Math.abs(b.dte - 30) < Math.abs(a.dte - 30) ? b : a)); if (e.max_pain_x) lv.push({ p: e.max_pain_x, label: `Max pain ${e.exp.slice(4, 6)}/${e.exp.slice(2, 4)}`, kind: 'pain', w: 1 }); }
      return { s: {}, plots: [], extra: lv };
    },
    scaleRange: () => null,
    draw: (d, out) => {
      const g = d.g, th = d.theme;
      const col: Record<string, string> = { flip: th.warn, call: th.palette[3], put: th.palette[4], pos: th.palette[3], neg: th.palette[4], pain: th.text2 };
      const used: number[] = [];
      for (const l of [...out.extra].sort((a: any, b: any) => b.p - a.p)) {
        const y = Math.round(d.y(l.p)) + 0.5; if (y < d.top || y > d.top + d.height) continue;
        let ly = y - 2; while (used.some(u => Math.abs(u - ly) < 12)) ly += 12; used.push(ly);
        g.strokeStyle = hexA(col[l.kind], l.kind === 'pos' || l.kind === 'neg' ? 0.55 : 0.9); g.lineWidth = l.w;
        g.setLineDash(l.kind === 'pain' ? [2, 4] : l.kind === 'flip' ? [8, 4] : l.kind === 'pos' || l.kind === 'neg' ? [3, 3] : []);
        g.beginPath(); g.moveTo(0, y); g.lineTo(d.plotW, y); g.stroke(); g.setLineDash([]);
        label(g, l.label, d.plotW - 6, ly, col[l.kind], 'right');
      }
    },
  },
  {
    id: 'expmove', name: 'Movimento atteso dalle opzioni (bande 1σ e 2σ)', short: 'Exp. move', cat: 'Volatilità e opzioni', pane: 'main',
    desc: 'Range che le opzioni prezzano per la giornata o la settimana, centrato sull\'apertura (22:00 UTC). Il prezzo resta dentro la banda 1σ circa due volte su tre.',
    inputs: [sel('period', 'Periodo', 'Giornaliero', ['Giornaliero', 'Settimanale']), sel('src', 'Volatilità da', 'Opzioni GLD (IV ATM 30g)', ['Opzioni GLD (IV ATM 30g)', 'GVZ']), bool('two', 'Mostra anche 2σ', true)],
    compute: ({ bars, inp }) => {
      let iv: number | null = null;
      if (inp.src === 'GVZ') { const gv = data.ctxBars('ctx:GVZ', 86400, 30); if (gv?.length) iv = gv[gv.length - 1].c / 100; }
      else { const o = data.options(); if (o?.ok && o.expiries.length) iv = o.expiries.reduce((a: any, b: any) => (Math.abs(b.dte - 30) < Math.abs(a.dte - 30) ? b : a)).atm_iv; }
      const n = bars.length, up1 = T.make(n), dn1 = T.make(n), up2 = T.make(n), dn2 = T.make(n);
      if (iv) {
        const week = inp.period === 'Settimanale', yrs = week ? 5 / 252 : 1 / 252;
        let key = -1, open = NaN;
        for (let i = 0; i < n; i++) {
          const t = bars[i].t + 2 * H, k = week ? Math.floor((t / DAY + 3) / 7) : Math.floor(t / DAY);
          if (k !== key) { key = k; open = bars[i].o; }
          const em = open * iv * Math.sqrt(yrs);
          up1[i] = open + em; dn1[i] = open - em; up2[i] = open + 2 * em; dn2[i] = open - 2 * em;
        }
      }
      const plots: any[] = [{ key: 'u1', label: '+1σ', kind: 'step', color: '#3FA9F5', width: 1.2, scale: false }, { key: 'd1', label: '−1σ', kind: 'step', color: '#3FA9F5', width: 1.2, scale: false }];
      if (inp.two) plots.push({ key: 'u2', label: '+2σ', kind: 'step', color: '#3FA9F5', width: 1, dash: [4, 4], scale: false, legend: false }, { key: 'd2', label: '−2σ', kind: 'step', color: '#3FA9F5', width: 1, dash: [4, 4], scale: false, legend: false });
      return { s: { u1: up1, d1: dn1, u2: up2, d2: dn2 }, plots, fills: [{ a: 'u1', b: 'd1', color: 'rgba(63,169,245,0.05)' }] };
    },
  },
  {
    id: 'ivrank', name: 'Volatilità implicita dell\'oro (GVZ) e IV rank', short: 'GVZ', cat: 'Volatilità e opzioni', pane: 'sub',
    desc: 'GVZ = volatilità a 30 giorni che le opzioni prezzano sull\'oro. IV rank = dove si trova rispetto a minimo e massimo dell\'ultimo anno (0 = minimo, 100 = massimo).',
    inputs: [sel('show', 'Mostra', 'GVZ', ['GVZ', 'IV rank 1 anno'])],
    compute: ({ bars, inp, theme }): Out => {
      const gv = data.ctxBars('ctx:GVZ', 86400, 800) || [];
      if (inp.show === 'GVZ') return { s: { v: data.alignStep(bars, gv.map(b => [b.t, b.c]) as any) }, plots: [{ key: 'v', label: 'GVZ', kind: 'step', color: theme.palette[2], width: 1.5 }] };
      const rk = gv.map((b, i) => { const w = gv.slice(Math.max(0, i - 251), i + 1).map(x => x.c), lo = Math.min(...w), hi = Math.max(...w); return [b.t, hi > lo ? (100 * (b.c - lo)) / (hi - lo) : 50]; });
      return { s: { r: data.alignStep(bars, rk as any) }, plots: [{ key: 'r', label: 'IV rank', kind: 'step', color: theme.palette[2], width: 1.5 }], levels: [{ v: 80 }, { v: 20 }], range: [0, 100] as [number, number] };
    },
  },
  {
    id: 'vrp', name: 'Premio di volatilità: implicita (GVZ) contro realizzata', short: 'Vol. premium', cat: 'Volatilità e opzioni', pane: 'sub',
    desc: 'Volatilità realizzata dell\'oro (annualizzata dalle barre del grafico) contro quella implicita del GVZ. Implicita molto sopra la realizzata = opzioni care; sotto = il mercato si muove più di quanto le opzioni prezzano.',
    inputs: [num('len', 'Barre per la realizzata', 40, 10, 500, 1, 'int'), bool('diff', 'Mostra la differenza', true)],
    compute: ({ bars, inp, tfMs, theme }): Out => {
      const n = bars.length, rv = T.make(n), perYear = (252 * 23 * 3600_000) / Math.min(tfMs, DAY);
      const r = T.make(n); for (let i = 1; i < n; i++) r[i] = Math.log(bars[i].c / bars[i - 1].c);
      const sd = T.stdev(r, inp.len); for (let i = 0; i < n; i++) rv[i] = sd[i] * Math.sqrt(perYear) * 100;
      const gv = data.ctxBars('ctx:GVZ', 86400, 800) || [], iv = data.alignStep(bars, gv.map(b => [b.t, b.c]) as any);
      const diff = T.make(n); for (let i = 0; i < n; i++) diff[i] = iv[i] - rv[i];
      const plots: any[] = [{ key: 'iv', label: 'Implicita', kind: 'step', color: theme.palette[2], width: 1.5 }, { key: 'rv', label: 'Realizzata', kind: 'line', color: theme.palette[0], width: 1.5 }];
      if (inp.diff) plots.push({ key: 'd', label: 'Premio', kind: 'hist', color: hexA(theme.text2, 0.35), colors: Array.from(diff, v => (v >= 0 ? hexA(theme.up, 0.3) : hexA(theme.down, 0.3))) });
      return { s: { iv, rv, d: diff }, plots, levels: [{ v: 0 }] };
    },
  },
];