/* Editor di script: indicatori personalizzati in JavaScript e strategie con backtest rapido. */
import { api } from '../api';
import { INDICATORS } from '../chart/indicators';
import type { IndDef, Input, Out, PlotSpec } from '../chart/plugin';
import * as T from '../chart/ta';
import type { Bar, BtTrade } from '../types';
import { el, fmtNum, uid } from '../util';
import { modal, toast } from './overlays';
import { LOCALE } from '../i18n';

export interface Script { id: string; name: string; kind: 'indicator' | 'strategy'; pane: 'main' | 'sub'; code: string; updated?: number; }

const PARAMS = ['bars', 'ta', 'input', 'plot', 'hline', 'fill', 'open', 'high', 'low', 'close', 'volume', 'delta', 'time', 'n', 'na', 'cross', 'buy', 'sell', 'exit', 'tf'];

export const TEMPLATE_IND = `// Indicatore personalizzato: viene ricalcolato a ogni aggiornamento.
// Serie disponibili: open, high, low, close, volume, delta (acquisti - vendite aggressive), time, n (numero di barre)
// Funzioni: ta.ema/sma/rma/wma/hma/rsi/atr/stdev/highest/lowest/macd/vwapSession/cvd…, input(nome, default), plot(serie, opzioni), hline(valore)

const veloce = input('Media veloce', 9);
const lenta = input('Media lenta', 21);

const a = ta.ema(close, veloce);
const b = ta.ema(close, lenta);

plot(a, { label: 'Veloce', color: '#FF9F1C' });
plot(b, { label: 'Lenta', color: '#3FA9F5', width: 2 });
`;

export const TEMPLATE_STRAT = `// Strategia: onBar(i) viene chiamata a ogni barra chiusa. Gli ordini partono all'apertura della barra dopo.
// buy({ sl, tp }) apre long, sell({ sl, tp }) apre short, exit() chiude. sl/tp sono prezzi.
// cross(a, b, i) = la serie a incrocia sopra b alla barra i.

const veloce = ta.ema(close, input('Media veloce', 9));
const lenta = ta.ema(close, input('Media lenta', 21));
const atr = ta.atr(bars, 14);
const k = input('Stop in ATR', 1.5);

function onBar(i) {
  if (cross(veloce, lenta, i)) buy({ sl: close[i] - k * atr[i], tp: close[i] + 2 * k * atr[i] });
  if (cross(lenta, veloce, i)) sell({ sl: close[i] + k * atr[i], tp: close[i] - 2 * k * atr[i] });
}
`;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'x';
const toS = (v: any, n: number): T.S => (v instanceof Float64Array ? v : Float64Array.from({ length: n }, (_, i) => { const x = Array.isArray(v) ? v[i] : v; return typeof x === 'number' ? x : NaN; }));

interface RunEnv { inputs: Input[]; plots: PlotSpec[]; series: Record<string, T.S>; levels: { v: number; color?: string }[]; fills: { a: string; b: string; color: string }[]; orders: any[]; onBar?: (i: number) => void; }

