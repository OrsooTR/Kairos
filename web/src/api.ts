import type { Alert, Bar, BookSnap, SymbolInfo, Trade } from './types';

export async function getJSON<T = any>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}
export async function sendJSON<T = any>(url: string, method: string, body?: any): Promise<T> {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}

export const api = {
  symbols: () => getJSON<SymbolInfo[]>('/api/symbols'),
  symbol: (key: string) => getJSON<SymbolInfo>(`/api/symbol?key=${encodeURIComponent(key)}`),
  bars: (s: string, tf: number, limit: number, end?: number) =>
    getJSON<{ bars: Bar[]; pending?: boolean }>(`/api/bars?s=${encodeURIComponent(s)}&tf=${tf}&limit=${limit}${end ? `&end=${end}` : ''}`).then(r => r.bars),
  barsEx: (s: string, tf: number, limit: number) =>
    getJSON<{ bars: Bar[]; pending?: boolean }>(`/api/bars?s=${encodeURIComponent(s)}&tf=${tf}&limit=${limit}`),
  ticks: (s: string, start: number, end: number) => getJSON<{ kind: 'trades' | 'quotes'; t: number[]; p: number[]; q: number[]; s: number[] }>(`/api/ticks?s=${encodeURIComponent(s)}&start=${Math.round(start)}&end=${Math.round(end)}`),
  trades: (s: string, start: number, end: number) =>
    getJSON<{ trades: Trade[] }>(`/api/trades?s=${encodeURIComponent(s)}&start=${Math.floor(start)}&end=${Math.floor(end)}`).then(r => r.trades),
  state: (ns = '') => getJSON(`/api/state${ns ? '?ns=' + ns : ''}`),
  saveState: (s: any, ns = '') => sendJSON(`/api/state${ns ? '?ns=' + ns : ''}`, 'POST', s),
  broker: () => getJSON('/api/broker'),
  brokerSelect: (broker: string) => sendJSON('/api/broker/select', 'POST', { broker }),
  brokerIb: (d: any) => sendJSON('/api/broker/ibkr', 'POST', d),
  brokerIbOff: () => sendJSON('/api/broker/ibkr', 'DELETE'),
  brokerLive: (allow_live: boolean) => sendJSON('/api/broker/live', 'POST', { allow_live }),
  alerts: () => getJSON<Alert[]>('/api/alerts'),
  addAlert: (a: Partial<Alert>) => sendJSON<Alert>('/api/alerts', 'POST', a),
  updAlert: (id: string, a: Partial<Alert>) => sendJSON<Alert>(`/api/alerts/${id}`, 'PATCH', a),
  delAlert: (id: string) => sendJSON(`/api/alerts/${id}`, 'DELETE'),
  status: () => getJSON('/api/status'),
  dukascopy: (sym: string, days: number) => sendJSON('/api/dukascopy', 'POST', { sym, days }),
  oanda: (token: string, env: string) => sendJSON<{ ok: boolean; account: string; env: string }>('/api/oanda', 'POST', { token, env }),
  oandaOff: () => sendJSON('/api/oanda', 'DELETE'),
  alpaca: () => getJSON<{ configured: boolean; env: string; key_hint: string }>('/api/alpaca'),
  alpacaOn: (key: string, secret: string) => sendJSON<{ ok: boolean; env: string }>('/api/alpaca', 'POST', { key, secret }),
  alpacaOff: () => sendJSON('/api/alpaca', 'DELETE'),
  calendar: () => getJSON('/api/calendar'),
  correlations: (tf: number, n: number) => getJSON(`/api/correlations?tf=${tf}&n=${n}`),
  liquidations: (s: string, start: number, end: number) => getJSON<{ liq: [number, number, number, number][] }>(`/api/liquidations?s=${encodeURIComponent(s)}&start=${Math.floor(start)}&end=${Math.floor(end)}`).then(r => r.liq),
  scripts: () => getJSON<any[]>('/api/scripts'),
  saveScript: (s: any) => sendJSON('/api/scripts', 'POST', s),
  delScript: (id: string) => sendJSON(`/api/scripts/${id}`, 'DELETE'),
  tradeState: () => getJSON('/api/trade/state'),
  order: (o: any) => sendJSON('/api/trade/order', 'POST', o),
  modifyTrade: (id: string, d: any) => sendJSON(`/api/trade/trades/${id}`, 'PUT', d),
  closeTrade: (id: string) => sendJSON(`/api/trade/trades/${id}/close`, 'POST', {}),
  replaceOrder: (id: string, d: any) => sendJSON(`/api/trade/orders/${id}`, 'PUT', d),
  cancelOrder: (id: string) => sendJSON(`/api/trade/orders/${id}`, 'DELETE'),
  journal: () => getJSON<any[]>('/api/journal'),
  addJournal: (e: any) => sendJSON('/api/journal', 'POST', e),
  updJournal: (id: string, e: any) => sendJSON(`/api/journal/${id}`, 'PATCH', e),
  delJournal: (id: string) => sendJSON(`/api/journal/${id}`, 'DELETE'),
  journalShot: (id: string, png: string) => sendJSON(`/api/journal/${id}/shot`, 'POST', { png }),
  fireAlert: (id: string, price: number, text: string) => sendJSON(`/api/alerts/${id}/fire`, 'POST', { price, text }),
  exportTicks: (s: string, start: number, end: number) => fetch(`/api/export/ticks?s=${encodeURIComponent(s)}&start=${Math.floor(start)}&end=${Math.floor(end)}`).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.text(); }),
};

