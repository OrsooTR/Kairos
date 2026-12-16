/* Indicatori dedicati ai futures e ai feed con book di livello 2: sessioni CME (RTH/ETH, Initial Balance, livelli
   del giorno prima), squilibrio del DOM, iceberg rilevati da trade e book, delta per tick. */
import { fmtVol, hexA } from '../util';
import type { IndDef, Input } from './plugin';

const H = 3600_000, DAY = 86_400_000;
const num = (key: string, label: string, def: number, min?: number, max?: number, step?: number, type: 'int' | 'float' = 'float', group?: string, hint?: string): Input => ({ key, label, type, def, min, max, step, group, hint });
const bool = (key: string, label: string, def: boolean, group?: string, hint?: string): Input => ({ key, label, type: 'bool', def, group, hint });
const sel = (key: string, label: string, def: string, options: string[], group?: string, hint?: string): Input => ({ key, label, type: 'select', def, options, group, hint });
const col = (key: string, label: string, def: string): Input => ({ key, label, type: 'color', def, group: 'Colori' });

/** Scarto UTC di New York (ora legale USA: dalla seconda domenica di marzo alla prima di novembre, alle 2:00 locali). */
export function nyOffset(t: number): number {
  const y = new Date(t).getUTCFullYear();
  const nthSunday = (m: number, n: number) => { const d = new Date(Date.UTC(y, m, 1)); const first = (7 - d.getUTCDay()) % 7; return Date.UTC(y, m, 1 + first + (n - 1) * 7); };
  const start = nthSunday(2, 2) + 7 * H, end = nthSunday(10, 1) + 6 * H;
  return t >= start && t < end ? -4 * H : -5 * H;
}
const nyHour = (t: number) => { const l = t + nyOffset(t); return new Date(l).getUTCHours() + new Date(l).getUTCMinutes() / 60; };
/** Giorno di trading CME: inizia alle 18:00 di New York del giorno prima. */
const tradeDay = (t: number) => Math.floor((t + nyOffset(t) + 6 * H) / DAY);
const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return h + (m || 0) / 60; };

function label(g: CanvasRenderingContext2D, txt: string, x: number, y: number, c: string, align: CanvasTextAlign = 'left') {
  g.font = '600 10px Inter, sans-serif'; g.textAlign = align; g.textBaseline = 'bottom'; g.fillStyle = c; g.fillText(txt, x, y);
}

interface Sess { day: number; i0: number; i1: number; rthI0: number; rthI1: number; hi: number; lo: number; rthHi: number; rthLo: number; rthOpen: number; rthClose: number; onHi: number; onLo: number; ibHi: number; ibLo: number; ibEnd: number; }

