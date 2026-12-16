/* Kairos Futures: stato condiviso (connessioni, conti, ordini, posizioni) e comandi verso il server. */
import { getJSON, sendJSON, stream } from '../api';
import { toast } from '../ui/overlays';

export interface FConn { id: string; kind: string; label: string; state: string; message: string; latency_ms: number | null; idle_s: number | null; depth: boolean; trade: boolean; contracts: number; }
export interface FAccount { id: string; conn: string; native: string; name: string; kind: string; balance: number; upl: number; rpl: number; can_trade: boolean; currency: string; info?: string; }
export interface FOrder {
  id: string; account: string; key: string; side: 1 | -1; qty: number; type: string; price: number | null; stop: number | null; tif: string; status: string;
  filled: number; avg: number; native: any; synthetic: boolean; trail: number | null; show: number | null; oco: string | null; parent: string | null; tag: string; reason: string;
  t: number; t_ack: number | null; t_fill: number | null;
}
export interface FPosition { account: string; key: string; qty: number; avg: number; rpl: number; upl: number; t: number; }
export interface FFill { id: string; account: string; key: string; order: string; side: number; qty: number; price: number; t: number; commission: number; pnl: number | null; }
export interface AtmTpl { name: string; stop: number; targets: { ticks: number; pct: number }[]; be?: { trigger?: number; offset?: number }; trail?: { trigger?: number; distance?: number; step?: number }; }
export interface FSnap {
  conns: FConn[]; accounts: FAccount[]; orders: FOrder[]; positions: FPosition[]; fills: FFill[];
  brackets: { entry: string; sl: string | null; tps: string[]; done: boolean; be: boolean }[];
  allow_live: boolean; atm: AtmTpl[]; events: { t: number; text: string; level: string }[];
  risk: { max_qty: number; daily_loss_limit: number }; last: Record<string, [number | null, number | null, number | null]>;
  saved?: { id: string; kind: string; label: string; auto: boolean; params: Record<string, any>; state: string }[];
}
export interface KindField { k: string; l: string; secret?: boolean; def?: string; opts?: [string, string][]; adv?: boolean; }
export interface ConnKind { kind: string; label: string; desc: string; fields: KindField[]; note?: string; }
export interface Prop { name: string; kind: string; preset?: Record<string, string>; note?: string; }

export const LIVE_KINDS = ['live', 'funded'];
export const KIND_LABEL: Record<string, string> = { sim: 'SIM', demo: 'DEMO', eval: 'VALUTAZIONE', funded: 'FUNDED', live: 'REALE' };

const empty: FSnap = { conns: [], accounts: [], orders: [], positions: [], fills: [], brackets: [], allow_live: false, atm: [], events: [], risk: { max_qty: 20, daily_loss_limit: 0 }, last: {} };