type QuoteFn = (t: number, bid: number, ask: number) => void;
type TradeFn = (t: number, p: number, q: number, side: number) => void;
type BookFn = (b: BookSnap) => void;
type LiqFn = (t: number, p: number, q: number, side: number) => void;

/** WebSocket unico con riconnessione automatica e sottoscrizioni con conteggio dei riferimenti. */
export class Stream {
  ws: WebSocket | null = null;
  refs = new Map<string, number>();
  quoteL = new Map<string, Set<QuoteFn>>();
  tradeL = new Map<string, Set<TradeFn>>();
  bookL = new Map<string, Set<BookFn>>();
  liqL = new Map<string, Set<LiqFn>>();
  tradingL = new Set<(x: any) => void>();
  futuresL = new Set<(x: any) => void>();
  journalL = new Set<(e: any) => void>();
  watchL = new Set<(w: Record<string, [number, number, number]>) => void>();
  alertL = new Set<(a: Alert) => void>();
  statusL = new Set<(s: any) => void>();
  connL = new Set<(on: boolean) => void>();
  connected = false;

  constructor() { this.connect(); }

  connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true; this.connL.forEach(f => f(true));
      ws.send(JSON.stringify({ op: 'set', s: [...this.refs.keys()] }));
    };
    ws.onclose = () => {
      this.connected = false; this.connL.forEach(f => f(false));
      setTimeout(() => this.connect(), 1500);
    };
    ws.onmessage = ev => {
      let batch: any[];
      try { batch = JSON.parse(ev.data); } catch { return; }
      for (const m of batch) {
        switch (m[0]) {
          case 'q': this.quoteL.get(m[1])?.forEach(f => f(m[2], m[3], m[4])); break;
          case 't': this.tradeL.get(m[1])?.forEach(f => f(m[2], m[3], m[4], m[5])); break;
          case 'b': this.bookL.get(m[1])?.forEach(f => f({ t: m[2], bids: m[3], asks: m[4] })); break;
          case 'w': this.watchL.forEach(f => f(m[1])); break;
          case 'a': this.alertL.forEach(f => f(m[1])); break;
          case 's': this.statusL.forEach(f => f(m[1])); break;
          case 'l': this.liqL.get(m[1])?.forEach(f => f(m[2], m[3], m[4], m[5])); break;
          case 'x': this.tradingL.forEach(f => f(m[1])); break;
          case 'f': this.futuresL.forEach(f => f(m[1])); break;
          case 'j': this.journalL.forEach(f => f(m[1])); break;
        }
      }
    };
  }

  private send(o: any) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o)); }

  sub(key: string) {
    const n = (this.refs.get(key) || 0) + 1;
    this.refs.set(key, n);
    if (n === 1) this.send({ op: 'sub', s: [key] });
  }
  unsub(key: string) {
    const n = (this.refs.get(key) || 0) - 1;
    if (n <= 0) { this.refs.delete(key); this.send({ op: 'unsub', s: [key] }); } else this.refs.set(key, n);
  }

  private add<T>(m: Map<string, Set<T>>, key: string, fn: T): () => void {
    if (!m.has(key)) m.set(key, new Set());
    m.get(key)!.add(fn);
    this.sub(key);
    return () => { m.get(key)?.delete(fn); this.unsub(key); };
  }
  onQuote(key: string, fn: QuoteFn) { return this.add(this.quoteL, key, fn); }
  onTrade(key: string, fn: TradeFn) { return this.add(this.tradeL, key, fn); }
  onBook(key: string, fn: BookFn) { return this.add(this.bookL, key, fn); }
  onLiq(key: string, fn: LiqFn) { return this.add(this.liqL, key, fn); }
}

export const stream = new Stream();