/** Esegue lo script sui dati: raccoglie input, serie e (per le strategie) la funzione onBar. */
function execute(code: string, bars: Bar[], inp: Record<string, any>, tfMs: number, palette: string[]): RunEnv {
  const n = bars.length;
  const env: RunEnv = { inputs: [], plots: [], series: {}, levels: [], fills: [], orders: [] };
  const col = (k: string) => Float64Array.from(bars, (b: any) => b[k]);
  const close = col('c'), open = col('o'), high = col('h'), low = col('l'), volume = Float64Array.from(bars, T.vol), delta = Float64Array.from(bars, T.delta), time = col('t');
  const input = (label: string, def: any, opts: any = {}) => {
    const key = slug(label);
    if (!env.inputs.find(i => i.key === key)) {
      const type = typeof def === 'boolean' ? 'bool' : typeof def === 'string' ? (opts.options ? 'select' : 'color') : Number.isInteger(def) && !opts.float ? 'int' : 'float';
      env.inputs.push({ key, label, type, def, min: opts.min, max: opts.max, step: opts.step, options: opts.options } as Input);
    }
    return inp[key] ?? def;
  };
  const plot = (values: any, o: any = {}) => {
    const k = 'p' + env.plots.length;
    env.series[k] = toS(values, n);
    env.plots.push({ key: k, label: o.label || `Serie ${env.plots.length + 1}`, kind: o.kind || 'line', color: o.color || palette[env.plots.length % palette.length], width: o.width ?? 1.5, dash: o.dash });
    return k;
  };
  const hline = (v: number, color?: string) => { env.levels.push({ v, color }); };
  const fill = (a: string, b: string, color = 'rgba(255,159,28,.12)') => { env.fills.push({ a, b, color }); };
  const cross = (a: any, b: any, i: number) => { const A = (k: number) => (typeof a === 'number' ? a : a[k]), B = (k: number) => (typeof b === 'number' ? b : b[k]); return i > 0 && A(i - 1) <= B(i - 1) && A(i) > B(i); };
  const order = (kind: string) => (o: any = {}) => { env.orders.push({ kind, ...o }); };
  const fn = new Function(...PARAMS, `"use strict";\n${code}\n;return typeof onBar === 'function' ? onBar : undefined;`);
  env.onBar = fn(bars, T, input, plot, hline, fill, open, high, low, close, volume, delta, time, n, NaN, cross, order('buy'), order('sell'), order('exit'), tfMs / 1000);
  return env;
}

export function scriptDef(s: Script, palette: string[]): IndDef {
  let inputs: Input[] = [];
  try { inputs = execute(s.code, [], {}, 60_000, palette).inputs; } catch { inputs = []; }
  return {
    id: 'u_' + s.id, name: s.name, short: s.name, cat: 'I miei indicatori', pane: s.pane, inputs,
    desc: 'Indicatore scritto da te nell\'editor di script (Ctrl+K → Editor di script).',
    compute: ({ bars, inp, tfMs, theme }): Out => {
      const env = execute(s.code, bars, inp, tfMs, theme.palette);
      return { s: env.series, plots: env.plots, levels: env.levels, fills: env.fills };
    },
  };
}

/** Registra (o aggiorna) gli indicatori dell'utente nella libreria. */
export function registerScripts(list: Script[], palette: string[]) {
  for (const s of list) {
    if (s.kind !== 'indicator') continue;
    const def = scriptDef(s, palette), k = INDICATORS.findIndex(d => d.id === def.id);
    if (k >= 0) INDICATORS[k] = def; else INDICATORS.push(def);
  }
}

// ------------------------------------------------------------------ backtest
export interface BtResult { trades: BtTrade[]; equity: number[]; stats: Record<string, number>; }

