/* Indicatori di contesto rifatti (0.8): calendario, derivati, COT, correlazioni, mercati di contesto, opzioni e volatilita'.
   Ogni indicatore ha piu' modalita', una tabella informativa sul grafico e un pannello dedicato. */
import * as data from '../data';
import type { Bar } from '../types';
import { hexA } from '../util';
import { COT_CATS, cotIndex, net, nextCotRelease, oiRegime, valueAt, zScore } from './ctxcalc';
import { big, bigS, countdown, num, pct, sc } from './hud';
import type { Cell, DrawCtx, IndDef, Input, Out, PlotSpec, TableSpec } from './plugin';
import * as T from './ta';
import * as NB from './newsbias';
import { LOCALE } from '../i18n';

const H = 3600_000, DAY = 86_400_000;
const sel = (key: string, label: string, def: string, options: string[], group?: string, hint?: string): Input => ({ key, label, type: 'select', def, options, group, hint });
const nm = (key: string, label: string, def: number, min?: number, max?: number, step?: number, type: 'int' | 'float' = 'float', group?: string, hint?: string): Input => ({ key, label, type, def, min, max, step, group, hint });
const bool = (key: string, label: string, def: boolean, group?: string, hint?: string): Input => ({ key, label, type: 'bool', def, group, hint });
const col = (key: string, label: string, def: string, group = 'Colori'): Input => ({ key, label, type: 'color', def, group });

function derivPeriod(tfMs: number) {
  const m = tfMs / 60000;
  return m <= 5 ? '5m' : m <= 15 ? '15m' : m <= 30 ? '30m' : m <= 60 ? '1h' : m <= 240 ? '4h' : '1d';
}
const VENUES = ['binance', 'bybit', 'Entrambe'];
const venues = (v: string) => (v === 'Entrambe' ? ['binance', 'bybit'] : [v]);
function pill(g: CanvasRenderingContext2D, txt: string, x: number, y: number, bg: string, fg = '#000', right = true) {
  g.font = '600 10px Inter, sans-serif'; const w = g.measureText(txt).width + 10;
  const X = right ? x - w : x;
  g.fillStyle = bg; g.fillRect(X, y - 8, w, 16);
  g.fillStyle = fg; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(txt, X + 5, y + 0.5);
}
const fgFor = (c: string) => { const h = c.replace('#', ''); if (h.length !== 6) return '#000'; const n = parseInt(h, 16); return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) > 140 ? '#000' : '#fff'; };
const lastFinite = (s: ArrayLike<number>) => { for (let i = s.length - 1; i >= 0; i--) if (isFinite(s[i])) return i; return -1; };
const sumSeries = (a: Float64Array, b: Float64Array) => Float64Array.from(a, (v, i) => (isFinite(v) && isFinite(b[i]) ? v + b[i] : isFinite(v) ? v : b[i]));
const pctl = (arr: ArrayLike<number>, v: number) => { const a = Array.from(arr).filter(isFinite); return a.length ? (100 * a.filter(x => x <= v).length) / a.length : NaN; };
const quant = (arr: ArrayLike<number>, q: number) => { const a = Array.from(arr).filter(isFinite).sort((x, y) => x - y); return a.length ? a[Math.floor((a.length - 1) * q)] : NaN; };
const ctxSpot = (chart: any) => (chart.sym?.key?.includes('XAU') ? chart.sym.key : 'spot:XAUUSD');

// ======================================================================= DERIVATI
const oiDef: IndDef = {
  id: 'oi', name: 'Open interest dei perpetual', short: 'OI', cat: 'Contesto oro', pane: 'sub', panel: 'derivs', tableDefault: 'tr',
  desc: 'Contratti aperti sui perpetual XAUUSDT. Con la lettura del regime: OI e prezzo che salgono insieme = nuovi long; prezzo su e OI giù = short che chiudono; prezzo giù e OI su = nuovi short; entrambi giù = long che escono.',
  inputs: [sel('venue', 'Venue', 'binance', VENUES, 'Dati'), sel('style', 'Mostra', 'Open interest', ['Open interest', 'Variazione per barra', 'Entrambi'], 'Dati'),
    bool('regime', 'Colora per regime prezzo / OI', true, 'Lettura', 'Verde nuovi long, verde chiaro short covering, rosso nuovi short, arancio long in uscita'),
    nm('smooth', 'Media della variazione (barre, 0 = no)', 0, 0, 100, 1, 'int', 'Lettura'), col('color', 'Colore OI', '#3FA9F5')],
  compute: ({ bars, chart, inp, tfMs, theme }): Out => {
    let oi: Float64Array = new Float64Array(bars.length).fill(NaN);
    for (const v of venues(inp.venue)) { const dv = data.derivs(v, 'XAUUSDT', derivPeriod(tfMs)); const s = data.alignLast(bars, (dv?.oi || []) as any, tfMs); oi = inp.venue === 'Entrambe' ? sumSeries(oi, s) : s; }
    const n = bars.length, ch = T.make(n), colors: (string | null)[] = new Array(n).fill(null);
    for (let i = 1; i < n; i++) { ch[i] = oi[i] - oi[i - 1]; if (inp.regime && isFinite(ch[i])) colors[i] = oiRegime(bars[i].c - bars[i - 1].c, ch[i]).color; else colors[i] = ch[i] >= 0 ? theme.up : theme.down; }
    const sm = inp.smooth > 0 ? T.sma(ch, inp.smooth) : null;
    const plots: PlotSpec[] = [];
    const s: Record<string, any> = { oi, ch };
    if (inp.style !== 'Variazione per barra') plots.push({ key: 'oi', label: 'OI', kind: inp.style === 'Entrambi' ? 'line' : 'area', color: inp.color, width: 1.6, scale: inp.style !== 'Entrambi' });
    if (inp.style !== 'Open interest') plots.push({ key: 'ch', label: 'ΔOI', kind: 'hist', color: theme.up, colors, scale: inp.style !== 'Entrambi' || true });
    if (sm && inp.style !== 'Open interest') { s.sm = sm; plots.push({ key: 'sm', label: 'Media ΔOI', kind: 'line', color: theme.text2, width: 1.2 }); }
    // con entrambi: OI riscalato sull'ampiezza delle variazioni per stare nello stesso riquadro
    if (inp.style === 'Entrambi') {
      const lo = Math.min(...Array.from(oi).filter(isFinite)), hi = Math.max(...Array.from(oi).filter(isFinite)), m = Math.max(...Array.from(ch).filter(isFinite).map(Math.abs));
      s.oiN = Float64Array.from(oi, v => (isFinite(v) && hi > lo ? ((v - lo) / (hi - lo)) * 2 * m - m : NaN));
      plots[0] = { key: 'oiN', label: 'OI (scala relativa)', kind: 'line', color: inp.color, width: 1.6, legend: false };
    }
    return { s, plots, extra: { oi, venue: inp.venue } };
  },
  table: (out, inp, chart) => {
    const oi = out.extra.oi as Float64Array, bars: Bar[] = chart.bars, i = lastFinite(oi); if (i < 1) return null;
    const th = chart.theme, tf = chart.tfMs;
    const at = (h: number) => { const k = Math.max(0, i - Math.round((h * H) / tf)); return k < i ? { doi: (100 * (oi[i] - oi[k])) / oi[k], dp: (100 * (bars[i].c - bars[k].c)) / bars[k].c } : null; };
    const rows: Cell[][] = [];
    for (const h of [1, 4, 24]) { const r = at(h); if (!r || !isFinite(r.doi)) continue; const rg = oiRegime(r.dp, r.doi); rows.push([`${h}h`, { t: pct(r.dp, 2, true), c: sc(th, r.dp) }, { t: pct(r.doi, 2, true), c: sc(th, r.doi) }, { t: rg.label, c: rg.color }]); }
    return { title: `Open interest · ${inp.venue}`, color: inp.color, head: ['', 'Prezzo', 'OI', 'Lettura'], rows: [[{ t: 'OI attuale', b: true }, '', { t: big(oi[i]), b: true }, { t: 'once', dim: true }], ...rows] };
  },
};