class FuturesStore {
  snap: FSnap = empty;
  listeners = new Set<() => void>();
  loaded = false;
  seenEvents = 0;
  seenFills = new Set<string>();
  constructor() {
    stream.futuresL.add(s => this.set(s));
    stream.connL.add(on => { if (on) this.load().catch(() => {}); });
  }
  async load() { const s = await getJSON<FSnap>('/api/futures/status'); this.set(s); this.loaded = true; return s; }
  set(s: FSnap) {
    const first = !this.loaded && !this.snap.conns.length;
    this.snap = { ...this.snap, ...s };
    // notifiche: eventi del server ed esecuzioni
    const evs = s.events || [];
    if (!first) for (const e of evs.filter(e => e.t > this.seenEvents)) toast(e.level === 'err' ? 'Kairos Futures' : 'Futures', e.text, e.level === 'err' ? 'err' : e.level === 'ok' ? 'ok' : 'warn', e.level === 'err' ? 8000 : 3500);
    if (evs.length) this.seenEvents = Math.max(this.seenEvents, ...evs.map(e => e.t));
    for (const f of s.fills || []) {
      if (this.seenFills.has(f.id)) continue;
      this.seenFills.add(f.id);
      if (!first && Date.now() - f.t < 20_000) fillNotice(f);
    }
    this.listeners.forEach(f => f());
  }
  on(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  get live() { return this.snap.conns.filter(c => c.state === 'live'); }
  account(id: string) { return this.snap.accounts.find(a => a.id === id) || null; }
  position(acc: string, key: string) { return this.snap.positions.find(p => p.account === acc && p.key === key) || null; }
  working(acc: string | null, key?: string) { return this.snap.orders.filter(o => ['working', 'pending', 'partial'].includes(o.status) && (!acc || o.account === acc) && (!key || o.key === key)); }
  isLive(acc: FAccount | null) { return !!acc && LIVE_KINDS.includes(acc.kind); }
}

export const fstore = new FuturesStore();

/** Avviso a ogni esecuzione (suono e messaggio secondo le preferenze, impostato dall'app). */
let fillHook: (f: FFill) => void = f => {
  toast(`${f.side > 0 ? 'Comprati' : 'Venduti'} ${f.qty} ${f.key.replace('fut:', '')}`, `a ${f.price}`, f.side > 0 ? 'ok' : 'warn', 2600);
};
export function setFillHook(fn: (f: FFill) => void) { fillHook = fn; }
function fillNotice(f: FFill) { fillHook(f); }

function errText(e: any) { return String(e?.message || e).replace(/^\d+ /, '').replace(/^\{"detail":"?|"?\}$/g, '').replace(/\\"/g, '"'); }

/** Comandi: ogni chiamata mostra l'errore leggibile del server (rifiuti del broker, conti reali bloccati, limiti di rischio). */
async function call<T = any>(url: string, body: any, quiet = false): Promise<T | null> {
  try { return await sendJSON<T>(url, 'POST', body); } catch (e) { if (!quiet) toast('Ordine non eseguito', errText(e), 'err', 8000); return null; }
}

export const fut = {
  kinds: () => getJSON<{ kinds: ConnKind[]; props: Prop[]; pending: { kind: string; label: string; desc: string; via: string }[] }>('/api/futures/kinds'),
  connect: async (kind: string, params: Record<string, any>, label: string, auto = true) => {
    try { const r = await sendJSON('/api/futures/connect', 'POST', { kind, params, label, auto }); await fstore.load(); return r; } catch (e) { throw new Error(errText(e)); }
  },
  disconnect: async (id: string) => { await sendJSON('/api/futures/disconnect', 'POST', { id }); await fstore.load(); },
  reconnect: async (id: string) => { await call('/api/futures/reconnect', { id }); await fstore.load(); },
  search: (q: string) => getJSON<any[]>(`/api/futures/search?q=${encodeURIComponent(q)}`),
  contract: (key: string) => getJSON<any>(`/api/futures/contract?key=${encodeURIComponent(key)}`),
  book: (key: string) => getJSON<{ bids: [number, number][]; asks: [number, number][] }>(`/api/futures/book?key=${encodeURIComponent(key)}`),
  order: (o: Record<string, any>) => call<FOrder & { ms: number }>('/api/futures/order', o),
  cancel: (id: string) => call('/api/futures/cancel', { id }),
  modify: (id: string, d: { qty?: number; price?: number; stop?: number }) => call('/api/futures/modify', { id, ...d }),
  flatten: (account: string, key: string) => call('/api/futures/flatten', { account, key }),
  flattenAll: () => call('/api/futures/flatten', { all: true }),
  reverse: (account: string, key: string) => call('/api/futures/reverse', { account, key }),
  cancelAll: (account?: string, key?: string) => call<{ n: number }>('/api/futures/cancelall', { account, key }),
  saveAtm: (atm: AtmTpl[]) => call('/api/futures/atm', { atm }),
  settings: async (d: Record<string, any>) => { const r = await call('/api/futures/settings', d); await fstore.load(); return r; },
};

/** Conto selezionato (per finestra) e template ATM selezionato. */
export const fsel = {
  get account(): string { return localStorage.getItem('kairos.fut.acc') || ''; },
  set account(v: string) { localStorage.setItem('kairos.fut.acc', v); fstore.listeners.forEach(f => f()); },
  get atm(): string { return localStorage.getItem('kairos.fut.atm') || ''; },
  set atm(v: string) { localStorage.setItem('kairos.fut.atm', v); fstore.listeners.forEach(f => f()); },
  get qty(): number { return Math.max(1, Number(localStorage.getItem('kairos.fut.qty')) || 1); },
  set qty(v: number) { localStorage.setItem('kairos.fut.qty', String(Math.max(1, Math.round(v) || 1))); fstore.listeners.forEach(f => f()); },
};

export function currentAccount(): FAccount | null {
  const s = fstore.snap, want = fsel.account;
  // senza una scelta esplicita si parte dal conto simulato di Kairos: nessun ordine finisce su un conto per sbaglio
  return s.accounts.find(a => a.id === want) || s.accounts.find(a => a.id === 'sim:KAIROS-SIM') || s.accounts[0] || null;
}
export function currentAtm(): AtmTpl | null {
  const n = fsel.atm; if (!n) return null;
  return fstore.snap.atm.find(a => a.name === n) || null;
}