export function backtest(code: string, bars: Bar[], inp: Record<string, any>, tfMs: number, cfg: { units: number; spread: number; commission: number }): BtResult {
  const env = execute(code, bars, inp, tfMs, ['#888']);
  if (!env.onBar) throw new Error('La strategia deve definire una funzione onBar(i).');
  const trades: BtTrade[] = [], equity: number[] = [];
  let pos: { side: 1 | -1; t: number; p: number; sl?: number; tp?: number } | null = null, eq = 0, pending: any = null;
  const closeAt = (t: number, p: number, reason: string) => {
    if (!pos) return;
    const exitP = p - (pos.side > 0 ? cfg.spread / 2 : -cfg.spread / 2);
    const pl = (exitP - pos.p) * pos.side * cfg.units - cfg.commission * cfg.units;
    trades.push({ t0: pos.t, p0: pos.p, t1: t, p1: exitP, side: pos.side, pl, reason }); eq += pl; pos = null;
  };
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    // 1) esecuzione degli ordini decisi sulla barra prima, all'apertura di questa
    if (pending) {
      if (pending.kind === 'exit') closeAt(b.t, b.o, 'uscita');
      else {
        const side: 1 | -1 = pending.kind === 'buy' ? 1 : -1;
        if (pos && pos.side !== side) closeAt(b.t, b.o, 'inversione');
        if (!pos) pos = { side, t: b.t, p: b.o + side * cfg.spread / 2, sl: pending.sl, tp: pending.tp };
      }
      pending = null;
    }
    // 2) stop e target dentro la barra (se li tocca entrambi conta lo stop: stima prudente)
    if (pos) {
      const hitSl = pos.sl !== undefined && (pos.side > 0 ? b.l <= pos.sl : b.h >= pos.sl);
      const hitTp = pos.tp !== undefined && (pos.side > 0 ? b.h >= pos.tp : b.l <= pos.tp);
      if (hitSl) closeAt(b.t, pos.side > 0 ? Math.min(b.o, pos.sl!) : Math.max(b.o, pos.sl!), 'stop');
      else if (hitTp) closeAt(b.t, pos.side > 0 ? Math.max(b.o, pos.tp!) : Math.min(b.o, pos.tp!), 'target');
    }
    // 3) decisione della strategia a barra chiusa
    env.orders = [];
    env.onBar(i);
    if (env.orders.length) pending = env.orders[env.orders.length - 1];
    equity.push(eq + (pos ? (b.c - pos.p) * pos.side * cfg.units : 0));
  }
  if (pos && bars.length) closeAt(bars[bars.length - 1].t, bars[bars.length - 1].c, 'fine dati');
  const wins = trades.filter(t => t.pl > 0), gw = wins.reduce((s, t) => s + t.pl, 0), gl = -trades.filter(t => t.pl < 0).reduce((s, t) => s + t.pl, 0);
  let peak = -Infinity, dd = 0; for (const e of equity) { peak = Math.max(peak, e); dd = Math.max(dd, peak - e); }
  return { trades, equity, stats: { n: trades.length, win: trades.length ? wins.length / trades.length : 0, pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : 0, net: gw - gl, dd, avg: trades.length ? (gw - gl) / trades.length : 0 } };
}

function eqCanvas(eq: number[]): HTMLCanvasElement {
  const c = el('canvas', { class: 'eq-canvas' }) as HTMLCanvasElement;
  requestAnimationFrame(() => {
    const r = c.getBoundingClientRect(), dpr = devicePixelRatio || 1; c.width = r.width * dpr; c.height = r.height * dpr;
    const g = c.getContext('2d')!; g.scale(dpr, dpr); if (eq.length < 2) return;
    const lo = Math.min(0, ...eq), hi = Math.max(0, ...eq), y = (v: number) => r.height - 6 - ((v - lo) / (hi - lo || 1)) * (r.height - 12), x = (i: number) => (i / (eq.length - 1)) * r.width;
    g.strokeStyle = '#1A1F27'; g.beginPath(); g.moveTo(0, y(0)); g.lineTo(r.width, y(0)); g.stroke();
    g.beginPath(); eq.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)))); g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue(eq[eq.length - 1] >= 0 ? '--up' : '--down').trim() || '#ccc'; g.lineWidth = 1.5; g.stroke();
  });
  return c;
}

// ------------------------------------------------------------------ editor
export interface EditorCtx {
  chart: () => any;
  addIndicator: (id: string) => void;
  palette: () => string[];
  loadBars: (n: number) => Promise<Bar[]>;
}