const fundingDef: IndDef = {
  id: 'funding', name: 'Funding rate dei perpetual', short: 'Funding', cat: 'Contesto oro', pane: 'sub', panel: 'derivs', tableDefault: 'tr',
  desc: 'Tasso che i long pagano agli short (o viceversa) ogni 8 ore. Positivo e alto = posizionamento affollato al rialzo; negativo = affollato al ribasso.',
  inputs: [sel('venue', 'Venue', 'binance', VENUES, 'Dati'), sel('unit', 'Unità', '% ogni 8 ore', ['% ogni 8 ore', '% annualizzato'], 'Dati'),
    bool('cum', 'Funding cumulato (linea)', false, 'Lettura', 'Costo totale di tenere un long dall\'inizio del grafico'), nm('avg', 'Media mobile (periodi, 0 = no)', 0, 0, 90, 1, 'int', 'Lettura'),
    nm('hot', 'Soglia "affollato" (% ogni 8h)', 0.01, 0, 0.2, 0.005, 'float', 'Lettura')],
  compute: ({ bars, inp, theme }): Out => {
    const k = inp.unit === '% annualizzato' ? 3 * 365 : 1;
    const series = venues(inp.venue).map(v => ((data.derivs(v, 'XAUUSDT', '1h')?.funding || []) as [number, number][]).map(([t, x]) => [t, x * 100 * k] as [number, number]));
    const al = series.map(sr => data.alignStep(bars, sr as any, 1, 9 * H));
    const f = al.length === 2 ? Float64Array.from(al[0], (v, i) => (isFinite(v) && isFinite(al[1][i]) ? (v + al[1][i]) / 2 : isFinite(v) ? v : al[1][i])) : al[0];
    const hot = inp.hot * k;
    const colors = Array.from(f, v => (!isFinite(v) ? null : v >= hot ? theme.up : v > 0 ? hexA(theme.up, 0.5) : v <= -hot ? theme.down : hexA(theme.down, 0.5)));
    const s: Record<string, any> = { f };
    const plots: PlotSpec[] = [{ key: 'f', label: inp.venue === 'Entrambe' ? 'Funding medio' : 'Funding', kind: 'hist', color: theme.up, colors }];
    if (inp.avg > 0) {
      const sr = series[0], m = sr.map((x, i) => [x[0], sr.slice(Math.max(0, i - inp.avg + 1), i + 1).reduce((a, y) => a + y[1], 0) / Math.min(inp.avg, i + 1)] as [number, number]);
      s.m = data.alignStep(bars, m as any, 1, 9 * H); plots.push({ key: 'm', label: `Media ${inp.avg}`, kind: 'step', color: theme.warn, width: 1.4 });
    }
    if (inp.cum) { let a = 0; const c = series[0].map(([t, v]) => [t, (a += v / k)] as [number, number]); s.c = data.alignStep(bars, c as any); plots.push({ key: 'c', label: 'Cumulato %', kind: 'line', color: theme.palette[2], width: 1.3, scale: false }); }
    return { s, plots, levels: [{ v: hot, color: hexA(theme.up, 0.5) }, { v: 0, dash: [2, 4] }, { v: -hot, color: hexA(theme.down, 0.5) }], extra: { series, k } };
  },
  table: (out, inp, chart) => {
    const th = chart.theme, now = Date.now(), tk = data.derivTickers()?.venues || [];
    const rows: Cell[][] = venues(inp.venue).map((v, j) => {
      const sr = out.extra.series[j] as [number, number][], last = sr[sr.length - 1]?.[1];
      const d7 = sr.filter(x => x[0] > now - 7 * DAY).map(x => x[1]), m7 = d7.length ? d7.reduce((a, b) => a + b, 0) / d7.length : NaN;
      const t = tk.find(x => x.venue === v);
      return [{ t: v === 'binance' ? 'Binance' : 'Bybit', b: true }, { t: num(last, out.extra.k > 1 ? 1 : 4) + '%', c: sc(th, last) }, { t: num(m7, out.extra.k > 1 ? 1 : 4) + '%', c: sc(th, m7) }, t?.next_funding ? countdown(t.next_funding - now) : '—'];
    });
    return { title: 'Funding', color: th.palette[1], head: ['Venue', 'Ultimo', 'Media 7g', 'Prossimo'], rows, foot: inp.unit };
  },
};

const lsDef: IndDef = {
  id: 'lsratio', name: 'Rapporto long/short dei conti', short: 'L/S', cat: 'Contesto oro', pane: 'sub', panel: 'derivs', tableDefault: 'tr',
  desc: 'Numero di conti con posizione long diviso conti short sui perpetual. È la folla retail: valori estremi segnalano un lato affollato, spesso contrario al movimento successivo.',
  inputs: [sel('venue', 'Venue', 'binance', VENUES, 'Dati'), sel('mode', 'Mostra', 'Rapporto', ['Rapporto', '% di conti long'], 'Dati'),
    bool('band', 'Fascia dei valori estremi (10° – 90° percentile)', true, 'Lettura'), nm('smooth', 'Media (barre, 0 = no)', 0, 0, 100, 1, 'int', 'Lettura'), col('color', 'Colore', '#B388FF')],
  compute: ({ bars, inp, tfMs, theme }): Out => {
    const s: Record<string, any> = {}, plots: PlotSpec[] = [];
    const cols = [inp.color, theme.palette[0]];
    let allVals: number[] = [];
    venues(inp.venue).forEach((v, j) => {
      let x = data.alignLast(bars, (data.derivs(v, 'XAUUSDT', derivPeriod(tfMs))?.ls || []) as any, tfMs);
      if (inp.mode !== 'Rapporto') x = Float64Array.from(x, r => (isFinite(r) ? (100 * r) / (1 + r) : NaN));
      if (inp.smooth > 0) x = T.sma(x, inp.smooth);
      s['v' + j] = x; allVals = allVals.concat(Array.from(x).filter(isFinite));
      plots.push({ key: 'v' + j, label: v === 'binance' ? 'Binance' : 'Bybit', kind: 'line', color: cols[j], width: 1.6 });
    });
    const mid = inp.mode === 'Rapporto' ? 1 : 50;
    const out: Out = { s, plots, levels: [{ v: mid, dash: [2, 4], label: inp.mode === 'Rapporto' ? 'parità' : '50%' }], extra: { all: allVals } };
    if (inp.band && allVals.length > 20) out.bands = [{ lo: quant(allVals, 0.9), hi: 1e6, color: hexA(theme.down, 0.07) }, { lo: -1e6, hi: quant(allVals, 0.1), color: hexA(theme.up, 0.07) }];
    return out;
  },
  table: (out, inp, chart) => {
    const rows: Cell[][] = [];
    for (const pl of out.plots) {
      const s = out.s[pl.key], i = lastFinite(s); if (i < 0) continue;
      const v = s[i], p = pctl(s, v), r = inp.mode === 'Rapporto' ? v : v / (100 - v);
      rows.push([{ t: pl.label, c: pl.color, b: true }, num(v, inp.mode === 'Rapporto' ? 2 : 1), pct((100 * r) / (1 + r), 0), { t: num(p, 0), bar: p / 100, barColor: 'rgba(179,136,255,.25)' }]);
    }
    return { title: 'Long / short conti', color: inp.color, head: ['Venue', 'Valore', '% long', 'Percentile'], rows };
  },
};

const takerDef: IndDef = {
  id: 'takerflow', name: 'Flusso aggressivo dei taker (acquisti contro vendite)', short: 'Taker', cat: 'Contesto oro', pane: 'sub', panel: 'derivs', tableDefault: 'tr',
  desc: 'Volume a mercato in acquisto e in vendita sul perpetual Binance. Il delta cumulato che sale mentre il prezzo scende (o viceversa) indica assorbimento.',
  inputs: [sel('mode', 'Mostra', 'Delta (acquisti − vendite)', ['Rapporto acquisti / vendite', 'Delta (acquisti − vendite)', 'Delta cumulato'], 'Dati'), nm('smooth', 'Media (barre, 0 = no)', 0, 0, 100, 1, 'int', 'Lettura')],
  compute: ({ bars, tfMs, inp, theme }): Out => {
    const raw = (data.derivs('binance', 'XAUUSDT', derivPeriod(tfMs))?.taker || []) as [number, number, number][];
    const b = data.alignLast(bars, raw.map(x => [x[0], x[1]]) as any, tfMs), sl = data.alignLast(bars, raw.map(x => [x[0], x[2]]) as any, tfMs);
    let v: Float64Array; let kind: PlotSpec['kind'] = 'hist'; const levels: Out['levels'] = [];
    if (inp.mode.startsWith('Rapporto')) { v = Float64Array.from(b, (x, i) => (sl[i] > 0 ? x / sl[i] : NaN)); kind = 'line'; levels.push({ v: 1, dash: [2, 4] }); }
    else if (inp.mode.startsWith('Delta (')) { v = Float64Array.from(b, (x, i) => x - sl[i]); levels.push({ v: 0, dash: [2, 4] }); }
    else { let a = 0; v = Float64Array.from(b, (x, i) => (isFinite(x - sl[i]) ? (a += x - sl[i]) : NaN)); kind = 'area'; }
    if (inp.smooth > 0) v = T.sma(v, inp.smooth);
    return { s: { v, b, sl }, plots: [{ key: 'v', label: inp.mode.split(' (')[0], kind, color: kind === 'hist' ? theme.up : theme.palette[3], colors: kind === 'hist' ? Array.from(v, x => (x >= 0 ? theme.up : theme.down)) : undefined, width: 1.5 }], levels, extra: raw };
  },
  table: (out, _inp, chart) => {
    const raw = out.extra as [number, number, number][]; if (!raw.length) return null;
    const th = chart.theme, end = raw[raw.length - 1][0];
    const win = (h: number) => { const r = raw.filter(x => x[0] > end - h * H); const b = r.reduce((a, x) => a + x[1], 0), s = r.reduce((a, x) => a + x[2], 0); return [b, s]; };
    return { title: 'Flusso taker · Binance', color: th.palette[3], head: ['Finestra', 'Acquisti', 'Vendite', 'Delta', 'B/S'], rows: [1, 4, 24].map(h => { const [b, s] = win(h); return [`${h}h`, big(b), big(s), { t: bigS(b - s), c: sc(th, b - s) }, num(s ? b / s : NaN, 2)]; }) };
  },
};

