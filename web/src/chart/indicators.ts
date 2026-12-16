/* Libreria indicatori di Kairos. Ogni indicatore e' un oggetto IndDef: input, calcolo, disegno opzionale. */
import type { Bar } from '../types';
import { fmtVol, hexA } from '../util';
import type { DrawCtx, IndDef, Input, Out } from './plugin';
import { EXTRA_INDICATORS } from './indicators2';
import * as T from './ta';

const color = (def: string, label = 'Colore'): Input => ({ key: 'color', label, type: 'color', def });
const len = (def: number, key = 'len', label = 'Periodo'): Input => ({ key, label, type: 'int', def, min: 1, max: 2000 });
const source: Input = { key: 'src', label: 'Sorgente', type: 'select', def: 'close', options: ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] };
const H = 3600_000, DAY = 86_400_000;
const dayKey = (t: number, startH: number) => Math.floor((t + (24 - startH) * H) / DAY);

function maDef(id: string, kind: string, name: string, def: number): IndDef {
  return {
    id, name, short: kind, cat: 'Medie mobili', pane: 'main',
    inputs: [len(def), source, color('#5B8CFF'), { key: 'width', label: 'Spessore', type: 'float', def: 1.5, min: 0.5, max: 5, step: 0.5 }],
    compute: ({ bars, inp }) => ({ s: { v: T.ma(kind, T.src(bars, inp.src), inp.len, bars) }, plots: [{ key: 'v', label: kind, kind: 'line', color: inp.color, width: inp.width }] }),
  };
}

function sessionProfiles(c: any, startH: number) {
  const bars: Bar[] = c.bars, out: { i0: number; i1: number; poc: number; vah: number; val: number }[] = [];
  let i0 = 0;
  for (let i = 1; i <= bars.length; i++) {
    if (i === bars.length || dayKey(bars[i].t, startH) !== dayKey(bars[i0].t, startH)) {
      const pr = c.profile(i0, i - 1);
      if (pr) out.push({ i0, i1: i - 1, poc: pr.poc, vah: pr.vah, val: pr.val });
      i0 = i;
    }
  }
  return out;
}

function heat(q: number): string {
  // rampa sequenziale: blu scuro -> ciano -> giallo
  const t = Math.min(1, Math.max(0, q));
  const stops = [[30, 58, 138], [34, 211, 238], [253, 224, 71]];
  const k = t < 0.5 ? 0 : 1, f = t < 0.5 ? t / 0.5 : (t - 0.5) / 0.5;
  const a = stops[k], b = stops[k + 1];
  return `rgba(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)},${0.15 + 0.75 * t})`;
}

