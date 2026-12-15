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
  bars: (s: string, tf: number, limit: number, end?: number) =>
    getJSON<{ bars: Bar[]; pending?: boolean }>(`/api/bars?s=${encodeURIComponent(s)}&tf=${tf}&limit=${limit}${end ? `&end=${end}` : ''}`).then(r => r.bars),
  barsEx: (s: string, tf: number, limit: number) =>
    getJSON<{ bars: Bar[]; pending?: boolean }>(`/api/bars?s=${encodeURIComponent(s)}&tf=${tf}&limit=${limit}`),
  trades: (s: string, start: number, end: number) =>
    getJSON<{ trades: Trade[] }>(`/api/trades?s=${encodeURIComponent(s)}&start=${Math.floor(start)}&end=${Math.floor(end)}`).then(r => r.trades),
  state: () => getJSON('/api/state'),
  saveState: (s: any) => sendJSON('/api/state', 'POST', s),
  alerts: () => getJSON<Alert[]>('/api/alerts'),
  addAlert: (a: Partial<Alert>) => sendJSON<Alert>('/api/alerts', 'POST', a),
  updAlert: (id: string, a: Partial<Alert>) => sendJSON<Alert>(`/api/alerts/${id}`, 'PATCH', a),
  delAlert: (id: string) => sendJSON(`/api/alerts/${id}`, 'DELETE'),
  status: () => getJSON('/api/status'),
  dukascopy: (sym: string, days: number) => sendJSON('/api/dukascopy', 'POST', { sym, days }),
  oanda: (token: string, env: string) => sendJSON<{ ok: boolean; account: string; env: string }>('/api/oanda', 'POST', { token, env }),
  oandaOff: () => sendJSON('/api/oanda', 'DELETE'),
};

type QuoteFn = (t: number, bid: number, ask: number) => void;
type TradeFn = (t: number, p: number, q: number, side: number) => void;
type BookFn = (b: BookSnap) => void;

/** WebSocket unico con riconnessione automatica e sottoscrizioni con conteggio dei riferimenti. */
export class Stream {
  ws: WebSocket | null = null;
  refs = new Map<string, number>();
  quoteL = new Map<string, Set<QuoteFn>>();
  tradeL = new Map<string, Set<TradeFn>>();
  bookL = new Map<string, Set<BookFn>>();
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
}

export const stream = new Stream();