// ======================================================================= COT
const cotDef: IndDef = {
  id: 'cot', name: 'COT CFTC: posizionamento sull\'oro per categoria', short: 'COT', cat: 'Contesto oro', pane: 'sub', panel: 'cot', tableDefault: 'tr',
  desc: 'Report settimanale Commitments of Traders sull\'oro COMEX, per categoria di operatore: managed money (fondi), produttori, swap dealer, altri grandi operatori e piccoli. Indice COT = dove si trova il netto tra minimo e massimo del periodo.',
  inputs: [sel('show', 'Mostra', 'Netto per categoria', ['Netto per categoria', 'Indice COT', '% dell\'open interest', 'Long e short (managed money)', 'Variazione settimanale'], 'Dati'),
    bool('mm', 'Managed money', true, 'Categorie'), bool('prod', 'Produttori e commercianti', true, 'Categorie'), bool('swap', 'Swap dealer', false, 'Categorie'), bool('other', 'Altri grandi operatori', false, 'Categorie'), bool('nr', 'Piccoli operatori', false, 'Categorie'),
    nm('look', 'Periodo dell\'indice COT (settimane)', 52, 13, 260, 1, 'int', 'Indice COT'), nm('ext', 'Soglia estremi indice', 20, 5, 40, 1, 'int', 'Indice COT', 'Fasce sotto la soglia e sopra 100 − soglia')],
  compute: ({ bars, inp, theme }): Out => {
    const rows = data.cot() || [];
    const cats = COT_CATS.filter(c => inp[c.k]);
    const s: Record<string, any> = {}, plots: PlotSpec[] = [];
    let show = inp.show; if (!['Netto per categoria', 'Indice COT', '% dell\'open interest', 'Long e short (managed money)', 'Variazione settimanale'].includes(show)) show = 'Netto per categoria';
    const step = (vals: number[]) => data.alignStep(bars, rows.map((r, i) => [r.t + 3 * DAY, vals[i]]) as any);
    const out: Out = { s, plots, levels: [], extra: { rows } };
    if (show === 'Long e short (managed money)') {
      s.l = step(rows.map(r => r.mm_long)); s.sh = step(rows.map(r => -r.mm_short)); s.n = step(rows.map(r => r.mm_long - r.mm_short));
      plots.push({ key: 'l', label: 'MM long', kind: 'hist', color: hexA(theme.up, 0.6) }, { key: 'sh', label: 'MM short', kind: 'hist', color: hexA(theme.down, 0.6) }, { key: 'n', label: 'MM netto', kind: 'step', color: COT_CATS[0].color, width: 1.8 });
      out.levels!.push({ v: 0, dash: [2, 4] });
      return out;
    }
    for (const c of cats) {
      const nv = rows.map(r => net(r, c));
      let vals: number[];
      if (show === 'Indice COT') vals = nv.map((_, i) => cotIndex(nv, i, inp.look));
      else if (show === '% dell\'open interest') vals = nv.map((v, i) => (100 * v) / rows[i].oi);
      else if (show === 'Variazione settimanale') vals = nv.map((v, i) => (i ? v - nv[i - 1] : NaN));
      else vals = nv;
      s[c.k] = step(vals);
      plots.push({ key: c.k, label: c.short, kind: show === 'Variazione settimanale' && cats.length === 1 ? 'hist' : 'step', color: c.color, width: c.k === 'mm' ? 1.9 : 1.4, colors: show === 'Variazione settimanale' && cats.length === 1 ? Array.from(s[c.k] as Float64Array, (v: number) => (v >= 0 ? theme.up : theme.down)) : undefined });
    }
    if (show === 'Indice COT') { out.range = [0, 100]; out.levels!.push({ v: 100 - inp.ext }, { v: 50, dash: [2, 4] }, { v: inp.ext }); }
    else out.levels!.push({ v: 0, dash: [2, 4] });
    return out;
  },
  table: (out, inp, chart) => {
    const rows = out.extra.rows as data.CotRow[]; if (rows.length < 2) return null;
    const th = chart.theme, n = rows.length, L = rows[n - 1];
    const t: Cell[][] = COT_CATS.filter(c => inp[c.k] || c.k === 'mm').map(c => {
      const nv = rows.map(r => net(r, c)), v = nv[n - 1], d = v - nv[n - 2], ix = cotIndex(nv, n - 1, inp.look);
      return [{ t: c.short, c: c.color, b: true }, big(v), { t: bigS(d), c: sc(th, d) }, { t: num(ix, 0), c: ix >= 100 - inp.ext ? th.up : ix <= inp.ext ? th.down : th.text, bar: ix / 100, barColor: 'rgba(63,169,245,.25)' }];
    });
    const mmN = rows.map(r => r.mm_long - r.mm_short);
    return { title: `COT · ${new Date(L.t).toLocaleDateString(LOCALE, { day: '2-digit', month: 'short' })}`, color: COT_CATS[0].color, head: ['', 'Netto', 'Δ sett.', `Indice ${inp.look}s`], rows: t,
      foot: `z-score MM ${num(zScore(mmN, n - 1, 52), 2)} · prossimo report tra ${countdown(nextCotRelease() - Date.now())}` };
  },
};

// ======================================================================= CORRELAZIONI E CONTESTO
const CTX_LIST = ['DXY', 'XAGUSD', 'EURUSD', 'USDJPY', 'US500', 'US10Y_REAL'];
const corrDef: IndDef = {
  id: 'corr', name: 'Correlazione mobile con i mercati di contesto', short: 'Corr', cat: 'Contesto oro', pane: 'sub', panel: 'corr', tableDefault: 'tr',
  desc: 'Correlazione dei rendimenti barra per barra tra l\'oro e uno o più mercati. Vicino a −1 = si muovono in senso opposto (tipico con dollaro e tassi reali). Beta = quanto si muove l\'oro per 1% del mercato.',
  inputs: [sel('sym', 'Mercato principale', 'DXY', CTX_LIST, 'Mercati'), bool('xag', 'Aggiungi argento', false, 'Mercati'), bool('dxy', 'Aggiungi DXY', false, 'Mercati'), bool('real', 'Aggiungi tassi reali 10 anni', false, 'Mercati'), bool('spx', 'Aggiungi S&P 500', false, 'Mercati'),
    nm('len', 'Barre', 50, 10, 500, 1, 'int', 'Calcolo'), bool('bands', 'Fasce di correlazione forte (|ρ| > 0,5)', true, 'Calcolo')],
  compute: ({ bars, inp, tfMs, theme }): Out => {
    const list = [inp.sym, ...(inp.xag ? ['XAGUSD'] : []), ...(inp.dxy ? ['DXY'] : []), ...(inp.real ? ['US10Y_REAL'] : []), ...(inp.spx ? ['US500'] : [])].filter((x, i, a) => a.indexOf(x) === i);
    const s: Record<string, any> = {}, plots: PlotSpec[] = [], info: any[] = [];
    list.forEach((sym, j) => {
      const daily = sym.startsWith('US10Y');
      const other = data.ctxBars(`ctx:${sym}`, daily ? 86400 : tfMs / 1000) || [];
      const n = bars.length, out = T.make(n), beta = T.make(n), xs: number[] = [], ys: number[] = [], idx: number[] = [];
      let L = inp.len;
      if (daily && tfMs < DAY) {
        // mercato solo giornaliero: correlazione sui rendimenti giornalieri, riportata su tutte le barre del giorno
        const dk = (t: number) => Math.floor(t / DAY), gold = new Map<number, number>(), firstIdx = new Map<number, number>();
        bars.forEach((b, i) => { gold.set(dk(b.t), b.c); if (!firstIdx.has(dk(b.t))) firstIdx.set(dk(b.t), i); });
        const om = new Map(other.map(b => [dk(b.t), b.c]));
        const days = [...gold.keys()].sort((a, b) => a - b);
        for (let k = 1; k < days.length; k++) {
          const g1 = gold.get(days[k])!, g0 = gold.get(days[k - 1])!, a = om.get(days[k]) ?? om.get(days[k] - 1), b = om.get(days[k - 1]) ?? om.get(days[k - 1] - 1);
          if (a === undefined || b === undefined || !(b > 0) || !(g0 > 0)) continue;
          xs.push(Math.log(g1 / g0)); ys.push(Math.log(a / b)); idx.push(firstIdx.get(days[k])!);
        }
        L = Math.min(L, Math.max(5, xs.length));
      } else {
        const om = new Map(other.map(b => [b.t, b.c]));
        for (let i = 1; i < n; i++) {
          const a = om.get(bars[i].t), b = om.get(bars[i - 1].t);
          if (a === undefined || b === undefined || !(b > 0) || !(bars[i - 1].c > 0)) continue;
          xs.push(Math.log(bars[i].c / bars[i - 1].c)); ys.push(Math.log(a / b)); idx.push(i);
        }
      }
      for (let k = L - 1; k < xs.length; k++) {
        let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let q = k - L + 1; q <= k; q++) { sx += xs[q]; sy += ys[q]; sxx += xs[q] * xs[q]; syy += ys[q] * ys[q]; sxy += xs[q] * ys[q]; }
        const cov = sxy / L - (sx / L) * (sy / L), vx = sxx / L - (sx / L) ** 2, vy = syy / L - (sy / L) ** 2;
        if (vx > 0 && vy > 0) { out[idx[k]] = cov / Math.sqrt(vx * vy); beta[idx[k]] = cov / vy; }
      }
      if (daily && tfMs < DAY) for (let i = 1; i < n; i++) { if (!isFinite(out[i]) && isFinite(out[i - 1])) { out[i] = out[i - 1]; beta[i] = beta[i - 1]; } }
      s['c' + j] = out;
      const cc = [theme.palette[1], theme.palette[0], theme.palette[2], theme.palette[3], theme.palette[4]][j % 5];
      plots.push({ key: 'c' + j, label: `ρ ${sym}`, kind: 'line', color: cc, width: j ? 1.2 : 1.7 });
      const last = other[other.length - 1], dayAgo = other.find(b => b.t >= (last?.t ?? 0) - DAY);
      info.push({ sym, c: out, beta, color: cc, last: last?.c, chg: last && dayAgo ? (100 * (last.c - dayAgo.c)) / dayAgo.c : NaN });
    });
    const out: Out = { s, plots, range: [-1, 1], levels: [{ v: 0, dash: [2, 4] }, { v: 0.5, dash: [2, 4] }, { v: -0.5, dash: [2, 4] }], extra: info };
    if (inp.bands) out.bands = [{ lo: 0.5, hi: 1, color: 'rgba(63,169,245,.05)' }, { lo: -1, hi: -0.5, color: 'rgba(255,111,181,.05)' }];
    return out;
  },
  table: (out, _inp, chart) => {
    const th = chart.theme;
    return { title: 'Correlazioni con l\'oro', color: th.palette[1], head: ['Mercato', 'ρ', 'Min / max', 'Beta', 'Δ 24h'], rows: (out.extra as any[]).map(x => {
      const i = lastFinite(x.c), v = x.c[i], vals = Array.from(x.c as Float64Array).filter(isFinite);
      return [{ t: x.sym, c: x.color, b: true }, { t: num(v, 2), c: v <= -0.5 ? th.palette[4] : v >= 0.5 ? th.palette[0] : th.text, bar: v, barColor: v >= 0 ? 'rgba(63,169,245,.25)' : 'rgba(255,111,181,.25)' },
        vals.length ? `${num(Math.min(...vals), 2)} / ${num(Math.max(...vals), 2)}` : '—', num(x.beta[i], 2), { t: pct(x.chg, 2, true), c: sc(th, x.chg) }];
    }) };
  },
};