export async function scriptEditor(ctx: EditorCtx, openId?: string) {
  let list: Script[] = await api.scripts().catch(() => []);
  let cur: Script = list.find(s => s.id === openId) || list[0] || { id: uid(), name: 'Il mio indicatore', kind: 'indicator', pane: 'main', code: TEMPLATE_IND };
  const box = el('div', { class: 'editor' });
  const bg = modal('Editor di script', box, undefined, 1200);
  bg.querySelector('.modal')!.classList.add('xl');
  const name = el('input', { class: 'inp' }) as HTMLInputElement;
  const kind = el('select', { class: 'inp' }, el('option', { value: 'indicator:main' }, 'Indicatore sul grafico'), el('option', { value: 'indicator:sub' }, 'Indicatore in un riquadro sotto'), el('option', { value: 'strategy:main' }, 'Strategia (backtest)')) as HTMLSelectElement;
  const code = el('textarea', { class: 'code', spellcheck: 'false' }) as HTMLTextAreaElement;
  const msg = el('div', { class: 'ed-msg' });
  const result = el('div', { class: 'ed-result' });
  const btUnits = el('input', { class: 'inp num', type: 'number', value: '1', min: '0.01', step: 'any', title: 'Quantità (once per l\'oro)' }) as HTMLInputElement;
  const btSpread = el('input', { class: 'inp num', type: 'number', value: '0.30', step: 'any', title: 'Spread in punti di prezzo' }) as HTMLInputElement;
  const btComm = el('input', { class: 'inp num', type: 'number', value: '0', step: 'any', title: 'Commissione per unità' }) as HTMLInputElement;
  const btBars = el('select', { class: 'inp' }, ...[['0', 'Barre del grafico'], ['5000', '5.000 barre'], ['10000', '10.000 barre'], ['20000', '20.000 barre']].map(([v, l]) => el('option', { value: v }, l))) as HTMLSelectElement;
  code.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = code.selectionStart, t = code.selectionEnd; code.setRangeText('  ', s, t, 'end'); }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(true); }
    e.stopPropagation();
  });
  const fill = () => { name.value = cur.name; kind.value = `${cur.kind}:${cur.kind === 'strategy' ? 'main' : cur.pane}`; code.value = cur.code; msg.textContent = ''; result.replaceChildren(); draw(); };
  const read = (): Script => { const [k, p] = kind.value.split(':'); return { ...cur, name: name.value.trim() || 'Senza nome', kind: k as any, pane: p as any, code: code.value, updated: Date.now() }; };
  const check = (s: Script): boolean => {
    try {
      const c = ctx.chart(), bars = (c?.bars || []).slice(-500);
      execute(s.code, bars, {}, (c?.tfMs) || 300_000, ctx.palette());
      msg.className = 'ed-msg ok'; msg.textContent = `Nessun errore · provato su ${bars.length} barre`; return true;
    } catch (e: any) { msg.className = 'ed-msg err'; msg.textContent = 'Errore: ' + (e?.message || e); return false; }
  };
  const save = async (andAdd: boolean) => {
    const s = read(); if (!check(s)) return;
    await api.saveScript(s); cur = s;
    list = [...list.filter(x => x.id !== s.id), s];
    if (s.kind === 'indicator') {
      registerScripts([s], ctx.palette());
      const c = ctx.chart();
      const existing = c?.inds.find((i: any) => i.def.id === 'u_' + s.id);
      if (existing) { existing.def = INDICATORS.find(d => d.id === 'u_' + s.id); c.needCalc = true; c.invalidate(true); }
      else if (andAdd) ctx.addIndicator('u_' + s.id);
      toast('Indicatore salvato', andAdd ? 'Aggiunto al grafico attivo.' : '', 'ok', 2000);
    } else toast('Strategia salvata', '', 'ok', 1500);
    draw();
  };
  const runBt = async () => {
    const s = read(); if (!check(s)) return;
    const c = ctx.chart(); if (!c) return;
    msg.className = 'ed-msg'; msg.textContent = 'Backtest in corso…';
    try {
      const nb = Number(btBars.value), bars: Bar[] = nb ? await ctx.loadBars(nb) : c.bars;
      const t0 = performance.now();
      const r = backtest(s.code, bars, {}, c.tfMs, { units: Number(btUnits.value) || 1, spread: Number(btSpread.value) || 0, commission: Number(btComm.value) || 0 });
      c.bt = { trades: r.trades, name: s.name }; c.invalidate();
      msg.className = 'ed-msg ok'; msg.textContent = `Backtest su ${bars.length} barre in ${Math.round(performance.now() - t0)} ms. Le operazioni sono disegnate sul grafico.`;
      const st = r.stats, card = (k: string, v: string, cls = '') => el('div', { class: 'stat-card' }, el('div', { class: 'k' }, k), el('div', { class: 'v num ' + cls }, v));
      result.replaceChildren(
        el('div', { class: 'stat-cards' }, card('Operazioni', String(st.n)), card('Vincenti', fmtNum(st.win * 100, 0) + '%'), card('Profit factor', isFinite(st.pf) ? fmtNum(st.pf, 2) : '∞'),
          card('Risultato netto', `${st.net >= 0 ? '+' : ''}${fmtNum(st.net, 2)}`, st.net >= 0 ? 'up' : 'down'), card('Media per trade', fmtNum(st.avg, 2)), card('Max drawdown', fmtNum(st.dd, 2), 'down')),
        eqCanvas(r.equity),
        el('div', { class: 'muted', style: 'font-size:10.5px' }, 'Ordini eseguiti all\'apertura della barra successiva al segnale; se una barra tocca stop e target insieme conta lo stop. Spread e commissioni inclusi. Risultati passati non garantiscono quelli futuri.'),
        el('table', { class: 'j-table small' }, el('tr', {}, ...['Entrata', 'Dir.', 'Prezzo', 'Uscita', 'Prezzo', 'Motivo', 'P/L'].map(h => el('th', {}, h))),
          ...r.trades.slice(-300).reverse().map(t => el('tr', {}, el('td', {}, new Date(t.t0).toLocaleString(LOCALE)), el('td', { class: t.side > 0 ? 'up' : 'down' }, t.side > 0 ? 'L' : 'S'), el('td', { class: 'num' }, fmtNum(t.p0, 2)),
            el('td', {}, new Date(t.t1).toLocaleString(LOCALE)), el('td', { class: 'num' }, fmtNum(t.p1, 2)), el('td', {}, t.reason || ''), el('td', { class: 'num ' + (t.pl >= 0 ? 'up' : 'down') }, fmtNum(t.pl, 2))))));
    } catch (e: any) { msg.className = 'ed-msg err'; msg.textContent = 'Errore: ' + (e?.message || e); }
  };
  const draw = () => {
    const isStrat = kind.value.startsWith('strategy');
    box.replaceChildren(
      el('div', { class: 'ed-list' },
        el('div', { style: 'display:flex;gap:6px' },
          el('button', { class: 'btn sm', onclick: () => { cur = { id: uid(), name: 'Nuovo indicatore', kind: 'indicator', pane: 'main', code: TEMPLATE_IND }; fill(); } }, '+ Indicatore'),
          el('button', { class: 'btn sm', onclick: () => { cur = { id: uid(), name: 'Nuova strategia', kind: 'strategy', pane: 'main', code: TEMPLATE_STRAT }; fill(); } }, '+ Strategia')),
        ...list.sort((a, b) => a.name.localeCompare(b.name)).map(s => el('div', { class: 'ed-item' + (s.id === cur.id ? ' sel' : ''), onclick: () => { cur = s; fill(); } },
          el('span', {}, s.name), el('span', { class: 'muted' }, s.kind === 'strategy' ? 'strategia' : s.pane === 'sub' ? 'riquadro' : 'grafico'))),
        list.length ? null : el('div', { class: 'muted', style: 'font-size:11px' }, 'Nessuno script salvato.')),
      el('div', { class: 'ed-main' },
        el('div', { class: 'row2' }, name, kind),
        code, msg,
        el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
          isStrat ? el('span', { style: 'display:flex;gap:6px;align-items:center' }, 'Q.tà', btUnits, 'Spread', btSpread, 'Comm.', btComm, btBars) : null,
          el('span', { class: 'flex1' }),
          list.some(x => x.id === cur.id) ? el('button', { class: 'btn', onclick: async () => { if (!confirm(`Eliminare "${cur.name}"?`)) return; await api.delScript(cur.id); list = list.filter(x => x.id !== cur.id); const k = INDICATORS.findIndex(d => d.id === 'u_' + cur.id); if (k >= 0) INDICATORS.splice(k, 1); cur = list[0] || { id: uid(), name: 'Il mio indicatore', kind: 'indicator', pane: 'main', code: TEMPLATE_IND }; fill(); } }, 'Elimina') : null,
          el('button', { class: 'btn', onclick: () => check(read()) }, 'Verifica'),
          isStrat ? el('button', { class: 'btn', onclick: () => save(false) }, 'Salva') : null,
          isStrat ? el('button', { class: 'btn primary', onclick: runBt }, 'Esegui backtest') : el('button', { class: 'btn primary', onclick: () => save(true) }, 'Salva e aggiungi (Ctrl+S)')),
        result));
  };
  kind.onchange = draw;
  fill();
}