export const INDICATORS: IndDef[] = [
  // ------------------------------------------------------------ medie mobili
  maDef('sma', 'SMA', 'Media mobile semplice (SMA)', 50),
  maDef('ema', 'EMA', 'Media mobile esponenziale (EMA)', 21),
  maDef('wma', 'WMA', 'Media mobile ponderata (WMA)', 20),
  maDef('hma', 'HMA', 'Media mobile di Hull (HMA)', 21),
  maDef('vwma', 'VWMA', 'Media mobile ponderata per volume (VWMA)', 20),
  maDef('dema', 'DEMA', 'Media esponenziale doppia (DEMA)', 21),
  maDef('tema', 'TEMA', 'Media esponenziale tripla (TEMA)', 21),
  {
    id: 'ribbon', name: 'Ribbon di medie esponenziali', short: 'Ribbon', cat: 'Medie mobili', pane: 'main',
    inputs: [{ key: 'first', label: 'Primo periodo', type: 'int', def: 8 }, { key: 'step', label: 'Passo', type: 'int', def: 8 }, { key: 'n', label: 'Numero medie', type: 'int', def: 6, min: 2, max: 12 }],
    compute: ({ bars, inp }) => {
      const c = T.src(bars, 'close'), s: Record<string, T.S> = {}, plots: Out['plots'] = [];
      for (let k = 0; k < inp.n; k++) {
        const p = inp.first + k * inp.step; s['e' + k] = T.ema(c, p);
        const f = k / Math.max(1, inp.n - 1);
        plots.push({ key: 'e' + k, label: 'EMA ' + p, kind: 'line', color: `hsl(${210 - f * 170},85%,${60 - f * 8}%)`, width: 1.2, legend: false });
      }
      return { s, plots };
    },
  },
  {
    id: 'macross', name: 'Incrocio di medie con segnali', short: 'Cross', cat: 'Medie mobili', pane: 'main',
    inputs: [len(9, 'fast', 'Veloce'), len(21, 'slow', 'Lenta'), { key: 'kind', label: 'Tipo', type: 'select', def: 'EMA', options: ['SMA', 'EMA', 'WMA', 'HMA'] }],
    compute: ({ bars, inp, theme }) => {
      const c = T.src(bars, 'close'), f = T.ma(inp.kind, c, inp.fast), s = T.ma(inp.kind, c, inp.slow), sig: number[] = [];
      for (let i = 1; i < bars.length; i++) {
        if (f[i - 1] <= s[i - 1] && f[i] > s[i]) sig.push(i); else if (f[i - 1] >= s[i - 1] && f[i] < s[i]) sig.push(-i);
      }
      return { s: { f, s }, plots: [{ key: 'f', label: 'Veloce', kind: 'line', color: theme.palette[0] }, { key: 's', label: 'Lenta', kind: 'line', color: theme.palette[1] }], extra: sig };
    },
    draw: (d, out) => {
      const g = d.g, bars = d.chart.bars as Bar[];
      for (const k of out.extra as number[]) {
        const i = Math.abs(k); if (i < d.from || i > d.to) continue;
        const up = k > 0, x = d.x(i), y = d.y(up ? bars[i].l : bars[i].h) + (up ? 12 : -12);
        g.fillStyle = up ? d.theme.up : d.theme.down; g.beginPath();
        if (up) { g.moveTo(x, y - 6); g.lineTo(x - 5, y + 3); g.lineTo(x + 5, y + 3); } else { g.moveTo(x, y + 6); g.lineTo(x - 5, y - 3); g.lineTo(x + 5, y - 3); }
        g.fill();
      }
    },
  },
  // ------------------------------------------------------------ bande e canali
  {
    id: 'bb', name: 'Bande di Bollinger', short: 'BB', cat: 'Bande e canali', pane: 'main',
    inputs: [len(20), { key: 'mult', label: 'Deviazioni', type: 'float', def: 2, step: 0.1 }, source, color('#22C3D6')],
    compute: ({ bars, inp }) => {
      const x = T.src(bars, inp.src), m = T.sma(x, inp.len), sd = T.stdev(x, inp.len), up = T.make(bars.length), dn = T.make(bars.length);
      for (let i = 0; i < bars.length; i++) { up[i] = m[i] + inp.mult * sd[i]; dn[i] = m[i] - inp.mult * sd[i]; }
      return { s: { m, up, dn }, plots: [{ key: 'up', label: 'Sup', kind: 'line', color: inp.color, width: 1 }, { key: 'm', label: 'Media', kind: 'line', color: hexA(inp.color, 0.7), width: 1, dash: [4, 3] }, { key: 'dn', label: 'Inf', kind: 'line', color: inp.color, width: 1 }], fills: [{ a: 'up', b: 'dn', color: hexA(inp.color, 0.06) }] };
    },
  },
  {
    id: 'keltner', name: 'Canali di Keltner', short: 'KC', cat: 'Bande e canali', pane: 'main',
    inputs: [len(20), { key: 'mult', label: 'Moltiplicatore ATR', type: 'float', def: 2, step: 0.1 }, len(10, 'atr', 'Periodo ATR'), color('#B07CFF')],
    compute: ({ bars, inp }) => {
      const m = T.ema(T.src(bars, 'close'), inp.len), a = T.atr(bars, inp.atr), up = T.make(bars.length), dn = T.make(bars.length);
      for (let i = 0; i < bars.length; i++) { up[i] = m[i] + inp.mult * a[i]; dn[i] = m[i] - inp.mult * a[i]; }
      return { s: { m, up, dn }, plots: [{ key: 'up', label: 'Sup', kind: 'line', color: inp.color, width: 1 }, { key: 'm', label: 'Media', kind: 'line', color: hexA(inp.color, 0.6), width: 1 }, { key: 'dn', label: 'Inf', kind: 'line', color: inp.color, width: 1 }], fills: [{ a: 'up', b: 'dn', color: hexA(inp.color, 0.05) }] };
    },
  },
  {
    id: 'donchian', name: 'Canali di Donchian', short: 'DC', cat: 'Bande e canali', pane: 'main',
    inputs: [len(20), color('#FF8F4A')],
    compute: ({ bars, inp }) => {
      const up = T.highest(T.src(bars, 'high'), inp.len), dn = T.lowest(T.src(bars, 'low'), inp.len), m = T.make(bars.length);
      for (let i = 0; i < bars.length; i++) m[i] = (up[i] + dn[i]) / 2;
      return { s: { up, m, dn }, plots: [{ key: 'up', label: 'Max', kind: 'line', color: inp.color, width: 1 }, { key: 'm', label: 'Medio', kind: 'line', color: hexA(inp.color, 0.5), width: 1, dash: [3, 3] }, { key: 'dn', label: 'Min', kind: 'line', color: inp.color, width: 1 }], fills: [{ a: 'up', b: 'dn', color: hexA(inp.color, 0.05) }] };
    },
  },
  {
    id: 'envelope', name: 'Envelope percentuale', short: 'Env', cat: 'Bande e canali', pane: 'main',
    inputs: [len(20), { key: 'pct', label: 'Percentuale', type: 'float', def: 0.5, step: 0.05 }, color('#9BD35A')],
    compute: ({ bars, inp }) => {
      const m = T.sma(T.src(bars, 'close'), inp.len), up = m.map(v => v * (1 + inp.pct / 100)) as T.S, dn = m.map(v => v * (1 - inp.pct / 100)) as T.S;
      return { s: { up, m, dn }, plots: [{ key: 'up', label: 'Sup', kind: 'line', color: inp.color, width: 1 }, { key: 'm', label: 'Media', kind: 'line', color: hexA(inp.color, 0.5), width: 1 }, { key: 'dn', label: 'Inf', kind: 'line', color: inp.color, width: 1 }] };
    },
  },
  // ------------------------------------------------------------ trend
  {
    id: 'supertrend', name: 'Supertrend', short: 'ST', cat: 'Trend', pane: 'main',
    inputs: [len(10, 'len', 'Periodo ATR'), { key: 'mult', label: 'Moltiplicatore', type: 'float', def: 3, step: 0.1 }],
    compute: ({ bars, inp, theme }) => {
      const st = T.supertrend(bars, inp.len, inp.mult), colors = Array.from(st.dir, d => (d === 1 ? theme.up : d === -1 ? theme.down : null));
      return { s: { line: st.line }, plots: [{ key: 'line', label: 'Supertrend', kind: 'line', color: theme.up, colors, width: 1.75 }] };
    },
  },
  {
    id: 'psar', name: 'Parabolic SAR', short: 'SAR', cat: 'Trend', pane: 'main',
    inputs: [{ key: 'start', label: 'Inizio', type: 'float', def: 0.02, step: 0.01 }, { key: 'inc', label: 'Incremento', type: 'float', def: 0.02, step: 0.01 }, { key: 'max', label: 'Massimo', type: 'float', def: 0.2, step: 0.01 }, color('#F5A524')],
    compute: ({ bars, inp }) => ({ s: { v: T.psar(bars, inp.start, inp.inc, inp.max) }, plots: [{ key: 'v', label: 'SAR', kind: 'dots', color: inp.color }] }),
  },
  {
    id: 'ichimoku', name: 'Ichimoku Kinko Hyo', short: 'Ichimoku', cat: 'Trend', pane: 'main',
    inputs: [len(9, 'tk', 'Tenkan'), len(26, 'kj', 'Kijun'), len(52, 'sb', 'Senkou B'), len(26, 'off', 'Spostamento')],
    compute: ({ bars, inp, theme }) => {
      const hi = T.src(bars, 'high'), lo = T.src(bars, 'low'), mid = (p: number) => { const h = T.highest(hi, p), l = T.lowest(lo, p); return h.map((v, i) => (v + l[i]) / 2) as T.S; };
      const tk = mid(inp.tk), kj = mid(inp.kj), sa = tk.map((v, i) => (v + kj[i]) / 2) as T.S, sb = mid(inp.sb);
      const chikou = T.make(bars.length); for (let i = 0; i + inp.off < bars.length; i++) chikou[i] = bars[i + inp.off].c;
      return { s: { tk, kj, chikou, sa, sb }, plots: [{ key: 'tk', label: 'Tenkan', kind: 'line', color: '#22C3D6', width: 1 }, { key: 'kj', label: 'Kijun', kind: 'line', color: '#E5484D', width: 1 }, { key: 'chikou', label: 'Chikou', kind: 'line', color: hexA(theme.text2, 0.7), width: 1, legend: false }], extra: { sa, sb, off: inp.off } };
    },
    draw: (d, out) => {
      const { sa, sb, off } = out.extra, g = d.g, n = sa.length;
      for (let i = Math.max(1, d.from - off); i < Math.min(n, d.to + 1); i++) {
        if (!isFinite(sa[i]) || !isFinite(sb[i - 1])) continue;
        const x0 = d.x(i - 1 + off), x1 = d.x(i + off);
        g.fillStyle = sa[i] >= sb[i] ? 'rgba(43,182,115,0.12)' : 'rgba(229,72,77,0.12)';
        g.beginPath(); g.moveTo(x0, d.y(sa[i - 1])); g.lineTo(x1, d.y(sa[i])); g.lineTo(x1, d.y(sb[i])); g.lineTo(x0, d.y(sb[i - 1])); g.closePath(); g.fill();
      }
      for (const [s, col] of [[sa, '#2BB673'], [sb, '#E5484D']] as [T.S, string][]) {
        g.strokeStyle = hexA(col, 0.7); g.lineWidth = 1; g.beginPath(); let on = false;
        for (let i = Math.max(0, d.from - off); i < Math.min(n, d.to + 1); i++) { if (!isFinite(s[i])) continue; const x = d.x(i + off), y = d.y(s[i]); on ? g.lineTo(x, y) : g.moveTo(x, y); on = true; }
        g.stroke();
      }
    },
    scaleRange: (out, from, to) => {
      const { sa, sb, off } = out.extra; let lo = Infinity, hi = -Infinity;
      for (let i = Math.max(0, from - off); i <= Math.min(sa.length - 1, to - off); i++) for (const v of [sa[i], sb[i]]) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      return isFinite(lo) ? [lo, hi] : null;
    },
  },
  {
    id: 'zigzag', name: 'Zig Zag', short: 'ZZ', cat: 'Trend', pane: 'main',
    inputs: [{ key: 'pct', label: 'Deviazione %', type: 'float', def: 0.3, step: 0.05 }, color('#E6E8EB')],
    compute: ({ bars, inp }) => ({ s: {}, plots: [], extra: { pts: T.zigzag(bars, inp.pct), color: inp.color } }),
    draw: (d, out) => {
      const pts = out.extra.pts as { i: number; p: number; hi: boolean }[], g = d.g;
      g.strokeStyle = out.extra.color; g.lineWidth = 1.25; g.beginPath();
      pts.forEach((p, k) => { const x = d.x(p.i), y = d.y(p.p); k ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
      g.font = '10px Inter, sans-serif'; g.textAlign = 'center'; g.fillStyle = d.theme.text2;
      pts.forEach(p => { if (p.i >= d.from && p.i <= d.to) g.fillText(p.hi ? 'H' : 'L', d.x(p.i), d.y(p.p) + (p.hi ? -6 : 13)); });
    },
  },
  // ------------------------------------------------------------ VWAP e livelli
  {
    id: 'vwap', name: 'VWAP con bande di deviazione', short: 'VWAP', cat: 'VWAP e livelli', pane: 'main',
    inputs: [{ key: 'anchor', label: 'Ancoraggio', type: 'select', def: 'Sessione', options: ['Sessione', 'Settimana'] },
      { key: 'start', label: 'Inizio sessione (ora UTC)', type: 'int', def: 22, min: 0, max: 23 },
      { key: 'b1', label: 'Banda 1 (σ)', type: 'float', def: 1, step: 0.5 }, { key: 'b2', label: 'Banda 2 (σ)', type: 'float', def: 2, step: 0.5 }, color('#F5A524')],
    compute: ({ bars, inp }) => {
      const shift = (24 - inp.start) * H, anchorMs = inp.anchor === 'Settimana' ? 7 * DAY : DAY;
      const shifted = bars.map(b => ({ ...b, t: b.t + shift + (inp.anchor === 'Settimana' ? 3 * DAY : 0) }));
      const r = T.vwapSession(shifted, anchorMs, [inp.b1, inp.b2].filter(x => x > 0));
      const s: Record<string, T.S> = { v: r.vwap }; const plots: Out['plots'] = [{ key: 'v', label: 'VWAP', kind: 'line', color: inp.color, width: 1.75 }];
      r.up.forEach((u, k) => { s['u' + k] = u; s['d' + k] = r.dn[k]; plots.push({ key: 'u' + k, label: '+σ', kind: 'line', color: hexA(inp.color, 0.55), width: 1, dash: [4, 3], legend: false, scale: false }, { key: 'd' + k, label: '-σ', kind: 'line', color: hexA(inp.color, 0.55), width: 1, dash: [4, 3], legend: false, scale: false }); });
      // interrompe le linee al cambio di sessione invece di collegarle con un salto verticale
      for (let i = 1; i < bars.length; i++) if (Math.floor(shifted[i].t / anchorMs) !== Math.floor(shifted[i - 1].t / anchorMs)) for (const k in s) s[k][i - 1] = NaN;
      return { s, plots, fills: r.up.length ? [{ a: 'u0', b: 'd0', color: hexA(inp.color, 0.04) }] : [] };
    },
  },
  {
    id: 'pivots', name: 'Pivot point giornalieri', short: 'Pivot', cat: 'VWAP e livelli', pane: 'main',
    inputs: [{ key: 'type', label: 'Tipo', type: 'select', def: 'Classici', options: ['Classici', 'Fibonacci', 'Camarilla'] }, { key: 'start', label: 'Inizio giornata (ora UTC)', type: 'int', def: 22, min: 0, max: 23 }],
    compute: ({ bars, inp }) => {
      const days: { i0: number; i1: number; lv: Record<string, number> }[] = [];
      let i0 = 0, ph = NaN, pl = NaN, pc = NaN, hh = -Infinity, ll = Infinity;
      for (let i = 0; i <= bars.length; i++) {
        const newDay = i === bars.length || (i > 0 && dayKey(bars[i].t, inp.start) !== dayKey(bars[i - 1].t, inp.start));
        if (newDay) {
          if (isFinite(ph)) {
            const P = (ph + pl + pc) / 3, R = ph - pl, lv: Record<string, number> = { P };
            if (inp.type === 'Fibonacci') Object.assign(lv, { R1: P + 0.382 * R, R2: P + 0.618 * R, R3: P + R, S1: P - 0.382 * R, S2: P - 0.618 * R, S3: P - R });
            else if (inp.type === 'Camarilla') Object.assign(lv, { R1: pc + R * 1.1 / 12, R2: pc + R * 1.1 / 6, R3: pc + R * 1.1 / 4, S1: pc - R * 1.1 / 12, S2: pc - R * 1.1 / 6, S3: pc - R * 1.1 / 4 });
            else Object.assign(lv, { R1: 2 * P - pl, S1: 2 * P - ph, R2: P + R, S2: P - R, R3: ph + 2 * (P - pl), S3: pl - 2 * (ph - P) });
            days.push({ i0, i1: i - 1, lv });
          }
          if (i < bars.length) { if (i > 0) { ph = hh; pl = ll; pc = bars[i - 1].c; } hh = -Infinity; ll = Infinity; i0 = i; }
        }
        if (i < bars.length) { hh = Math.max(hh, bars[i].h); ll = Math.min(ll, bars[i].l); }
      }
      return { s: {}, plots: [], extra: days };
    },
    draw: (d, out) => {
      const g = d.g; g.font = '10px Inter, sans-serif'; g.textBaseline = 'bottom'; g.textAlign = 'left';
      for (const day of out.extra) {
        if (day.i1 < d.from || day.i0 > d.to) continue;
        const x0 = d.x(day.i0) - d.bs / 2, x1 = d.x(day.i1) + d.bs / 2;
        for (const [k, v] of Object.entries(day.lv) as [string, number][]) {
          const col = k === 'P' ? d.theme.warn : k.startsWith('R') ? d.theme.down : d.theme.up;
          g.strokeStyle = hexA(col, 0.65); g.lineWidth = 1; g.beginPath(); const y = Math.round(d.y(v)) + 0.5; g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
          g.fillStyle = hexA(col, 0.9); g.fillText(k, x0 + 3, y - 1);
        }
      }
    },
  },
  {
    id: 'prevlevels', name: 'Livelli del giorno e della settimana precedenti', short: 'PDH/PDL', cat: 'VWAP e livelli', pane: 'main',
    inputs: [{ key: 'start', label: 'Inizio giornata (ora UTC)', type: 'int', def: 22, min: 0, max: 23 }, { key: 'week', label: 'Mostra settimana', type: 'bool', def: true }],
    compute: ({ bars, inp }) => {
      const lv: { k: string; v: number; i0: number }[] = [];
      if (!bars.length) return { s: {}, plots: [], extra: lv };
      const last = dayKey(bars[bars.length - 1].t, inp.start);
      let ph = -Infinity, pl = Infinity, pc = NaN, i0 = bars.length;
      for (let i = bars.length - 1; i >= 0; i--) {
        const k = dayKey(bars[i].t, inp.start);
        if (k === last) { i0 = i; continue; }
        if (k === last - 1 || (k < last && !isFinite(pc))) {
          if (!isFinite(pc)) pc = bars[i].c;
          if (k !== dayKey(bars[Math.min(i + 1, bars.length - 1)].t, inp.start) && isFinite(ph) && ph > -Infinity && k < last - 1) break;
          ph = Math.max(ph, bars[i].h); pl = Math.min(pl, bars[i].l);
        } else if (k < last - 1 && isFinite(ph) && ph > -Infinity) break;
      }
      if (ph > -Infinity) lv.push({ k: 'PDH', v: ph, i0 }, { k: 'PDL', v: pl, i0 }, { k: 'PDC', v: pc, i0 });
      if (inp.week) {
        const wk = (t: number) => Math.floor((t + (24 - inp.start) * H + 3 * DAY) / (7 * DAY));
        const lw = wk(bars[bars.length - 1].t); let wh = -Infinity, wl = Infinity, wi = bars.length;
        for (let i = bars.length - 1; i >= 0; i--) { const k = wk(bars[i].t); if (k === lw) { wi = i; continue; } if (k === lw - 1) { wh = Math.max(wh, bars[i].h); wl = Math.min(wl, bars[i].l); } else if (k < lw - 1) break; }
        if (wh > -Infinity) lv.push({ k: 'PWH', v: wh, i0: wi }, { k: 'PWL', v: wl, i0: wi });
      }
      return { s: {}, plots: [], extra: lv };
    },
    draw: (d, out) => {
      const g = d.g; g.font = '10px Inter, sans-serif'; g.textBaseline = 'bottom';
      for (const l of out.extra) {
        const col = l.k.endsWith('H') ? d.theme.down : l.k.endsWith('L') ? d.theme.up : d.theme.text2;
        const y = Math.round(d.y(l.v)) + 0.5, x0 = Math.max(0, d.x(l.i0) - d.bs / 2);
        g.strokeStyle = hexA(col, 0.8); g.setLineDash(l.k.startsWith('PW') ? [8, 4] : [3, 3]); g.lineWidth = 1;
        g.beginPath(); g.moveTo(x0, y); g.lineTo(d.plotW, y); g.stroke(); g.setLineDash([]);
        g.fillStyle = col; g.textAlign = 'right'; g.fillText(l.k, d.plotW - 4, y - 2);
      }
    },
    scaleRange: () => null,
  },
  {
    id: 'sessions', name: 'Sessioni Asia, Londra, New York', short: 'Sessioni', cat: 'VWAP e livelli', pane: 'main', drawBehind: true,
    inputs: [{ key: 'asia', label: 'Asia (UTC, es. 0-8)', type: 'select', def: '0-8', options: ['23-8', '0-8', '0-9', '1-9'] },
      { key: 'ldn', label: 'Londra (UTC)', type: 'select', def: '7-16', options: ['7-16', '8-16', '8-17'] },
      { key: 'ny', label: 'New York (UTC)', type: 'select', def: '13-21', options: ['12-21', '13-21', '13-22', '14-21'] }],
    compute: ({ bars, inp }) => {
      const defs = [['Asia', inp.asia, '#B07CFF'], ['Londra', inp.ldn, '#5B8CFF'], ['New York', inp.ny, '#F5A524']] as const;
      const boxes: { name: string; col: string; i0: number; i1: number; hi: number; lo: number }[] = [];
      for (const [name, rng, col] of defs) {
        const [a, b] = rng.split('-').map(Number);
        let cur: any = null;
        for (let i = 0; i < bars.length; i++) {
          const h = new Date(bars[i].t).getUTCHours() + new Date(bars[i].t).getUTCMinutes() / 60;
          const inS = a < b ? h >= a && h < b : h >= a || h < b;
          const dk = dayKey(bars[i].t, a < b ? 0 : a);
          if (inS) {
            if (!cur || cur.dk !== dk) { if (cur) boxes.push(cur); cur = { name, col, i0: i, i1: i, hi: bars[i].h, lo: bars[i].l, dk }; }
            else { cur.i1 = i; cur.hi = Math.max(cur.hi, bars[i].h); cur.lo = Math.min(cur.lo, bars[i].l); }
          } else if (cur) { boxes.push(cur); cur = null; }
        }
        if (cur) boxes.push(cur);
      }
      return { s: {}, plots: [], extra: boxes };
    },
    draw: (d, out) => {
      if (d.chart.tf >= 14400) return;
      const g = d.g; g.font = '10px Inter, sans-serif'; g.textBaseline = 'bottom'; g.textAlign = 'left';
      for (const b of out.extra) {
        if (b.i1 < d.from || b.i0 > d.to) continue;
        const x0 = d.x(b.i0) - d.bs / 2, x1 = d.x(b.i1) + d.bs / 2, y0 = d.y(b.hi), y1 = d.y(b.lo);
        g.fillStyle = hexA(b.col, 0.045); g.fillRect(x0, y0, x1 - x0, y1 - y0);
        g.strokeStyle = hexA(b.col, 0.45); g.lineWidth = 1; g.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, x1 - x0, y1 - y0);
        if (x1 - x0 > 40) { g.fillStyle = hexA(b.col, 0.9); g.fillText(b.name, x0 + 3, y0 - 2); }
      }
    },
  },
  {
    id: 'orange', name: 'Opening range', short: 'OR', cat: 'VWAP e livelli', pane: 'main',
    inputs: [{ key: 'h', label: 'Ora apertura (UTC)', type: 'int', def: 13, min: 0, max: 23 }, { key: 'm', label: 'Minuto apertura', type: 'int', def: 30, min: 0, max: 59 }, { key: 'mins', label: 'Durata (minuti)', type: 'int', def: 30, min: 1, max: 240 }, { key: 'ext', label: 'Estensione (ore)', type: 'int', def: 7, min: 1, max: 24 }, color('#22C3D6')],
    compute: ({ bars, inp }) => {
      const out: { i0: number; i1: number; iE: number; hi: number; lo: number }[] = [];
      let cur: any = null;
      for (let i = 0; i < bars.length; i++) {
        const t = bars[i].t, d0 = Math.floor(t / DAY) * DAY, st = d0 + inp.h * H + inp.m * 60000, en = st + inp.mins * 60000, ext = st + inp.ext * H;
        if (t >= st && t < en) { if (!cur || cur.st !== st) { cur = { st, i0: i, i1: i, iE: i, hi: bars[i].h, lo: bars[i].l }; out.push(cur); } else { cur.i1 = i; cur.hi = Math.max(cur.hi, bars[i].h); cur.lo = Math.min(cur.lo, bars[i].l); } }
        if (cur && t >= cur.st && t < ext) cur.iE = i;
      }
      return { s: {}, plots: [], extra: { boxes: out, color: inp.color } };
    },
    draw: (d, out) => {
      const g = d.g, col = out.extra.color;
      for (const b of out.extra.boxes) {
        if (b.iE < d.from || b.i0 > d.to) continue;
        const x0 = d.x(b.i0) - d.bs / 2, x1 = d.x(b.i1) + d.bs / 2, xE = d.x(b.iE) + d.bs / 2;
        g.fillStyle = hexA(col, 0.1); g.fillRect(x0, d.y(b.hi), x1 - x0, d.y(b.lo) - d.y(b.hi));
        g.strokeStyle = col; g.lineWidth = 1; g.setLineDash([5, 3]); g.beginPath();
        for (const v of [b.hi, b.lo]) { const y = Math.round(d.y(v)) + 0.5; g.moveTo(x0, y); g.lineTo(xE, y); }
        g.stroke(); g.setLineDash([]);
      }
    },
  },
  // ------------------------------------------------------------ volume e order flow (grafico)
  {
    id: 'vpvr', name: 'Volume profile intervallo visibile', short: 'VPVR', cat: 'Volume e order flow', pane: 'main', needsTrades: true, drawBehind: true,
    desc: 'Usa i trade reali quando disponibili (perpetual o flusso proiettato), altrimenti distribuisce il volume di ogni barra.',
    inputs: [{ key: 'width', label: 'Larghezza %', type: 'int', def: 24, min: 5, max: 60 }, { key: 'row', label: 'Dimensione riga (0 = auto)', type: 'float', def: 0, step: 0.05 }, { key: 'side', label: 'Lato', type: 'select', def: 'Destra', options: ['Destra', 'Sinistra'] }],
    compute: () => ({ s: {}, plots: [] }),
    draw: (d, _out, inp) => {
      const c = d.chart, pr = c.profile(d.from, d.to, inp.row || 0); if (!pr) return;
      const g = d.g, maxV = Math.max(...pr.rows.map((r: any) => r.v)), W = d.plotW * inp.width / 100, right = inp.side === 'Destra';
      for (const r of pr.rows) {
        const yA = d.y(r.p + pr.step / 2), yB = d.y(r.p - pr.step / 2), hh = Math.max(1, yB - yA - (yB - yA > 3 ? 1 : 0));
        const inVA = r.p >= pr.val && r.p <= pr.vah, wb = (r.b / maxV) * W, ws = ((r.v - r.b) / maxV) * W;
        const a = inVA ? 0.42 : 0.18;
        if (right) { g.fillStyle = hexA(d.theme.down, a); g.fillRect(d.plotW - ws, yA, ws, hh); g.fillStyle = hexA(d.theme.up, a); g.fillRect(d.plotW - ws - wb, yA, wb, hh); }
        else { g.fillStyle = hexA(d.theme.up, a); g.fillRect(0, yA, wb, hh); g.fillStyle = hexA(d.theme.down, a); g.fillRect(wb, yA, ws, hh); }
      }
      g.strokeStyle = d.theme.warn; g.lineWidth = 1.5; const y = Math.round(d.y(pr.poc)) + 0.5; g.beginPath(); g.moveTo(0, y); g.lineTo(d.plotW, y); g.stroke();
      g.setLineDash([2, 3]); g.lineWidth = 1; g.strokeStyle = hexA(d.theme.text2, 0.6);
      for (const v of [pr.vah, pr.val]) { const yy = Math.round(d.y(v)) + 0.5; g.beginPath(); g.moveTo(0, yy); g.lineTo(d.plotW, yy); g.stroke(); }
      g.setLineDash([]);
    },
  },
  {
    id: 'sessvp', name: 'Profilo di sessione: POC, VAH, VAL e naked POC', short: 'Sess. POC', cat: 'Volume e order flow', pane: 'main', needsTrades: true,
    inputs: [{ key: 'start', label: 'Inizio sessione (ora UTC)', type: 'int', def: 22, min: 0, max: 23 }, { key: 'naked', label: 'Estendi naked POC', type: 'bool', def: true }, { key: 'va', label: 'Mostra value area', type: 'bool', def: true }],
    compute: ({ chart, inp }) => {
      const prof = sessionProfiles(chart, inp.start), bars: Bar[] = chart.bars;
      // naked POC: si estende finche' una barra successiva non lo tocca
      const naked = prof.map((p, k) => {
        let end = -1;
        if (k < prof.length - 1) for (let i = p.i1 + 1; i < bars.length; i++) if (bars[i].l <= p.poc && bars[i].h >= p.poc) { end = i; break; }
        return { ...p, touched: end };
      });
      return { s: {}, plots: [], extra: naked };
    },
    draw: (d, out, inp) => {
      const g = d.g, n = d.chart.bars.length;
      for (const p of out.extra) {
        const x0 = d.x(p.i0) - d.bs / 2, x1 = d.x(p.i1) + d.bs / 2;
        if (p.i1 >= d.from && p.i0 <= d.to) {
          g.strokeStyle = d.theme.warn; g.lineWidth = 1.5; let y = Math.round(d.y(p.poc)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
          if (inp.va) { g.strokeStyle = hexA(d.theme.text2, 0.55); g.lineWidth = 1; g.setLineDash([3, 3]); for (const v of [p.vah, p.val]) { y = Math.round(d.y(v)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); } g.setLineDash([]); }
        }
        if (inp.naked && p.touched !== 0 && p.i1 < n - 1) {
          const end = p.touched === -1 ? d.plotW : d.x(p.touched);
          if (end < 0) continue;
          g.strokeStyle = hexA(d.theme.warn, p.touched === -1 ? 0.75 : 0.25); g.lineWidth = 1; g.setLineDash([6, 4]);
          const y = Math.round(d.y(p.poc)) + 0.5; g.beginPath(); g.moveTo(x1, y); g.lineTo(end, y); g.stroke(); g.setLineDash([]);
          if (p.touched === -1) { g.fillStyle = d.theme.warn; g.font = '10px Inter, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillText('nPOC', d.plotW - 4, y - 2); }
        }
      }
    },
  },
  {
    id: 'bigtrades', name: 'Big trades (ordini aggressivi grandi)', short: 'Big trades', cat: 'Volume e order flow', pane: 'main', needsTrades: true, tableDefault: 'off',
    desc: 'Bolle sui trade aggressivi più grandi, aggregando quelli dello stesso lato arrivati entro pochi millisecondi. Il filtro scarta i piccoli: per percentile, quantità o valore in dollari, e al massimo poche bolle per candela.',
    inputs: [
      { key: 'mode', label: 'Filtro', type: 'select', def: 'Percentile', options: ['Percentile', 'Quantità minima', 'Valore minimo $'], group: 'Filtro' },
      { key: 'pctl', label: 'Percentile (solo i trade più grandi del …%)', type: 'float', def: 99.5, min: 90, max: 99.99, step: 0.1, group: 'Filtro', hint: '99,5 = mostra lo 0,5% dei trade più grandi' },
      { key: 'min', label: 'Quantità minima', type: 'float', def: 0, min: 0, step: 0.1, group: 'Filtro' },
      { key: 'usd', label: 'Valore minimo in $', type: 'float', def: 250000, min: 0, step: 10000, group: 'Filtro' },
      { key: 'per', label: 'Bolle massime per candela (0 = tutte)', type: 'int', def: 3, min: 0, max: 20, group: 'Filtro', hint: 'Tiene solo le più grandi di ogni candela' },
      { key: 'win', label: 'Aggrega entro ms', type: 'int', def: 250, min: 0, max: 5000, group: 'Filtro' },
      { key: 'pos', label: 'Posizione', type: 'select', def: 'Centro candela', options: ['Centro candela', 'Orario esatto'], group: 'Aspetto' },
      { key: 'style', label: 'Stile', type: 'select', def: 'Cerchi', options: ['Cerchi', 'Anelli', 'Punti'], group: 'Aspetto' },
      { key: 'size', label: 'Dimensione massima (px)', type: 'int', def: 16, min: 6, max: 40, group: 'Aspetto' },
      { key: 'labels', label: 'Quantità sulle bolle più grandi', type: 'bool', def: true, group: 'Aspetto' },
      { key: 'cBuy', label: 'Acquisti', type: 'color', def: '#2BD99F', group: 'Colori' },
      { key: 'cSell', label: 'Vendite', type: 'color', def: '#FF5C6C', group: 'Colori' },
    ],
    compute: ({ chart, bars, inp }) => {
      const tr = chart.trades as [number, number, number, number][];
      // 1) aggrega i trade dello stesso lato arrivati entro la finestra
      const agg: { t: number; p: number; q: number; s: number }[] = [];
      let cur: any = null;
      for (const [t, p, q, s] of tr) {
        if (cur && s === cur.s && t - cur.t0 <= inp.win) { cur.q += q; cur.pq += p * q; cur.t = t; continue; }
        if (cur) agg.push({ t: cur.t0, p: cur.pq / cur.q, q: cur.q, s: cur.s });
        cur = { t0: t, t, q, pq: p * q, s };
      }
      if (cur) agg.push({ t: cur.t0, p: cur.pq / cur.q, q: cur.q, s: cur.s });
      // 2) soglia
      let min: number;
      if (inp.mode === 'Quantità minima' && inp.min > 0) min = inp.min;
      else if (inp.mode === 'Valore minimo $') { const px = bars[bars.length - 1]?.c || 1; min = inp.usd / px; }
      else { const qs = Float64Array.from(agg.slice(-30000), x => x.q).sort(); min = qs[Math.min(qs.length - 1, Math.floor(qs.length * (inp.pctl ?? 99.5) / 100))] || 1; }
      let list = agg.filter(x => x.q >= min);
      // 3) al massimo N per candela, i piu' grandi; con indice della candela per centrarli
      let bi = 0;
      const withBar = list.map(x => { while (bi + 1 < bars.length && bars[bi + 1].t <= x.t) bi++; return { ...x, i: bi }; });
      if (inp.per > 0) {
        const by = new Map<number, typeof withBar>();
        for (const x of withBar) { const a = by.get(x.i); if (a) a.push(x); else by.set(x.i, [x]); }
        list = [];
        by.forEach(a => { a.sort((u, v) => v.q - u.q); list.push(...a.slice(0, inp.per)); });
        list.sort((u, v) => u.t - v.t);
      } else list = withBar;
      const maxQ = list.reduce((m, x) => Math.max(m, x.q), min);
      return { s: {}, plots: [], extra: { list, min, maxQ } };
    },
    draw: (d, out, inp) => {
      const g = d.g, c = d.chart, t0 = c.tIdx(d.from - 1), t1 = c.tIdx(d.to + 1), { min, maxQ } = out.extra;
      const vis = (out.extra.list as any[]).filter(b => b.t >= t0 && b.t <= t1);
      const R = Math.min(inp.size, Math.max(5, d.bs * 1.1)), rMin = Math.max(2, R * 0.28);
      // i piu' grandi sotto, i piccoli sopra: restano tutti visibili
      vis.sort((a, b) => b.q - a.q);
      const span = Math.log(maxQ / min) || 1;
      for (const b of vis) {
        const k = Math.max(0, Math.min(1, Math.log(b.q / min) / span));
        const r = rMin + (R - rMin) * Math.sqrt(k);
        const x = inp.pos === 'Orario esatto' ? c.xt(b.t) : d.x(b.i), y = d.y(b.p);
        const col = b.s > 0 ? inp.cBuy || d.theme.up : inp.cSell || d.theme.down;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
        if (inp.style === 'Punti') { g.fillStyle = hexA(col, 0.55 + 0.4 * k); g.fill(); }
        else {
          g.fillStyle = hexA(col, inp.style === 'Anelli' ? 0.06 : 0.14 + 0.22 * k); g.fill();
          g.strokeStyle = hexA(col, 0.55 + 0.45 * k); g.lineWidth = inp.style === 'Anelli' ? 1.5 : 1; g.stroke();
        }
        if (inp.labels && k > 0.55 && r >= 8) {
          g.font = '600 9.5px "JetBrains Mono", monospace'; g.textBaseline = 'middle'; g.textAlign = 'left';
          const txt = fmtVol(b.q), tx = x + r + 3;
          g.fillStyle = hexA(d.theme.bg, 0.75); g.fillRect(tx - 2, y - 6, g.measureText(txt).width + 4, 12);
          g.fillStyle = col; g.fillText(txt, tx, y + 0.5);
        }
      }
    },
    table: (out, _inp, chart) => {
      const list = out.extra.list as any[], th = chart.theme, now = Date.now();
      const win = (h: number) => { const r = list.filter(x => x.t > now - h * 3600_000); const b = r.filter(x => x.s > 0).reduce((a, x) => a + x.q, 0), s = r.filter(x => x.s < 0).reduce((a, x) => a + x.q, 0); return [`${h}h`, { t: fmtVol(b), c: th.up }, { t: fmtVol(s), c: th.down }, { t: (b - s >= 0 ? '+' : '−') + fmtVol(Math.abs(b - s)), c: b >= s ? th.up : th.down }, String(r.length)]; };
      const top = [...list].sort((a, b) => b.q - a.q).slice(0, 3).map(x => [new Date(x.t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' }), { t: x.s > 0 ? 'Acquisto' : 'Vendita', c: x.s > 0 ? th.up : th.down }, x.p.toFixed(2), { t: fmtVol(x.q), b: true }, '']);
      return { title: `Big trades · soglia ${fmtVol(out.extra.min)}`, color: th.warn, head: ['', 'Acquisti', 'Vendite', 'Netto', 'N.'], rows: [win(1), win(4), win(24), [{ t: 'Più grandi', dim: true }, '', '', '', ''], ...top] as any };
    },
  },
  {
    id: 'absorption', name: 'Zone di assorbimento', short: 'ABS', cat: 'Volume e order flow', pane: 'main',
    desc: 'Barre con volume alto, corpo piccolo e delta contrario al movimento: chi aggredisce viene assorbito. Le zone restano finché il prezzo non chiude oltre.',
    inputs: [{ key: 'vmult', label: 'Volume ≥ media ×', type: 'float', def: 1.8, step: 0.1 }, { key: 'body', label: 'Corpo ≤ ATR ×', type: 'float', def: 0.35, step: 0.05 }, { key: 'dmin', label: 'Delta minimo % del volume', type: 'int', def: 20, min: 0, max: 100 }, { key: 'keep', label: 'Mostra zone rotte', type: 'bool', def: false }],
    compute: ({ bars, inp }) => {
      const v = Float64Array.from(bars, T.vol), av = T.sma(v, 20), a = T.atr(bars, 14), zones: any[] = [];
      for (let i = 21; i < bars.length; i++) {
        const b = bars[i], d = T.delta(b);
        if (!isFinite(d) || !(av[i - 1] > 0) || !(a[i] > 0)) continue;
        if (v[i] < inp.vmult * av[i - 1] || Math.abs(b.c - b.o) > inp.body * a[i] || Math.abs(d) / v[i] < inp.dmin / 100) continue;
        const bull = d < 0 && b.c >= b.o - 0.1 * a[i];  // venditori aggressivi assorbiti
        const bear = d > 0 && b.c <= b.o + 0.1 * a[i];  // compratori aggressivi assorbiti
        if (!bull && !bear) continue;
        const top = bull ? Math.min(b.o, b.c) : b.h, bot = bull ? b.l : Math.max(b.o, b.c);
        let end = -1, tests = 0;
        for (let k = i + 1; k < bars.length; k++) {
          const x = bars[k];
          if (bull ? x.c < bot : x.c > top) { end = k; break; }
          if (bull ? x.l <= top : x.h >= bot) tests++;
        }
        const score = Math.min(100, Math.round(40 * (v[i] / av[i - 1] - 1) + 60 * Math.abs(d) / v[i]));
        zones.push({ i, top, bot, bull, end, tests, score });
      }
      return { s: {}, plots: [], extra: zones };
    },
    draw: (d, out, inp) => {
      const g = d.g;
      for (const z of out.extra) {
        if (z.end !== -1 && !inp.keep) continue;
        const x0 = d.x(z.i) - d.bs / 2, x1 = z.end === -1 ? d.plotW : d.x(z.end);
        if (x1 < 0 || x0 > d.plotW) continue;
        const col = z.bull ? d.theme.up : d.theme.down, y0 = d.y(z.top), y1 = d.y(z.bot), alpha = z.end === -1 ? 0.16 : 0.06;
        g.fillStyle = hexA(col, alpha); g.fillRect(x0, y0, x1 - x0, Math.max(2, y1 - y0));
        g.strokeStyle = hexA(col, z.end === -1 ? 0.7 : 0.25); g.lineWidth = 1; g.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, x1 - x0, Math.max(2, y1 - y0));
        if (z.end === -1) { g.font = '600 10px Inter, sans-serif'; g.fillStyle = col; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(`ABS ${z.score}${z.tests ? ' · ' + z.tests + ' test' : ''}`, x0 + 2, y0 - 2); }
      }
    },
  },
  {
    id: 'heatmap', name: 'Heatmap della liquidità del book', short: 'Heatmap', cat: 'Volume e order flow', pane: 'main', needsBook: true, drawBehind: true,
    desc: 'Registra il book dal momento in cui la attivi. Sul grafico XAUUSD spot usa il book del perpetual spostato della basis.',
    inputs: [{ key: 'clip', label: 'Saturazione (percentile)', type: 'int', def: 97, min: 50, max: 100 }, { key: 'log', label: 'Scala logaritmica (più leggibile)', type: 'bool', def: true }, { key: 'floor', label: 'Nascondi sotto % del massimo', type: 'int', def: 4, min: 0, max: 50 }],
    compute: () => ({ s: {}, plots: [] }),
    draw: (d: DrawCtx, _o, inp) => {
      const c = d.chart, snaps = c.bookSnaps as { t: number; bids: [number, number][]; asks: [number, number][] }[];
      if (!snaps.length) return;
      const shift = c.sym?.book ? 0 : c.basis || 0, row = c.autoRow(), t0 = c.tIdx(d.from - 1), g = d.g;
      const qs: number[] = []; for (let k = Math.max(0, snaps.length - 300); k < snaps.length; k++) for (const [, q] of snaps[k].bids.concat(snaps[k].asks)) qs.push(q);
      qs.sort((a, b) => a - b); const cap = qs[Math.floor((qs.length - 1) * inp.clip / 100)] || 1;
      let lastX = -1;
      for (let k = 0; k < snaps.length; k++) {
        const s = snaps[k]; if (s.t < t0) continue;
        const x = Math.round(c.xt(s.t)); if (x === lastX) continue;
        const nx = k + 1 < snaps.length ? Math.round(c.xt(snaps[k + 1].t)) : Math.round(c.xt(Date.now()));
        const w = Math.max(1, Math.min(nx, d.plotW) - x); lastX = x;
        const agg = new Map<number, number>();
        for (const [p, q] of s.bids.concat(s.asks)) { const r = Math.floor((p + shift) / row + 1e-7); agg.set(r, (agg.get(r) || 0) + q); }
        agg.forEach((q, r) => {
          const k = inp.log ? Math.log1p(q) / Math.log1p(cap) : q / cap; if (k * 100 < inp.floor) return;
          const yT = d.y((r + 1) * row), yB = d.y(r * row); g.fillStyle = heat(k); g.fillRect(x, yT, w, Math.max(1, yB - yT));
        });
      }
    },
  },
  // ------------------------------------------------------------ riquadri inferiori
  {
    id: 'volume', name: 'Volume', short: 'Vol', cat: 'Volume e order flow', pane: 'sub',
    inputs: [len(20, 'ma', 'Media'), { key: 'delta', label: 'Colora per delta (se disponibile)', type: 'bool', def: true }],
    compute: ({ bars, inp, theme }) => {
      const v = Float64Array.from(bars, T.vol), colors = bars.map(b => { const d = T.delta(b); const up = inp.delta && isFinite(d) ? d >= 0 : b.c >= b.o; return up ? theme.volUp : theme.volDown; });
      return { s: { v, ma: T.sma(v, inp.ma) }, plots: [{ key: 'v', label: 'Volume', kind: 'hist', color: theme.volUp, colors }, { key: 'ma', label: 'Media', kind: 'line', color: hexA(theme.text2, 0.8), width: 1 }] };
    },
  },
  {
    id: 'delta', name: 'Delta per barra', short: 'Delta', cat: 'Volume e order flow', pane: 'sub',
    desc: 'Acquisti aggressivi meno vendite aggressive. Sul grafico spot usa il flusso del perpetual.',
    inputs: [],
    compute: ({ bars, theme }) => {
      const d = Float64Array.from(bars, T.delta), colors = Array.from(d, v => (v >= 0 ? theme.up : theme.down));
      return { s: { d }, plots: [{ key: 'd', label: 'Delta', kind: 'hist', color: theme.up, colors }] };
    },
  },
  {
    id: 'cvd', name: 'Cumulative Volume Delta (CVD)', short: 'CVD', cat: 'Volume e order flow', pane: 'sub',
    inputs: [{ key: 'reset', label: 'Azzeramento', type: 'select', def: 'Sessione', options: ['Nessuno', 'Sessione', 'Settimana'] }, { key: 'start', label: 'Inizio sessione (ora UTC)', type: 'int', def: 22, min: 0, max: 23 }, { key: 'style', label: 'Stile', type: 'select', def: 'Candele', options: ['Candele', 'Linea'] }],
    compute: ({ bars, inp, theme }) => {
      const shift = (24 - inp.start) * H;
      const sb = inp.reset === 'Nessuno' ? bars : bars.map(b => ({ ...b, t: b.t + shift + (inp.reset === 'Settimana' ? 3 * DAY : 0) }));
      const r = T.cvd(sb, inp.reset === 'Nessuno' ? 0 : inp.reset === 'Settimana' ? 7 * DAY : DAY);
      return { s: { c: r.close, o: r.open }, plots: [{ key: 'c', label: 'CVD', kind: inp.style === 'Linea' ? 'line' : ('none' as any), color: theme.accent }, { key: 'o', label: 'o', kind: 'none' as any, color: theme.accent, legend: false }] };
    },
    draw: (d, out, inp) => {
      if (inp.style === 'Linea') return;
      const g = d.g, o = out.s.o, c = out.s.c, bw = Math.max(1, Math.round(d.bs * 0.7)), hw = Math.floor(bw / 2);
      for (let i = d.from; i <= d.to; i++) {
        if (!isFinite(c[i])) continue;
        const up = c[i] >= o[i]; g.fillStyle = up ? d.theme.up : d.theme.down;
        const y0 = d.y(o[i]), y1 = d.y(c[i]); g.fillRect(Math.round(d.x(i)) - hw, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
      }
    },
  },
  {
    id: 'tickspeed', name: 'Velocità del nastro (trade per barra)', short: 'Tape speed', cat: 'Volume e order flow', pane: 'sub', needsTrades: true,
    inputs: [len(20, 'ma', 'Media')],
    compute: ({ bars, chart, theme, inp, tfMs }) => {
      const n = T.make(bars.length, NaN), tr = chart.trades as number[][];
      if (tr.length) {
        let k = chart.lbTrade(bars[0]?.t || 0);
        for (let i = 0; i < bars.length; i++) { const end = bars[i].t + tfMs; let c = 0; while (k < tr.length && tr[k][0] < end) { if (tr[k][0] >= bars[i].t) c++; k++; } if (bars[i].t >= (chart.tradesFrom ?? Infinity)) n[i] = c; }
      }
      return { s: { n, ma: T.sma(n.map(v => (isFinite(v) ? v : 0)) as T.S, inp.ma) }, plots: [{ key: 'n', label: 'Trade', kind: 'hist', color: hexA(theme.palette[3], 0.6) }, { key: 'ma', label: 'Media', kind: 'line', color: theme.text2, width: 1 }] };
    },
  },
  {
    id: 'rsi', name: 'RSI', short: 'RSI', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(14), source, { key: 'ob', label: 'Ipercomprato', type: 'int', def: 70 }, { key: 'os', label: 'Ipervenduto', type: 'int', def: 30 }, color('#B07CFF'), { key: 'ma', label: 'Media del RSI (0 = no)', type: 'int', def: 0 }],
    compute: ({ bars, inp, theme }) => {
      const r = T.rsi(T.src(bars, inp.src), inp.len), plots: Out['plots'] = [{ key: 'r', label: 'RSI', kind: 'line', color: inp.color }], s: Record<string, T.S> = { r };
      if (inp.ma > 0) { s.m = T.sma(r, inp.ma); plots.push({ key: 'm', label: 'Media', kind: 'line', color: theme.warn, width: 1 }); }
      return { s, plots, range: [0, 100], levels: [{ v: inp.ob }, { v: 50, dash: [2, 4] }, { v: inp.os }] };
    },
  },
  {
    id: 'stoch', name: 'Stocastico', short: 'Stoch', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(14, 'k', '%K'), len(3, 'ks', 'Smussatura %K'), len(3, 'd', '%D')],
    compute: ({ bars, inp, theme }) => { const s = T.stoch(bars, inp.k, inp.ks, inp.d); return { s: { k: s.k, d: s.d }, plots: [{ key: 'k', label: '%K', kind: 'line', color: theme.palette[0] }, { key: 'd', label: '%D', kind: 'line', color: theme.palette[1] }], range: [0, 100], levels: [{ v: 80 }, { v: 20 }] }; },
  },
  {
    id: 'stochrsi', name: 'RSI stocastico', short: 'StochRSI', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(14, 'rsi', 'RSI'), len(14, 'st', 'Stocastico'), len(3, 'k', '%K'), len(3, 'd', '%D')],
    compute: ({ bars, inp, theme }) => {
      const r = T.rsi(T.src(bars, 'close'), inp.rsi), h = T.highest(r, inp.st), l = T.lowest(r, inp.st), raw = r.map((v, i) => (h[i] === l[i] ? 50 : (100 * (v - l[i])) / (h[i] - l[i]))) as T.S;
      const k = T.sma(raw, inp.k); return { s: { k, d: T.sma(k, inp.d) }, plots: [{ key: 'k', label: '%K', kind: 'line', color: theme.palette[0] }, { key: 'd', label: '%D', kind: 'line', color: theme.palette[1] }], range: [0, 100], levels: [{ v: 80 }, { v: 20 }] };
    },
  },
  {
    id: 'macd', name: 'MACD', short: 'MACD', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(12, 'f', 'Veloce'), len(26, 's', 'Lenta'), len(9, 'sig', 'Segnale')],
    compute: ({ bars, inp, theme }) => {
      const m = T.macd(T.src(bars, 'close'), inp.f, inp.s, inp.sig);
      const colors = Array.from(m.hist, (v, i) => (v >= 0 ? (v >= (m.hist[i - 1] ?? v) ? theme.up : hexA(theme.up, 0.5)) : v <= (m.hist[i - 1] ?? v) ? theme.down : hexA(theme.down, 0.5)));
      return { s: { h: m.hist, m: m.macd, sg: m.signal }, plots: [{ key: 'h', label: 'Istogramma', kind: 'hist', color: theme.up, colors }, { key: 'm', label: 'MACD', kind: 'line', color: theme.palette[0] }, { key: 'sg', label: 'Segnale', kind: 'line', color: theme.palette[1] }], levels: [{ v: 0, dash: [2, 4] }] };
    },
  },
  {
    id: 'cci', name: 'Commodity Channel Index', short: 'CCI', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(20), color('#22C3D6')],
    compute: ({ bars, inp }) => ({ s: { v: T.cci(bars, inp.len) }, plots: [{ key: 'v', label: 'CCI', kind: 'line', color: inp.color }], levels: [{ v: 100 }, { v: 0, dash: [2, 4] }, { v: -100 }], bands: [{ lo: 100, hi: 1e6, color: 'rgba(255,92,108,.07)' }, { lo: -1e6, hi: -100, color: 'rgba(43,217,159,.07)' }] }),
  },
  {
    id: 'adx', name: 'ADX e DMI', short: 'ADX', cat: 'Trend', pane: 'sub',
    inputs: [len(14, 'len', 'DI'), len(14, 'sm', 'Smussatura ADX')],
    compute: ({ bars, inp, theme }) => { const r = T.dmi(bars, inp.len, inp.sm); return { s: { adx: r.adx, p: r.plus, m: r.minus }, plots: [{ key: 'adx', label: 'ADX', kind: 'line', color: theme.warn, width: 1.75 }, { key: 'p', label: '+DI', kind: 'line', color: theme.up, width: 1 }, { key: 'm', label: '-DI', kind: 'line', color: theme.down, width: 1 }], levels: [{ v: 25 }] }; },
  },
  {
    id: 'atr', name: 'Average True Range', short: 'ATR', cat: 'Volatilità', pane: 'sub',
    inputs: [len(14), color('#FF7AB6')],
    compute: ({ bars, inp }) => ({ s: { v: T.atr(bars, inp.len) }, plots: [{ key: 'v', label: 'ATR', kind: 'line', color: inp.color }] }),
  },
  {
    id: 'bbw', name: 'Bollinger %B e ampiezza', short: '%B', cat: 'Volatilità', pane: 'sub',
    inputs: [len(20), { key: 'mult', label: 'Deviazioni', type: 'float', def: 2, step: 0.1 }, { key: 'mode', label: 'Mostra', type: 'select', def: '%B', options: ['%B', 'Ampiezza'] }],
    compute: ({ bars, inp, theme }) => {
      const x = T.src(bars, 'close'), m = T.sma(x, inp.len), sd = T.stdev(x, inp.len), v = T.make(bars.length);
      for (let i = 0; i < bars.length; i++) v[i] = inp.mode === '%B' ? (x[i] - (m[i] - inp.mult * sd[i])) / (2 * inp.mult * sd[i] || 1e-9) : (2 * inp.mult * sd[i]) / m[i] * 100;
      return { s: { v }, plots: [{ key: 'v', label: inp.mode, kind: 'line', color: theme.palette[3] }], levels: inp.mode === '%B' ? [{ v: 1 }, { v: 0 }] : [] };
    },
  },
  {
    id: 'chop', name: 'Choppiness Index', short: 'CHOP', cat: 'Volatilità', pane: 'sub',
    inputs: [len(14), color('#9BD35A')],
    compute: ({ bars, inp }) => ({ s: { v: T.chop(bars, inp.len) }, plots: [{ key: 'v', label: 'CHOP', kind: 'line', color: inp.color }], range: [0, 100], levels: [{ v: 61.8 }, { v: 38.2 }] }),
  },
  {
    id: 'obv', name: 'On Balance Volume', short: 'OBV', cat: 'Volume e order flow', pane: 'sub',
    inputs: [color('#5B8CFF')],
    compute: ({ bars, inp }) => ({ s: { v: T.obv(bars) }, plots: [{ key: 'v', label: 'OBV', kind: 'line', color: inp.color }] }),
  },
  {
    id: 'mfi', name: 'Money Flow Index', short: 'MFI', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(14), color('#F5A524')],
    compute: ({ bars, inp }) => ({ s: { v: T.mfi(bars, inp.len) }, plots: [{ key: 'v', label: 'MFI', kind: 'line', color: inp.color }], range: [0, 100], levels: [{ v: 80 }, { v: 20 }] }),
  },
  {
    id: 'willr', name: 'Williams %R', short: '%R', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(14), color('#22C3D6')],
    compute: ({ bars, inp }) => ({ s: { v: T.willr(bars, inp.len) }, plots: [{ key: 'v', label: '%R', kind: 'line', color: inp.color }], range: [-100, 0], levels: [{ v: -20 }, { v: -80 }] }),
  },
  {
    id: 'roc', name: 'Rate of Change', short: 'ROC', cat: 'Oscillatori', pane: 'sub',
    inputs: [len(9), color('#FF8F4A')],
    compute: ({ bars, inp }) => ({ s: { v: T.roc(T.src(bars, 'close'), inp.len) }, plots: [{ key: 'v', label: 'ROC %', kind: 'line', color: inp.color }], levels: [{ v: 0, dash: [2, 4] }] }),
  },
  {
    id: 'zvwap', name: 'Z-score del prezzo rispetto al VWAP', short: 'Z-VWAP', cat: 'Statistiche', pane: 'sub',
    inputs: [{ key: 'start', label: 'Inizio sessione (ora UTC)', type: 'int', def: 22, min: 0, max: 23 }],
    compute: ({ bars, inp, theme }) => {
      const shift = (24 - inp.start) * H, r = T.vwapSession(bars.map(b => ({ ...b, t: b.t + shift })), DAY, [1]), z = T.make(bars.length);
      for (let i = 0; i < bars.length; i++) { const sd = r.up[0][i] - r.vwap[i]; z[i] = sd > 0 ? (bars[i].c - r.vwap[i]) / sd : 0; }
      const colors = Array.from(z, v => (v >= 2 ? theme.down : v <= -2 ? theme.up : null));
      return { s: { z }, plots: [{ key: 'z', label: 'Z', kind: 'line', color: theme.palette[2], colors }], levels: [{ v: 2 }, { v: 0, dash: [2, 4] }, { v: -2 }], bands: [{ lo: 2, hi: 1e6, color: 'rgba(255,92,108,.07)' }, { lo: -1e6, hi: -2, color: 'rgba(43,217,159,.07)' }] };
    },
  },
  {
    id: 'linreg', name: 'Pendenza della regressione lineare', short: 'LinReg', cat: 'Statistiche', pane: 'sub',
    inputs: [len(50), color('#B07CFF')],
    compute: ({ bars, inp, theme }) => { const r = T.linreg(T.src(bars, 'close'), inp.len); const colors = Array.from(r.slope, v => (v >= 0 ? theme.up : theme.down)); return { s: { v: r.slope }, plots: [{ key: 'v', label: 'Pendenza', kind: 'hist', color: inp.color, colors }] }; },
  },
];

INDICATORS.push(...EXTRA_INDICATORS);

/** Categorie in ordine di apparizione (dinamiche: gli indicatori scritti dall'utente si aggiungono a runtime). */
export const categories = () => [...new Set(INDICATORS.map(i => i.cat))];
export const CATEGORIES = categories();