const ctxLineDef: IndDef = {
  id: 'ctxline', name: 'Mercato di contesto sotto il grafico (DXY, argento, tassi…)', short: 'Contesto', cat: 'Contesto oro', pane: 'sub', tableDefault: 'tr',
  desc: 'Un mercato collegato all\'oro nel suo riquadro, come prezzo, variazione percentuale dall\'inizio della giornata o rapporto oro/mercato. Si può invertire (es. DXY capovolto, per vederlo "nello stesso verso" dell\'oro).',
  inputs: [sel('sym', 'Mercato', 'DXY', ['DXY', 'XAGUSD', 'EURUSD', 'USDJPY', 'US500', 'US10Y', 'US10Y_REAL', 'GVZ'], 'Dati'), sel('mode', 'Mostra', 'Prezzo', ['Prezzo', 'Variazione % dall\'apertura del giorno', 'Rapporto oro / mercato'], 'Dati'),
    bool('inv', 'Inverti (scala capovolta)', false, 'Dati'), bool('gold', 'Sovrapponi l\'oro (variazione %)', false, 'Dati', 'Solo con "Variazione %"'), col('color', 'Colore', '#00E5D4')],
  compute: ({ bars, inp, tfMs, theme }): Out => {
    const daily = inp.sym.startsWith('US10Y') || inp.sym === 'GVZ';
    const other = data.ctxBars(`ctx:${inp.sym}`, daily ? 86400 : tfMs / 1000) || [];
    let v = daily ? data.alignStep(bars, other.map(b => [b.t, b.c]) as any) : (() => { const m = new Map(other.map(b => [b.t, b.c])); return Float64Array.from(bars, b => m.get(b.t) ?? NaN); })();
    const raw = v;
    const s: Record<string, any> = {}, plots: PlotSpec[] = [];
    if (inp.mode.startsWith('Variazione')) {
      const dayPct = (arr: ArrayLike<number>) => { const o = T.make(bars.length); let key = -1, open = NaN; for (let i = 0; i < bars.length; i++) { const k = Math.floor((bars[i].t + 2 * H) / DAY); if (k !== key) { key = k; open = NaN; } if (!isFinite(open) && isFinite(arr[i])) open = arr[i]; o[i] = (100 * (arr[i] - open)) / open; } return o; };
      v = dayPct(v);
      if (inp.gold) { s.g = dayPct(Float64Array.from(bars, b => b.c)); plots.push({ key: 'g', label: 'Oro %', kind: 'line', color: theme.text2, width: 1.1, dash: [3, 3] }); }
    } else if (inp.mode.startsWith('Rapporto')) v = Float64Array.from(bars, (b, i) => (raw[i] > 0 ? b.c / raw[i] : NaN));
    if (inp.inv) { v = Float64Array.from(v, x => -x); if (s.g) s.g = Float64Array.from(s.g as Float64Array, (x: number) => x); }
    s.v = v;
    plots.unshift({ key: 'v', label: inp.mode.startsWith('Rapporto') ? `Oro / ${inp.sym}` : inp.sym + (inp.inv ? ' (inv.)' : ''), kind: daily ? 'step' : 'area', color: inp.color, width: 1.6 });
    return { s, plots, levels: inp.mode.startsWith('Variazione') ? [{ v: 0, dash: [2, 4] }] : [], extra: { raw, other } };
  },
  table: (out, inp, chart) => {
    const o = out.extra.other as Bar[]; if (!o?.length) return null;
    const th = chart.theme, last = o[o.length - 1], d1 = o.find(b => b.t >= last.t - DAY) || o[0], w1 = o.find(b => b.t >= last.t - 7 * DAY) || o[0];
    const dig = last.c > 100 ? 2 : last.c > 10 ? 3 : 5;
    return { title: inp.sym, color: inp.color, rows: [['Ultimo', { t: num(last.c, dig), b: true }], ['24 ore', { t: pct((100 * (last.c - d1.c)) / d1.c, 2, true), c: sc(th, last.c - d1.c) }], ['7 giorni', { t: pct((100 * (last.c - w1.c)) / w1.c, 2, true), c: sc(th, last.c - w1.c) }]] };
  },
};

