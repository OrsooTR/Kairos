/* Cache dei dati di contesto (calendario, COT, derivati, liquidazioni, barre 1m...).
   Gli indicatori chiedono un dato con get(): se non c'e' ancora parte il download e,
   appena arriva, tutti i grafici ricalcolano. */
import { getJSON } from './api';
import type { Bar } from './types';

type Entry = { t: number; v: any; loading: boolean; err?: string };
const store = new Map<string, Entry>();
const listeners = new Set<() => void>();

export function onData(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); }
function notify() { listeners.forEach(f => { try { f(); } catch { /* */ } }); }

/** Valore in cache (anche scaduto) e, se serve, ricarica in background. */
export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): T | undefined {
  let e = store.get(key);
  const now = Date.now();
  if (!e || (!e.loading && now - e.t > ttlMs)) {
    if (!e) { e = { t: 0, v: undefined, loading: false }; store.set(key, e); }
    const ent = e;
    ent.loading = true;
    load().then(v => { ent.v = v; ent.t = Date.now(); ent.err = undefined; })
      .catch(err => { ent.err = String(err?.message || err); ent.t = Date.now(); })
      .finally(() => { ent.loading = false; notify(); });
  }
  return e.v as T | undefined;
}
export function dataError(key: string) { return store.get(key)?.err; }
export function invalidateData(prefix: string) { for (const [k, e] of store) if (k.startsWith(prefix)) e.t = 0; }

export interface CalEvent { t: number; title: string; country: string; impact: string; forecast: string; previous: string; actual?: string; actual_src?: string; }
export interface CotRow {
  t: number; oi: number; prod_long: number; prod_short: number; swap_long: number; swap_short: number; swap_spread?: number;
  mm_long: number; mm_short: number; mm_spread?: number; other_long?: number; other_short?: number; other_spread?: number; nr_long?: number; nr_short?: number;
  traders?: number; tr_prod_long?: number; tr_prod_short?: number; tr_swap_long?: number; tr_swap_short?: number; tr_mm_long?: number; tr_mm_short?: number;
  tr_other_long?: number; tr_other_short?: number; conc4_long?: number; conc4_short?: number; conc8_long?: number; conc8_short?: number;
}
export interface DerivTicker { venue: string; sym: string; last: number | null; mark: number | null; index: number | null; funding: number | null; next_funding: number | null; oi: number | null; oi_value: number | null; vol24: number | null; turnover24: number | null; chg24: number | null; high24: number | null; low24: number | null; }
export interface Derivs { oi: [number, number][]; funding: [number, number][]; ls: [number, number][]; taker: [number, number, number][]; }

export const calendar = () => {
  // vicino alle uscite importanti si ricarica ogni 30 secondi, per avere subito il dato effettivo
  const cur = (store.get('cal')?.v as { events: CalEvent[] } | undefined)?.events, now = Date.now();
  const hot = !!cur?.some(e => (e.impact === 'High' || e.impact === 'Medium') && !e.actual && now - e.t > -5 * 60_000 && now - e.t < 3 * 3600_000);
  return cached<{ events: CalEvent[] }>('cal', hot ? 30_000 : 10 * 60_000, () => getJSON('/api/calendar'))?.events;
};
export const cot = () => cached<{ rows: CotRow[] }>('cot', 3600_000, () => getJSON('/api/cot'))?.rows;
export const derivs = (venue: string, sym: string, period: string) =>
  cached<Derivs>(`der:${venue}:${sym}:${period}`, 60_000, () => getJSON(`/api/derivs?venue=${venue}&sym=${sym}&period=${period}`));
export const ctxBars = (key: string, tf: number, limit = 1500) =>
  cached<Bar[]>(`bars:${key}:${tf}`, 30_000, () => getJSON<{ bars: Bar[] }>(`/api/bars?s=${encodeURIComponent(key)}&tf=${tf}&limit=${limit}`).then(r => r.bars));

/** Liquidazioni salvate (con quelle live che arrivano dal flusso) per un simbolo. */
export const liqHistory = (key: string, hours = 48) =>
  cached<[number, number, number, number][]>(`liq:${key}:${hours}`, 120_000, () => {
    const end = Date.now();
    return getJSON<{ liq: [number, number, number, number][] }>(`/api/liquidations?s=${encodeURIComponent(key)}&start=${end - hours * 3600_000}&end=${end}`).then(r => r.liq);
  });

/** Valore della serie a passo (es. OI ogni 5 minuti) allineato alle barre del grafico. */
export function alignStep(bars: Bar[], series: [number, ...number[]][], col = 1, maxGapMs = Infinity): Float64Array {
  const out = new Float64Array(bars.length).fill(NaN);
  if (!series?.length) return out;
  let k = 0;
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].t;
    while (k + 1 < series.length && series[k + 1][0] <= t) k++;
    if (series[k][0] <= t && t - series[k][0] <= maxGapMs) out[i] = series[k][col] as number;
  }
  return out;
}

/** Valore della serie piu' vicino alla fine di ogni barra (per serie piu' fitte delle barre). */
export function alignLast(bars: Bar[], series: [number, ...number[]][], tfMs: number, col = 1): Float64Array {
  const out = new Float64Array(bars.length).fill(NaN);
  if (!series?.length) return out;
  let k = 0;
  for (let i = 0; i < bars.length; i++) {
    const end = bars[i].t + tfMs;
    while (k < series.length && series[k][0] < end) k++;
    if (k > 0 && series[k - 1][0] >= bars[i].t - tfMs * 3) out[i] = series[k - 1][col] as number;
  }
  return out;
}

/** Opzioni GLD analizzate dal server (superficie IV, GEX, livelli). */
export const options = () => cached<any>('opt', 120_000, () => getJSON('/api/options'));

/** Istantanea dei perpetual (prezzo, mark, index, funding, OI, volumi 24h) di Binance e Bybit. */
export const derivTickers = (sym = 'XAUUSDT') => cached<{ venues: DerivTicker[]; t: number }>(`dtick:${sym}`, 15_000, () => getJSON(`/api/derivs/tickers?sym=${sym}`));
/** Tutte le liquidazioni registrate nelle ultime ore, per venue. */
export const liqSummary = (hours = 24) => cached<{ start: number; end: number; keys: Record<string, [number, number, number, number][]> }>(`liqsum:${hours}`, 20_000, () => getJSON(`/api/liqsummary?hours=${hours}`));
/** Storico locale dei livelli delle opzioni (si costruisce mentre Kairos e' acceso). */
export const optHistory = (days = 30) => cached<{ rows: any[] }>(`opth:${days}`, 120_000, () => getJSON(`/api/options/history?days=${days}`))?.rows;