export const FUT_INDICATORS: IndDef[] = [
  {
    id: 'cmesess', name: 'Sessioni CME: RTH, overnight, Initial Balance, livelli di ieri', short: 'CME', cat: 'Futures', pane: 'main', drawBehind: true,
    desc: 'Sessione regolare (RTH) e overnight (ETH) dei futures CME in ora di New York, Initial Balance con estensioni, massimo/minimo overnight, massimo, minimo e chiusura della RTH precedente (stima del settlement).',
    inputs: [
      sel('rth', 'Sessione regolare (New York)', '09:30-16:00', ['09:30-16:00', '09:30-16:15', '08:20-13:30', '09:00-14:30', '08:30-13:15', '08:00-13:30'], 'Sessione', 'Indici: 09:30-16:00 · tassi: 08:20-15:00 · oro/argento: 08:20-13:30 · petrolio: 09:00-14:30'),
      num('ib', 'Initial Balance (minuti)', 60, 5, 240, 5, 'int', 'Sessione'),
      bool('ext', 'Estensioni IB (×1,5 e ×2)', true, 'Livelli'), bool('on', 'Massimo e minimo overnight', true, 'Livelli'), bool('prev', 'Livelli della RTH precedente', true, 'Livelli'),
      bool('shade', 'Sfondo della sessione overnight', true, 'Aspetto'), num('days', 'Giorni da mostrare', 5, 1, 30, 1, 'int', 'Aspetto'),
      col('cRth', 'RTH', '#5B8CFF'), col('cIb', 'Initial Balance', '#F5A524'), col('cOn', 'Overnight', '#B07CFF'), col('cPrev', 'Giorno prima', '#8B95A4'),
    ],
    compute: ({ bars, inp }) => {
      const [a, b] = String(inp.rth).split('-').map(hm), sess: Sess[] = [];
      let cur: Sess | null = null;
      for (let i = 0; i < bars.length; i++) {
        const br = bars[i], d = tradeDay(br.t), h = nyHour(br.t);
        if (!cur || cur.day !== d) {
          cur = { day: d, i0: i, i1: i, rthI0: -1, rthI1: -1, hi: br.h, lo: br.l, rthHi: -Infinity, rthLo: Infinity, rthOpen: NaN, rthClose: NaN, onHi: -Infinity, onLo: Infinity, ibHi: -Infinity, ibLo: Infinity, ibEnd: -1 };
          sess.push(cur);
        }
        cur.i1 = i; cur.hi = Math.max(cur.hi, br.h); cur.lo = Math.min(cur.lo, br.l);
        if (h >= a && h < b) {
          if (cur.rthI0 < 0) { cur.rthI0 = i; cur.rthOpen = br.o; }
          cur.rthI1 = i; cur.rthHi = Math.max(cur.rthHi, br.h); cur.rthLo = Math.min(cur.rthLo, br.l); cur.rthClose = br.c;
          if ((h - a) * 60 < inp.ib) { cur.ibHi = Math.max(cur.ibHi, br.h); cur.ibLo = Math.min(cur.ibLo, br.l); cur.ibEnd = i; }
        } else if (cur.rthI0 < 0) { cur.onHi = Math.max(cur.onHi, br.h); cur.onLo = Math.min(cur.onLo, br.l); }
      }
      return { s: {}, plots: [], extra: sess.slice(-inp.days - 1) };
    },
    draw: (d, out, inp) => {
      if (d.chart.tf >= 14400) return;
      const g = d.g, S = out.extra as Sess[];
      const line = (v: number, i0: number, i1: number, c: string, txt: string, dash: number[] = []) => {
        if (!isFinite(v) || i1 < d.from || i0 > d.to) return;
        const x0 = Math.max(0, d.x(i0) - d.bs / 2), x1 = Math.min(d.plotW, d.x(i1) + d.bs / 2), y = Math.round(d.y(v)) + 0.5;
        g.strokeStyle = c; g.lineWidth = 1; g.setLineDash(dash); g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]);
        if (x1 - x0 > 30) label(g, txt, x1 - 2, y - 1, c, 'right');
      };
      for (let k = 0; k < S.length; k++) {
        const s = S[k], prev = S[k - 1];
        if (s.i1 < d.from - 2 || s.i0 > d.to + 2) continue;
        if (inp.shade && s.rthI0 > s.i0) { const x0 = d.x(s.i0) - d.bs / 2, x1 = d.x(s.rthI0) - d.bs / 2; g.fillStyle = hexA(inp.cOn, 0.05); g.fillRect(x0, d.top, x1 - x0, d.height); }
        if (s.rthI0 >= 0) {
          const x0 = d.x(s.rthI0) - d.bs / 2, x1 = d.x(s.rthI1) + d.bs / 2;
          g.strokeStyle = hexA(inp.cRth, 0.5); g.strokeRect(Math.round(x0) + 0.5, Math.round(d.y(s.rthHi)) + 0.5, x1 - x0, d.y(s.rthLo) - d.y(s.rthHi));
          if (s.ibEnd >= 0) {
            const xe = d.x(s.ibEnd) + d.bs / 2;
            g.fillStyle = hexA(inp.cIb, 0.08); g.fillRect(x0, d.y(s.ibHi), xe - x0, d.y(s.ibLo) - d.y(s.ibHi));
            line(s.ibHi, s.rthI0, s.rthI1, inp.cIb, 'IBH'); line(s.ibLo, s.rthI0, s.rthI1, inp.cIb, 'IBL');
            if (inp.ext) { const r = s.ibHi - s.ibLo; for (const [m, t] of [[1.5, '1,5×'], [2, '2×']] as const) { line(s.ibHi + r * (m - 1), s.ibEnd, s.rthI1, hexA(inp.cIb, 0.5), `IB ${t}`, [2, 3]); line(s.ibLo - r * (m - 1), s.ibEnd, s.rthI1, hexA(inp.cIb, 0.5), `IB ${t}`, [2, 3]); } }
          }
        }
        const end = s.i1;
        if (inp.on && isFinite(s.onHi) && s.rthI0 >= 0) { line(s.onHi, s.rthI0, end, inp.cOn, 'ONH', [5, 3]); line(s.onLo, s.rthI0, end, inp.cOn, 'ONL', [5, 3]); }
        if (inp.prev && prev && prev.rthI0 >= 0) {
          line(prev.rthHi, s.i0, end, inp.cPrev, 'PDH', [6, 3]); line(prev.rthLo, s.i0, end, inp.cPrev, 'PDL', [6, 3]); line(prev.rthClose, s.i0, end, inp.cPrev, 'Settl. stim.', [1, 3]);
        }
      }
    },
    table: (out, _inp, chart) => {
      const S = out.extra as Sess[], s = S[S.length - 1], p = S[S.length - 2], th = chart.theme; if (!s) return null;
      const f = (v: number) => (isFinite(v) ? v.toFixed(chart.sym?.digits ?? 2) : '—');
      return { title: 'Sessione CME', color: th.palette[0], rows: [
        ['Overnight', `${f(s.onLo)} – ${f(s.onHi)}`], ['Initial Balance', s.ibEnd >= 0 ? `${f(s.ibLo)} – ${f(s.ibHi)}` : 'in attesa'],
        ['RTH oggi', s.rthI0 >= 0 ? `${f(s.rthLo)} – ${f(s.rthHi)}` : 'non iniziata'], ['Ieri (H / L / C)', p ? `${f(p.rthHi)} / ${f(p.rthLo)} / ${f(p.rthClose)}` : '—'],
        ['Gap d\'apertura', p && s.rthI0 >= 0 ? f(s.rthOpen - p.rthClose) : '—'] ] };
    },
    tableDefault: 'off',
  },
  {
    id: 'domimb', name: 'Squilibrio del DOM (book L2)', short: 'DOM imb', cat: 'Futures', pane: 'sub', needsBook: true,
    desc: 'Per ogni barra: media dello squilibrio tra quantità in bid e in ask sui primi N livelli del book del feed. Positivo = più compratori in attesa, negativo = più venditori.',
    inputs: [num('levels', 'Livelli per lato', 10, 1, 40, 1, 'int'), num('smooth', 'Media mobile', 3, 1, 50, 1, 'int'), col('color', 'Linea', '#00C2FF')],
    compute: ({ bars, inp, chart, theme }) => {
      const snaps = chart.bookSnaps as { t: number; bids: [number, number][]; asks: [number, number][] }[];
      const n = bars.length, v = new Float64Array(n).fill(NaN), cnt = new Float64Array(n);
      if (snaps.length && n) {
        const tf = chart.tfMs; let i = Math.max(0, n - 1);
        for (let k = snaps.length - 1; k >= 0; k--) {
          const s = snaps[k];
          while (i > 0 && bars[i].t > s.t) i--;
          if (s.t < bars[i].t || s.t >= bars[i].t + tf) continue;
          let b = 0, a = 0; for (let j = 0; j < Math.min(inp.levels, s.bids.length); j++) b += s.bids[j][1]; for (let j = 0; j < Math.min(inp.levels, s.asks.length); j++) a += s.asks[j][1];
          if (a + b <= 0) continue;
          const x = (b - a) / (a + b);
          v[i] = isNaN(v[i]) ? x : v[i] + x; cnt[i]++;
        }
        for (let j = 0; j < n; j++) if (cnt[j]) v[j] /= cnt[j];
      }
      const sm = new Float64Array(n).fill(NaN);
      for (let j = 0; j < n; j++) { let s = 0, c = 0; for (let k = Math.max(0, j - inp.smooth + 1); k <= j; k++) if (!isNaN(v[k])) { s += v[k]; c++; } if (c) sm[j] = (s / c) * 100; }
      const colors = Array.from(sm, x => (isNaN(x) ? null : x >= 0 ? theme.up : theme.down));
      return { s: { v: sm }, plots: [{ key: 'v', label: 'Squilibrio %', kind: 'hist', color: inp.color, colors }], levels: [{ v: 0 }, { v: 25, dash: [2, 3] }, { v: -25, dash: [2, 3] }], range: [-100, 100] };
    },
  },
  {
    id: 'iceberg', name: 'Iceberg rilevati (trade + book)', short: 'Iceberg', cat: 'Futures', pane: 'main', needsBook: true, needsTrades: true,
    desc: 'Livelli dove è stato eseguito molto più volume di quello mostrato nel book, mentre il livello restava in piedi: ordini nascosti che si ricaricano. Verde = compratore nascosto sul bid, rosso = venditore nascosto sull\'ask.',
    inputs: [num('mult', 'Eseguito ≥ mostrato ×', 3, 1.5, 50, 0.5), num('min', 'Volume eseguito minimo', 20, 1, 1e6, 1), num('win', 'Finestra (secondi)', 60, 5, 900, 5, 'int'), bool('lines', 'Linee orizzontali dei livelli', true)],
    compute: ({ chart, inp }) => {
      const snaps = chart.bookSnaps as { t: number; bids: [number, number][]; asks: [number, number][] }[];
      const trades = chart.trades as [number, number, number, number][];
      if (!snaps.length || !trades.length) return { s: {}, plots: [], extra: [] };
      const tick = chart.sym?.tick || 0.01, key = (p: number) => Math.round(p / tick);
      // quantita' massima mostrata e ultima volta visibile per (lato, prezzo)
      const shown = new Map<string, { max: number; seen: number }>();
      let si = 0;
      const out: { t: number; p: number; bid: boolean; exec: number; shown: number }[] = [];
      const acc = new Map<string, { t0: number; t1: number; q: number; p: number; bid: boolean }>();
      const t0 = snaps[0].t;
      for (const [t, p, q, s] of trades) {
        if (t < t0) continue;
        while (si < snaps.length && snaps[si].t <= t) {
          const sn = snaps[si++];
          for (const [lv, side] of [[sn.bids.slice(0, 5), 'b'], [sn.asks.slice(0, 5), 'a']] as const) for (const [pp, qq] of lv) {
            const k = side + key(pp), e = shown.get(k);
            if (!e || sn.t - e.seen > inp.win * 1000) shown.set(k, { max: qq, seen: sn.t }); else { e.max = Math.max(e.max, qq); e.seen = sn.t; }
          }
        }
        const bid = s < 0;          // vendita aggressiva = esecuzione sul bid
        const k = (bid ? 'b' : 'a') + key(p), sh = shown.get(k);
        if (!sh || t - sh.seen > 3000) continue;      // il livello deve essere ancora nel book
        let a = acc.get(k);
        if (!a || t - a.t1 > inp.win * 1000) { a = { t0: t, t1: t, q: 0, p, bid }; acc.set(k, a); }
        a.q += q; a.t1 = t;
        if (a.q >= inp.min && a.q >= inp.mult * sh.max && !(a as any).done) { (a as any).done = true; out.push({ t: a.t0, p, bid, exec: a.q, shown: sh.max }); }
        if ((a as any).done) { const last = out[out.length - 1]; if (last && last.p === p && last.bid === bid) last.exec = a.q; }
      }
      return { s: {}, plots: [], extra: out };
    },
    draw: (d, out, inp) => {
      const g = d.g, c = d.chart, th = d.theme;
      for (const e of out.extra) {
        const x = c.xt(e.t); if (x < -20 || x > d.plotW + 20) continue;
        const y = d.y(e.p), colr = e.bid ? th.up : th.down, r = Math.min(14, 4 + Math.sqrt(e.exec / Math.max(1, e.shown)) * 2.5);
        if (inp.lines) { g.strokeStyle = hexA(colr, 0.35); g.setLineDash([2, 3]); g.beginPath(); g.moveTo(x, Math.round(y) + 0.5); g.lineTo(d.plotW, Math.round(y) + 0.5); g.stroke(); g.setLineDash([]); }
        g.fillStyle = hexA(colr, 0.25); g.strokeStyle = colr; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); g.fill(); g.stroke();
        label(g, `${fmtVol(e.exec)}/${fmtVol(e.shown)}`, x + r + 2, y - 2, colr);
      }
    },
    table: (out, _inp, chart) => {
      const L = (out.extra as any[]).slice(-6).reverse(), th = chart.theme;
      if (!L.length) return { title: 'Iceberg', color: th.palette[3], rows: [[{ t: 'Nessuno rilevato (serve il book L2 del feed)', dim: true }]] };
      return { title: 'Iceberg', color: th.palette[3], head: ['Lato', 'Prezzo', 'Eseguito', 'Mostrato'], rows: L.map(e => [{ t: e.bid ? 'Bid' : 'Ask', c: e.bid ? th.up : th.down, b: true }, e.p.toFixed(chart.sym?.digits ?? 2), fmtVol(e.exec), fmtVol(e.shown)]) };
    },
  },
  {
    id: 'tickdelta', name: 'Delta per barra in tick e contratti', short: 'Δ tick', cat: 'Futures', pane: 'sub', needsTrades: true,
    desc: 'Contratti comprati meno venduti a mercato in ogni barra (dai trade del feed, con il lato dell\'aggressore) e numero di trade. Le barre con delta opposto alla candela segnalano assorbimento.',
    inputs: [bool('trades', 'Mostra il numero di trade', false), col('color', 'Colore', '#8B95A4')],
    compute: ({ bars, chart, inp, theme }) => {
      const n = bars.length, dl = new Float64Array(n).fill(NaN), nt = new Float64Array(n).fill(NaN), tr = chart.trades as [number, number, number, number][];
      const tf = chart.tfMs; let k = 0;
      for (let i = 0; i < n; i++) {
        const a = bars[i].t, b = a + tf; let s = 0, c = 0, any = false;
        while (k < tr.length && tr[k][0] < a) k++;
        let j = k; while (j < tr.length && tr[j][0] < b) { s += tr[j][2] * (tr[j][3] > 0 ? 1 : -1); c++; any = true; j++; }
        if (any) { dl[i] = s; nt[i] = c; }
      }
      const colors = Array.from(dl, (v, i) => (isNaN(v) ? null : (v >= 0) === (bars[i].c >= bars[i].o) ? (v >= 0 ? theme.up : theme.down) : hexA(v >= 0 ? theme.up : theme.down, 0.45)));
      const plots: any[] = [{ key: 'd', label: 'Delta', kind: 'hist', color: inp.color, colors }];
      if (inp.trades) plots.push({ key: 'n', label: 'Trade', kind: 'line', color: theme.palette[0], scale: false });
      return { s: { d: dl, n: nt }, plots, levels: [{ v: 0 }] };
    },
  },
];