// ======================================================================= CALENDARIO
const calDef: IndDef = {
  id: 'calendar', name: 'Calendario economico sul grafico', short: 'Calendario', cat: 'Contesto oro', pane: 'main', panel: 'calendar', tableDefault: 'bl',
  desc: 'Eventi macro (CPI, NFP, FOMC…) dal calendario gratuito di ForexFactory con analisi direzionale: prima dell\'uscita dice cosa fare se il dato esce sopra o sotto le attese, dopo l\'uscita misura la sorpresa, la somma agli eventi usciti insieme e la confronta con la reazione del prezzo.',
  inputs: [sel('cur', 'Valute', 'USD', ['USD', 'USD+EUR', 'USD+EUR+GBP', 'Tutte'], 'Eventi'), sel('impact', 'Impatto minimo', 'Alto', ['Alto', 'Medio', 'Basso'], 'Eventi'),
    bool('labels', 'Mostra titoli', true, 'Aspetto'), bool('past', 'Mostra eventi passati', true, 'Aspetto'), nm('zone', 'Zona di rischio attorno agli eventi ad alto impatto (minuti, 0 = no)', 15, 0, 240, 5, 'int', 'Aspetto'),
    bool('bias', 'Analisi direzionale (long/short) per il simbolo del grafico', true, 'Analisi'),
    bool('proj', 'Freccia della direzione dopo l\'uscita', true, 'Analisi'),
    nm('react', 'Minuti di reazione del prezzo da controllare', 15, 1, 120, 1, 'int', 'Analisi', 'Dopo l\'uscita il verdetto viene confrontato con il movimento del prezzo in questi minuti'),
    nm('rows', 'Righe nella tabella', 6, 2, 15, 1, 'int', 'Tabella')],
  compute: ({ inp, bars, chart }) => {
    const ev = data.calendar() || [];
    const curs = inp.cur === 'Tutte' ? null : inp.cur.split('+');
    const rank: Record<string, number> = { High: 3, Medium: 2, Low: 1, Holiday: 0 };
    const min = inp.impact === 'Alto' ? 3 : inp.impact === 'Medio' ? 2 : 1;
    const list = ev.filter(e => (!curs || curs.includes(e.country)) && (rank[e.impact] ?? 0) >= min);
    const sym = chart?.sym?.name || 'XAUUSD';
    const an = list.map(e => NB.analyze(e, sym));
    const ver = inp.bias ? NB.verdicts(an, bars, inp.react) : [];
    return { s: {}, plots: [], extra: { list, an, ver, sym } };
  },
  draw: (d: DrawCtx, out, inp) => {
    const g = d.g, c = d.chart, now = Date.now(), th = d.theme;
    const { list, an, ver } = out.extra as { list: data.CalEvent[]; an: NB.Analysis[]; ver: NB.Verdict[] };
    const t0 = c.tIdx(d.from - 1), t1 = c.tIdx(d.to + 40);
    let lastX = -1e9, row = 0;
    const dirCol = (v: number) => (v > 0 ? th.up : v < 0 ? th.down : th.text3);
    list.forEach((e, k) => {
      if (e.t < t0 || e.t > t1 || (!inp.past && e.t < now)) return;
      const x = Math.round(c.xt(e.t)) + 0.5; if (x < 0 || x > d.plotW) return;
      const colr = e.impact === 'High' ? th.down : e.impact === 'Medium' ? th.warn : th.text3;
      const future = e.t > now;
      if (inp.zone > 0 && e.impact === 'High') { const xa = c.xt(e.t - inp.zone * 60_000), xb = c.xt(e.t + inp.zone * 60_000); g.fillStyle = hexA(colr, future ? 0.07 : 0.04); g.fillRect(xa, d.top, Math.max(1, xb - xa), d.height); }
      g.strokeStyle = hexA(colr, future ? 0.9 : 0.45); g.lineWidth = 1; g.setLineDash(future ? [4, 3] : [2, 4]);
      g.beginPath(); g.moveTo(x, d.top); g.lineTo(x, d.top + d.height); g.stroke(); g.setLineDash([]);
      row = x - lastX < 150 ? (row + 1) % 4 : 0; lastX = x;
      if (inp.labels) {
        const y = d.top + 12 + row * 34;
        const txt = `${e.country} ${e.title}${e.actual ? ' · ' + e.actual : e.forecast ? ' · att. ' + e.forecast : ''}`;
        pill(g, txt.length > 40 ? txt.slice(0, 39) + '…' : txt, x + 3, y, hexA(colr, future ? 0.9 : 0.5), '#000', false);
        // scenari prima dell'uscita
        const a = an[k];
        if (inp.bias && future && a.rule && a.ifAbove) {
          const ref = e.forecast || e.previous || '';
          const sTxt = `> ${ref} ${NB.dirArrow(a.ifAbove)} ${NB.dirWord(a.ifAbove)} · < ${ref} ${NB.dirArrow(a.ifBelow)} ${NB.dirWord(a.ifBelow)}`;
          g.font = '600 10px Inter, sans-serif'; const w = g.measureText(sTxt).width + 10;
          g.fillStyle = 'rgba(0,0,0,0.72)'; g.fillRect(x + 3, y + 9, w, 15);
          g.textBaseline = 'middle'; g.textAlign = 'left';
          const half = sTxt.indexOf(' · ');
          g.fillStyle = dirCol(a.ifAbove); g.fillText(sTxt.slice(0, half), x + 8, y + 17);
          const w1 = g.measureText(sTxt.slice(0, half) + ' · ').width;
          g.fillStyle = dirCol(a.ifBelow); g.fillText(sTxt.slice(half + 3), x + 8 + w1, y + 17);
        }
      }
    });
    if (!inp.bias) return;
    // verdetto dopo l'uscita: badge e freccia di direzione
    const bars = c.bars as Bar[];
    const atr = (() => { let s = 0, n = 0; for (let i = Math.max(1, bars.length - 120); i < bars.length; i++) { s += bars[i].h - bars[i].l; n++; } return n ? s / n : 0; })();
    for (const v of ver) {
      if (v.t < t0 || v.t > t1) continue;
      const x = c.xt(v.t); if (x < -50 || x > d.plotW + 50) continue;
      const fd = v.finalDir, col = fd > 0 ? th.up : fd < 0 ? th.down : th.text3;
      const i0 = bars.findIndex(b => b.t + c.tfMs > v.t);
      if (i0 < 0) continue;
      const p0 = bars[i0].o, y0 = d.y(p0);
      if (inp.proj && fd !== 0 && atr > 0) {
        const mag = (v.strength === 'forte' ? 3 : v.strength === 'moderato' ? 2 : 1.2) * atr * Math.max(1, Math.sqrt(30 * 60_000 / c.tfMs) / 3);
        const x1 = c.xt(v.t + Math.max(30 * 60_000, 6 * c.tfMs)), y1 = d.y(p0 + fd * mag);
        g.strokeStyle = hexA(col, 0.9); g.lineWidth = 2; g.setLineDash([6, 4]);
        g.beginPath(); g.moveTo(x, y0); g.lineTo(x1, y1); g.stroke(); g.setLineDash([]);
        const ang = Math.atan2(y1 - y0, x1 - x);
        g.fillStyle = col; g.beginPath(); g.moveTo(x1, y1);
        g.lineTo(x1 - 11 * Math.cos(ang - 0.45), y1 - 11 * Math.sin(ang - 0.45)); g.lineTo(x1 - 11 * Math.cos(ang + 0.45), y1 - 11 * Math.sin(ang + 0.45)); g.closePath(); g.fill();
        g.fillStyle = hexA(col, 0.12); g.beginPath(); g.arc(x, y0, 5, 0, Math.PI * 2); g.fill();
        g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y0, 5, 0, Math.PI * 2); g.stroke();
      }
      const label = `${NB.dirArrow(fd)} ${NB.dirWord(fd)}${v.strength !== 'in linea' ? ' ' + v.strength : ''}${v.confirmed === true ? ' ✓' : v.confirmed === false ? ' ⚠' : ''}`;
      g.font = '700 11px Inter, sans-serif'; const w = g.measureText(label).width + 14;
      const by = Math.max(d.top + 4, Math.min(d.top + d.height - 22, fd >= 0 ? y0 + 14 : y0 - 34));
      g.fillStyle = col; g.fillRect(x + 6, by, w, 20);
      g.fillStyle = fd === 0 ? '#000' : fgFor(col); g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(label, x + 13, by + 10.5);
    }
  },
  table: (out, inp, chart) => {
    const th = chart.theme, now = Date.now();
    const { list, an, ver, sym } = out.extra as { list: data.CalEvent[]; an: NB.Analysis[]; ver: NB.Verdict[]; sym: string };
    const idx = list.map((e, i) => i).filter(i => list[i].t > now - 6 * 3600_000).slice(0, inp.rows);
    const dirC = (v: number) => (v > 0 ? th.up : v < 0 ? th.down : th.text3);
    let title = 'Prossimi eventi', foot: string | undefined;
    if (inp.bias) {
      const last = [...ver].reverse().find(v => v.t > now - 12 * 3600_000);
      title = last ? `Notizie ${sym} · ultima: ${NB.dirArrow(last.finalDir)} ${NB.dirWord(last.finalDir)}${last.strength !== 'in linea' ? ' ' + last.strength : ''}${last.confirmed === true ? ' ✓' : last.confirmed === false ? ' ⚠' : ''}` : `Notizie · direzione per ${sym}`;
      const nx = an.find(a => a.ev.t > now && a.rule && a.ev.impact === 'High') || an.find(a => a.ev.t > now && a.rule);
      foot = nx ? `Prossima ${nx.ev.title} tra ${countdown(nx.ev.t - now)}: sopra ${nx.ev.forecast || 'le attese'} ${NB.dirArrow(nx.ifAbove)} ${NB.dirWord(nx.ifAbove)}, sotto ${NB.dirArrow(nx.ifBelow)} ${NB.dirWord(nx.ifBelow)}${nx.expDir ? ` · consenso ${nx.expDir > 0 ? 'a favore' : 'contro'}` : ''}` : '↑ sopra le attese · ↓ sotto · ✓ confermato dal prezzo';
    }
    if (!idx.length) return { title, color: th.down, rows: [[{ t: 'Nessun evento in arrivo con questi filtri', dim: true }]], foot };
    const rows: Cell[][] = idx.map(i => {
      const e = list[i], a = an[i];
      const colr = e.impact === 'High' ? th.down : e.impact === 'Medium' ? th.warn : th.text3;
      let bias: Cell = '—';
      if (inp.bias && a.rule) {
        if (e.t > now) bias = { t: `↑${NB.dirArrow(a.ifAbove)} ↓${NB.dirArrow(a.ifBelow)}`, c: dirC(a.ifAbove) };
        else { const v = ver.find(x => x.events.includes(a)); bias = v ? { t: `${NB.dirArrow(v.finalDir)} ${NB.dirWord(v.finalDir)}`, c: dirC(v.finalDir), b: true } : '—'; }
      }
      return [new Date(e.t).toLocaleString(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' }), { t: e.country, c: colr, b: true }, { t: e.title, a: 'l' as const },
        e.actual ? { t: e.actual, b: true } : e.forecast ? { t: e.forecast, dim: true } : '—', bias,
        { t: e.t > now ? countdown(e.t - now) : 'uscito', c: e.t - now < 3600_000 && e.t > now ? th.warn : undefined }];
    });
    return { title, color: th.down, head: ['Quando', '', 'Evento', 'Dato', 'Bias', 'Tra'], rows, foot };
  },
};

// ======================================================================= OPZIONI E VOLATILITA'
function nearestExp(o: any, dte: number) { return o?.expiries?.length ? o.expiries.reduce((a: any, b: any) => (Math.abs(b.dte - dte) < Math.abs(a.dte - dte) ? b : a)) : null; }
function optLevels(o: any, inp: any) {
  const lv: { p: number; label: string; kind: string; w: number }[] = [], g = o.gex;
  if (inp.flip && g.flip_x) lv.push({ p: g.flip_x, label: 'Gamma zero', kind: 'flip', w: 1.6 });
  if (inp.walls && g.call_wall_x) lv.push({ p: g.call_wall_x, label: 'Call wall', kind: 'call', w: 1.6 });
  if (inp.walls && g.put_wall_x) lv.push({ p: g.put_wall_x, label: 'Put wall', kind: 'put', w: 1.6 });
  if (inp.hvl && g.hvl_x) lv.push({ p: g.hvl_x, label: 'OI massimo', kind: 'hvl', w: 1.2 });
  const maxAbs = Math.max(1, ...g.top.map((t: any) => Math.abs(t.net)));
  for (const t of g.top.slice(0, inp.top)) if (t.x && !lv.some(l => Math.abs(l.p - t.x) < 0.5)) lv.push({ p: t.x, label: `GEX ${t.net >= 0 ? '+' : '−'}${big(Math.abs(t.net))}`, kind: t.net >= 0 ? 'pos' : 'neg', w: 0.6 + Math.abs(t.net) / maxAbs });
  if (inp.pain && o.expiries.length) { const e = nearestExp(o, 30); if (e?.max_pain_x) lv.push({ p: e.max_pain_x, label: `Max pain ${e.exp.slice(4, 6)}/${e.exp.slice(2, 4)}`, kind: 'pain', w: 1 }); }
  return lv;
}
const gexDef: IndDef = {
  id: 'gexlv', name: 'Livelli delle opzioni: gamma zero, call wall, put wall, OI, max pain', short: 'Opzioni', cat: 'Volatilità e opzioni', pane: 'main', panel: 'options', tableDefault: 'tl',
  desc: 'Dalle opzioni sull\'ETF GLD (CBOE, ritardo ~15 min) riportate in prezzi XAUUSD. Sopra il gamma zero i market maker frenano il prezzo, sotto lo amplificano. Call e put wall fanno spesso da resistenza e supporto. Con "storico" i livelli seguono il tempo come linee a gradini.',
  inputs: [bool('flip', 'Gamma zero (flip)', true, 'Livelli'), bool('walls', 'Call wall e put wall', true, 'Livelli'), bool('hvl', 'Strike con più open interest', true, 'Livelli'), nm('top', 'Altri strike con più gamma', 3, 0, 6, 1, 'int', 'Livelli'), bool('pain', 'Max pain (scadenza ~30g)', true, 'Livelli'),
    bool('zones', 'Sfondo del regime di gamma (positivo sopra il flip, negativo sotto)', true, 'Aspetto'), bool('hist', 'Storico dei livelli (gradini nel tempo)', true, 'Aspetto', 'Lo storico si costruisce mentre Kairos è acceso'),
    sel('lab', 'Etichette', 'Con distanza dal prezzo', ['Con distanza dal prezzo', 'Solo nome', 'Nessuna'], 'Aspetto'),
    col('cFlip', 'Gamma zero', '#FF9F1C'), col('cCall', 'Call wall', '#00E5D4'), col('cPut', 'Put wall', '#FF6FB5')],
  compute: ({ inp }) => {
    const o = data.options(); if (!o?.ok) return { s: {}, plots: [], extra: { lv: [], o: null } };
    return { s: {}, plots: [], extra: { lv: optLevels(o, inp), o, hist: inp.hist ? data.optHistory(30) || [] : [] } };
  },
  scaleRange: () => null,
  drawBehind: true,
  draw: (d, out, inp) => {
    const g = d.g, th = d.theme, c = d.chart, o = out.extra.o; if (!o) return;
    const colr: Record<string, string> = { flip: inp.cFlip, call: inp.cCall, put: inp.cPut, pos: inp.cCall, neg: inp.cPut, pain: th.text2, hvl: th.palette[2] };
    const flip = o.gex.flip_x;
    if (inp.zones && flip) {
      const y = d.y(flip);
      g.fillStyle = hexA(inp.cCall, 0.035); g.fillRect(0, d.top, d.plotW, Math.max(0, Math.min(d.top + d.height, y) - d.top));
      g.fillStyle = hexA(inp.cPut, 0.035); g.fillRect(0, Math.max(d.top, y), d.plotW, Math.max(0, d.top + d.height - Math.max(d.top, y)));
    }
    // storico a gradini dei livelli principali
    const hist = out.extra.hist as any[];
    if (inp.hist && hist.length > 1) {
      for (const [k, kind] of [['flip_x', 'flip'], ['call_wall_x', 'call'], ['put_wall_x', 'put']] as const) {
        if ((kind === 'flip' && !inp.flip) || (kind !== 'flip' && !inp.walls)) continue;
        g.strokeStyle = hexA(colr[kind], 0.5); g.lineWidth = 1.2; g.setLineDash(kind === 'flip' ? [6, 3] : []);
        g.beginPath(); let on = false, py = 0;
        for (const r of hist) {
          const v = r[k]; if (!v) { on = false; continue; }
          const x = c.xt(r.t), y = d.y(v); if (x > d.plotW) break;
          if (!on) { g.moveTo(x, y); on = true; } else { g.lineTo(x, py); g.lineTo(x, y); }
          py = y;
        }
        g.stroke(); g.setLineDash([]);
      }
    }
    const used: number[] = [], last = c.bars[c.bars.length - 1]?.c;
    for (const l of [...out.extra.lv].sort((a: any, b: any) => b.p - a.p)) {
      const y = Math.round(d.y(l.p)) + 0.5; if (y < d.top || y > d.top + d.height) continue;
      const cc = colr[l.kind];
      g.strokeStyle = hexA(cc, l.kind === 'pos' || l.kind === 'neg' ? 0.55 : 0.9); g.lineWidth = l.w;
      g.setLineDash(l.kind === 'pain' ? [2, 4] : l.kind === 'flip' ? [8, 4] : l.kind === 'pos' || l.kind === 'neg' ? [3, 3] : l.kind === 'hvl' ? [1, 3] : []);
      g.beginPath(); g.moveTo(0, y); g.lineTo(d.plotW, y); g.stroke(); g.setLineDash([]);
      if (inp.lab === 'Nessuna') continue;
      let ly = y; while (used.some(u => Math.abs(u - ly) < 17)) ly += 17; used.push(ly);
      const dist = last ? ` ${l.p >= last ? '+' : '−'}${num(Math.abs(l.p - last), 1)}` : '';
      pill(g, l.label + (inp.lab === 'Con distanza dal prezzo' ? dist : ''), d.plotW - 4, ly, hexA(cc, l.kind === 'pos' || l.kind === 'neg' ? 0.7 : 0.92), fgFor(cc));
    }
  },
  table: (out, _inp, chart) => {
    const o = out.extra.o; if (!o) { const raw = data.options(); return { title: 'Opzioni GLD', rows: [[{ t: raw && !raw.ok ? 'Opzioni non disponibili: collega Alpaca (▦ pannello)' : 'Scarico le opzioni…', dim: true }]] }; }
    const th = chart.theme, x = chart.bars[chart.bars.length - 1]?.c ?? o.xau, g = o.gex, e30 = nearestExp(o, 30);
    const rows: Cell[][] = (out.extra.lv as any[]).filter(l => l.kind !== 'pos' && l.kind !== 'neg').sort((a, b) => b.p - a.p).map(l => [l.label, num(l.p, 1), { t: (l.p >= x ? '+' : '−') + num(Math.abs(l.p - x), 1), c: sc(th, l.p - x) }, pct((100 * (l.p - x)) / x, 2, true)]);
    const regime = g.flip_x ? (x > g.flip_x ? { t: 'Gamma positivo: movimenti frenati', c: th.up } : { t: 'Gamma negativo: movimenti amplificati', c: th.down }) : { t: '—' };
    return { title: 'Livelli opzioni (XAU)', color: th.warn, head: ['Livello', 'Prezzo', 'Dist. $', 'Dist. %'], rows: [...rows, [{ ...regime, b: true } as Cell, '', '', '']],
      foot: `IV 30g ${pct((e30?.atm_iv ?? NaN) * 100, 1)}${o.source === 'occ' ? ' (GVZ)' : ''} · GEX ${bigS(g.total)} · ${String(o.source || '').toUpperCase()} ${new Date(o.t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })}` };
  },
};

const emDef: IndDef = {
  id: 'expmove', name: 'Movimento atteso dalle opzioni (bande 1σ e 2σ)', short: 'Exp. move', cat: 'Volatilità e opzioni', pane: 'main', panel: 'options', tableDefault: 'off',
  desc: 'Range che le opzioni prezzano per il giorno o la settimana, centrato sull\'apertura (22:00 UTC). Il prezzo resta dentro la banda 1σ circa due volte su tre. La tabella mostra quanta parte del movimento atteso è già stata usata.',
  inputs: [sel('period', 'Periodo', 'Giornaliero', ['Giornaliero', 'Settimanale', 'Entrambi'], 'Bande'), sel('src', 'Volatilità da', 'Opzioni GLD (IV ATM 30g)', ['Opzioni GLD (IV ATM 30g)', 'GVZ'], 'Bande'), bool('two', 'Mostra anche 2σ', true, 'Bande'),
    bool('half', 'Mostra anche 0,5σ', false, 'Bande'), bool('labels', 'Etichette a destra', true, 'Aspetto'), col('color', 'Colore giornaliero', '#3FA9F5'), col('colorW', 'Colore settimanale', '#B388FF')],
  compute: ({ bars, inp }) => {
    let iv: number | null = null;
    if (inp.src === 'GVZ') { const gv = data.ctxBars('ctx:GVZ', 86400, 30); if (gv?.length) iv = gv[gv.length - 1].c / 100; }
    else { const o = data.options(); if (o?.ok) iv = nearestExp(o, 30)?.atm_iv ?? null; }
    const n = bars.length, s: Record<string, any> = {}, plots: PlotSpec[] = [], fills: Out['fills'] = [], info: any[] = [];
    const per = inp.period === 'Entrambi' ? ['Giornaliero', 'Settimanale'] : [inp.period];
    if (iv) for (const p of per) {
      const week = p === 'Settimanale', yrs = week ? 5 / 252 : 1 / 252, pf = week ? 'w' : 'd', cc = week ? inp.colorW : inp.color;
      const arr = (k: number) => { const a = T.make(n); s[pf + k] = a; return a; };
      const u1 = arr(1), d1 = arr(-1), u2 = arr(2), d2 = arr(-2), uh = arr(0.5), dh = arr(-0.5);
      let key = -1, open = NaN, hi = -Infinity, lo = Infinity;
      for (let i = 0; i < n; i++) {
        const t = bars[i].t + 2 * H, k = week ? Math.floor((t / DAY + 3) / 7) : Math.floor(t / DAY);
        if (k !== key) { key = k; open = bars[i].o; hi = -Infinity; lo = Infinity; }
        hi = Math.max(hi, bars[i].h); lo = Math.min(lo, bars[i].l);
        const em = open * iv * Math.sqrt(yrs);
        u1[i] = open + em; d1[i] = open - em; u2[i] = open + 2 * em; d2[i] = open - 2 * em; uh[i] = open + em / 2; dh[i] = open - em / 2;
        if (i === n - 1) info.push({ p, open, em, hi, lo, c: bars[i].c, color: cc });
      }
      plots.push({ key: pf + '1', label: (week ? 'Sett. ' : '') + '+1σ', kind: 'step', color: cc, width: 1.2, scale: false }, { key: pf + '-1', label: (week ? 'Sett. ' : '') + '−1σ', kind: 'step', color: cc, width: 1.2, scale: false });
      if (inp.two) plots.push({ key: pf + '2', label: '+2σ', kind: 'step', color: cc, width: 1, dash: [4, 4], scale: false, legend: false }, { key: pf + '-2', label: '−2σ', kind: 'step', color: cc, width: 1, dash: [4, 4], scale: false, legend: false });
      if (inp.half) plots.push({ key: pf + '0.5', label: '+0,5σ', kind: 'step', color: cc, width: 0.8, dash: [1, 3], scale: false, legend: false }, { key: pf + '-0.5', label: '−0,5σ', kind: 'step', color: cc, width: 0.8, dash: [1, 3], scale: false, legend: false });
      fills.push({ a: pf + '1', b: pf + '-1', color: hexA(cc, 0.05) });
    }
    return { s, plots, fills, extra: { info, iv } };
  },
  draw: (d, out, inp) => {
    if (!inp.labels) return;
    const g = d.g, n = d.chart.bars.length - 1;
    for (const [k, s] of Object.entries(out.s)) {
      const v = (s as Float64Array)[n]; if (!isFinite(v) || !out.plots.some(p => p.key === k)) continue;
      const y = d.y(v); if (y < d.top || y > d.top + d.height) continue;
      const cc = k.startsWith('w') ? inp.colorW : inp.color, sig = k.slice(1);
      pill(g, `${k.startsWith('w') ? 'S ' : 'G '}${sig.startsWith('-') ? '−' + sig.slice(1) : '+' + sig}σ`, d.plotW - 4, y, hexA(cc, 0.85), fgFor(cc));
    }
  },
  table: (out, _inp, chart) => {
    const th = chart.theme, info = out.extra.info as any[]; if (!info.length) return null;
    return { title: `Movimento atteso · IV ${pct(out.extra.iv * 100, 1)}`, color: info[0].color, head: ['Periodo', 'Apertura', '±1σ', 'Range fatto', '% usato', 'Dal centro'], rows: info.map(x => {
      const used = (100 * (x.hi - x.lo)) / (2 * x.em), z = (x.c - x.open) / x.em;
      return [{ t: x.p, c: x.color, b: true }, num(x.open, 1), '±' + num(x.em, 1), num(x.hi - x.lo, 1), { t: num(used, 0) + '%', c: used > 100 ? th.warn : th.text, bar: Math.min(1, used / 100), barColor: 'rgba(63,169,245,.25)' }, { t: (z >= 0 ? '+' : '') + num(z, 2) + 'σ', c: sc(th, z) }];
    }) };
  },
};

const ivrDef: IndDef = {
  id: 'ivrank', name: 'Volatilità implicita dell\'oro (GVZ), IV rank e percentile', short: 'GVZ', cat: 'Volatilità e opzioni', pane: 'sub', panel: 'options', tableDefault: 'tr',
  desc: 'GVZ = volatilità a 30 giorni che le opzioni prezzano sull\'oro. IV rank = posizione tra minimo e massimo dell\'ultimo anno; IV percentile = quota di giorni dell\'anno con volatilità più bassa.',
  inputs: [sel('show', 'Mostra', 'GVZ', ['GVZ', 'IV rank 1 anno', 'IV percentile 1 anno'], 'Dati'), nm('ma', 'Media del GVZ (giorni, 0 = no)', 20, 0, 200, 1, 'int', 'Dati'),
    bool('ivatm', 'Aggiungi IV ATM 30g dalle opzioni (storico locale)', false, 'Dati'), col('color', 'Colore', '#B388FF')],
  compute: ({ bars, inp, theme }): Out => {
    const gv = data.ctxBars('ctx:GVZ', 86400, 800) || [];
    const show = ['GVZ', 'IV rank 1 anno', 'IV percentile 1 anno'].includes(inp.show) ? inp.show : 'GVZ';
    if (show === 'GVZ') {
      const s: Record<string, any> = { v: data.alignStep(bars, gv.map(b => [b.t, b.c]) as any) };
      const plots: PlotSpec[] = [{ key: 'v', label: 'GVZ', kind: 'step', color: inp.color, width: 1.6 }];
      if (inp.ma > 0) { const m = gv.map((b, i) => [b.t, gv.slice(Math.max(0, i - inp.ma + 1), i + 1).reduce((a, x) => a + x.c, 0) / Math.min(inp.ma, i + 1)]); s.m = data.alignStep(bars, m as any); plots.push({ key: 'm', label: `Media ${inp.ma}g`, kind: 'step', color: theme.text2, width: 1.1, dash: [4, 3] }); }
      if (inp.ivatm) { const h = data.optHistory(60) || []; s.a = data.alignStep(bars, h.filter(r => r.atm30).map(r => [r.t, r.atm30 * 100]) as any); plots.push({ key: 'a', label: 'IV ATM 30g', kind: 'step', color: theme.palette[0], width: 1.3 }); }
      return { s, plots, extra: gv };
    }
    const rk = gv.map((b, i) => { const w = gv.slice(Math.max(0, i - 251), i + 1).map(x => x.c), lo = Math.min(...w), hi = Math.max(...w); return [b.t, show === 'IV rank 1 anno' ? (hi > lo ? (100 * (b.c - lo)) / (hi - lo) : 50) : (100 * w.filter(x => x <= b.c).length) / w.length]; });
    return { s: { r: data.alignStep(bars, rk as any) }, plots: [{ key: 'r', label: show.split(' ')[0] + ' ' + show.split(' ')[1], kind: 'step', color: inp.color, width: 1.6 }], levels: [{ v: 80 }, { v: 50, dash: [2, 4] }, { v: 20 }], range: [0, 100] as [number, number], extra: gv };
  },
  table: (out, inp, chart) => {
    const gv = out.extra as Bar[]; if (gv.length < 20) return null;
    const th = chart.theme, xs = gv.slice(-252).map(b => b.c), last = xs[xs.length - 1], lo = Math.min(...xs), hi = Math.max(...xs), d5 = gv[gv.length - 6]?.c;
    const rank = hi > lo ? (100 * (last - lo)) / (hi - lo) : 50, pc = (100 * xs.filter(x => x <= last).length) / xs.length;
    return { title: 'Volatilità implicita oro', color: inp.color, rows: [['GVZ', { t: num(last, 2), b: true }], ['Δ 5 giorni', { t: bigS(last - d5), c: sc(th, last - d5) }], ['IV rank 1a', { t: num(rank, 0), bar: rank / 100, barColor: 'rgba(179,136,255,.3)' }], ['IV percentile 1a', { t: num(pc, 0), bar: pc / 100, barColor: 'rgba(179,136,255,.3)' }], ['Min / max 1a', `${num(lo, 1)} / ${num(hi, 1)}`]] };
  },
};

const vrpDef: IndDef = {
  id: 'vrp', name: 'Premio di volatilità: implicita (GVZ) contro realizzata', short: 'Vol. premium', cat: 'Volatilità e opzioni', pane: 'sub', panel: 'options', tableDefault: 'tr',
  desc: 'Volatilità realizzata dell\'oro (annualizzata dalle barre del grafico) contro quella implicita del GVZ. Implicita molto sopra la realizzata = opzioni care; sotto = il mercato si muove più di quanto le opzioni prezzano.',
  inputs: [nm('len', 'Barre per la realizzata', 40, 10, 500, 1, 'int', 'Calcolo'), sel('method', 'Stimatore della realizzata', 'Chiusura su chiusura', ['Chiusura su chiusura', 'Parkinson (massimo-minimo)'], 'Calcolo', 'Parkinson usa massimo e minimo della barra: più preciso con poche barre'),
    bool('diff', 'Mostra la differenza (premio)', true, 'Aspetto'), bool('z', 'Premio come z-score', false, 'Aspetto')],
  compute: ({ bars, inp, tfMs, theme }): Out => {
    const n = bars.length, rv = T.make(n), perYear = (252 * 23 * 3600_000) / Math.min(tfMs, DAY);
    if (inp.method.startsWith('Parkinson')) {
      const hl = T.make(n); for (let i = 0; i < n; i++) hl[i] = Math.log(bars[i].h / bars[i].l) ** 2;
      const m = T.sma(hl, inp.len); for (let i = 0; i < n; i++) rv[i] = Math.sqrt(m[i] / (4 * Math.LN2)) * Math.sqrt(perYear) * 100;
    } else {
      const r = T.make(n); for (let i = 1; i < n; i++) r[i] = Math.log(bars[i].c / bars[i - 1].c);
      const sd = T.stdev(r, inp.len); for (let i = 0; i < n; i++) rv[i] = sd[i] * Math.sqrt(perYear) * 100;
    }
    const gv = data.ctxBars('ctx:GVZ', 86400, 800) || [], iv = data.alignStep(bars, gv.map(b => [b.t, b.c]) as any);
    let diff = T.make(n); for (let i = 0; i < n; i++) diff[i] = iv[i] - rv[i];
    if (inp.z) { const m = T.sma(diff, 200), sd = T.stdev(diff, 200); diff = Float64Array.from(diff, (v, i) => (sd[i] > 0 ? (v - m[i]) / sd[i] : NaN)); }
    const plots: PlotSpec[] = inp.z ? [] : [{ key: 'iv', label: 'Implicita', kind: 'step', color: theme.palette[2], width: 1.5 }, { key: 'rv', label: 'Realizzata', kind: 'line', color: theme.palette[0], width: 1.5 }];
    if (inp.diff || inp.z) plots.push({ key: 'd', label: inp.z ? 'Premio (z)' : 'Premio', kind: 'hist', color: hexA(theme.text2, 0.35), colors: Array.from(diff, v => (v >= 0 ? hexA(theme.up, inp.z ? 0.7 : 0.3) : hexA(theme.down, inp.z ? 0.7 : 0.3))) });
    return { s: { iv, rv, d: diff }, plots, levels: inp.z ? [{ v: 2 }, { v: 0, dash: [2, 4] }, { v: -2 }] : [{ v: 0, dash: [2, 4] }], extra: { r: rv, iv } };
  },
  table: (out, _inp, chart) => {
    const th = chart.theme, i = lastFinite(out.s.rv); if (i < 0) return null;
    const iv = out.s.iv[i], rv = out.s.rv[i], d = iv - rv, hist = Array.from(out.s.iv as Float64Array).map((v, k) => v - (out.s.rv as Float64Array)[k]).filter(isFinite);
    return { title: 'Premio di volatilità', color: th.palette[2], rows: [['Implicita (GVZ)', { t: num(iv, 1) + '%', b: true }], ['Realizzata', num(rv, 1) + '%'], ['Premio', { t: (d >= 0 ? '+' : '') + num(d, 1), c: sc(th, d), b: true }],
      ['Percentile premio', num(pctl(hist, d), 0)], ['Lettura', { t: d > 3 ? 'opzioni care' : d < -1 ? 'opzioni economiche' : 'in linea', c: d > 3 ? th.warn : d < -1 ? th.palette[0] : th.text2 }]] };
  },
};

const optHistDef: IndDef = {
  id: 'opthist', name: 'Storico delle opzioni: IV ATM, skew, GEX, put/call', short: 'Opz. storico', cat: 'Volatilità e opzioni', pane: 'sub', panel: 'options', tableDefault: 'tr',
  desc: 'Serie nel tempo delle metriche delle opzioni GLD salvate da Kairos (un punto ogni ~10 minuti mentre è acceso): volatilità implicita ATM a 30 giorni, risk reversal 25Δ, gamma exposure totale, rapporto put/call.',
  inputs: [sel('show', 'Mostra', 'IV ATM 30g', ['IV ATM 30g', 'Risk reversal 25Δ', 'Gamma exposure totale', 'Put/call open interest'], 'Dati'), col('color', 'Colore', '#3FA9F5')],
  compute: ({ bars, inp, theme }): Out => {
    const h = data.optHistory(60) || [];
    const key = { 'IV ATM 30g': 'atm30', 'Risk reversal 25Δ': 'rr25', 'Gamma exposure totale': 'gex', 'Put/call open interest': 'pc_oi' }[inp.show as string] || 'atm30';
    const k = key === 'atm30' || key === 'rr25' ? 100 : 1;
    const v = data.alignStep(bars, h.filter(r => r[key] !== null && r[key] !== undefined).map(r => [r.t, r[key] * k]) as any);
    const gexK = key === 'gex';
    return { s: { v }, plots: [{ key: 'v', label: inp.show, kind: gexK ? 'hist' : 'step', color: inp.color, width: 1.6, colors: gexK ? Array.from(v, x => (x >= 0 ? theme.up : theme.down)) : undefined }], levels: key === 'rr25' || gexK ? [{ v: 0, dash: [2, 4] }] : key === 'pc_oi' ? [{ v: 1, dash: [2, 4] }] : [], extra: h };
  },
  table: (out, inp, chart) => {
    const h = out.extra as any[];
    if (h.length < 2) return { title: 'Storico opzioni', color: inp.color, rows: [[{ t: `Punti salvati: ${h.length}. Lo storico cresce mentre Kairos è acceso.`, dim: true }]] };
    const L = h[h.length - 1], th = chart.theme;
    return { title: 'Opzioni · ultimo punto', color: inp.color, rows: [['IV ATM 30g', pct(L.atm30 * 100, 1)], ['RR 25Δ', { t: num(L.rr25 * 100, 2), c: sc(th, L.rr25) }], ['GEX', { t: bigS(L.gex), c: sc(th, L.gex) }], ['Put/call OI', num(L.pc_oi, 2)], ['Punti salvati', String(h.length)]] };
  },
};

export const CTX_INDICATORS: IndDef[] = [calDef, oiDef, fundingDef, lsDef, takerDef, cotDef, corrDef, ctxLineDef, gexDef, emDef, ivrDef, vrpDef, optHistDef];
export type { TableSpec };
