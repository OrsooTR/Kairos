/* Dati della heatmap: decodifica delle colonne binarie del server, storico a piu' risoluzioni, flusso live. */

export interface HEv { k: number; s: number; i: number; q: number }
export interface HCol {
  t: number; bid: number; ask: number; last: number;
  depB: number; depA: number; addB: number; addA: number; pullB: number; pullA: number;
  base: number; lv: Float32Array; ti: Int32Array; tb: Float32Array; ts: Float32Array; ev: HEv[]; n: number;
}
export interface HMeta {
  src: string; venue: string; kind: string; sym: string; tick: number; bucket: number; state: string; message: string;
  synced: boolean; levels: number; from: number | null; always: boolean; last: number | null; stats: Record<string, number>;
}

export const EV_ICE = 1, EV_LIQ = 2, EV_PULL = 3, EV_WALL = 4;
const HDR = 4 * 8 + 6 * 4 + 4 + 4 + 2 * 3;   // <ddddffffffiIHHH

export function decodeCols(buf: ArrayBuffer, off = 0, end = buf.byteLength): HCol[] {
  const dv = new DataView(buf), out: HCol[] = [];
  let p = off;
  while (p + 4 <= end) {
    const ln = dv.getUint32(p, true); p += 4;
    const q = p;
    const c: HCol = {
      t: dv.getFloat64(q, true), bid: dv.getFloat64(q + 8, true), ask: dv.getFloat64(q + 16, true), last: dv.getFloat64(q + 24, true),
      depB: dv.getFloat32(q + 32, true), depA: dv.getFloat32(q + 36, true), addB: dv.getFloat32(q + 40, true), addA: dv.getFloat32(q + 44, true),
      pullB: dv.getFloat32(q + 48, true), pullA: dv.getFloat32(q + 52, true), base: dv.getInt32(q + 56, true),
      lv: null as any, ti: null as any, tb: null as any, ts: null as any, ev: [], n: 1,
    };
    const nl = dv.getUint32(q + 60, true), nt = dv.getUint16(q + 64, true), ne = dv.getUint16(q + 66, true);
    c.n = dv.getUint16(q + 68, true) || 1;
    let r = q + HDR;
    // copie allineate (il buffer di rete non garantisce l'allineamento a 4 byte)
    c.lv = new Float32Array(buf.slice(r, r + 4 * nl)); r += 4 * nl;
    c.ti = new Int32Array(buf.slice(r, r + 4 * nt)); r += 4 * nt;
    c.tb = new Float32Array(buf.slice(r, r + 4 * nt)); r += 4 * nt;
    c.ts = new Float32Array(buf.slice(r, r + 4 * nt)); r += 4 * nt;
    for (let k = 0; k < ne; k++) { c.ev.push({ k: dv.getUint8(r), s: dv.getInt8(r + 1), i: dv.getInt32(r + 2, true), q: dv.getFloat32(r + 6, true) }); r += 10; }
    out.push(c);
    p = q + ln;
  }
  return out;
}

/** Unisce colonne consecutive come fa il server: liquidita' media, trade ed eventi sommati. */
export function mergeCols(cols: HCol[], t: number): HCol {
  let lo = Infinity, hi = -Infinity, tot = 0;
  for (const c of cols) { if (c.lv.length) { lo = Math.min(lo, c.base); hi = Math.max(hi, c.base + c.lv.length); } tot += c.n; }
  if (!isFinite(lo)) { lo = 0; hi = 0; }
  const acc = new Float64Array(hi - lo);
  for (const c of cols) for (let j = 0; j < c.lv.length; j++) acc[c.base - lo + j] += c.lv[j] * c.n;
  const lv = new Float32Array(acc.length); for (let j = 0; j < acc.length; j++) lv[j] = acc[j] / Math.max(1, tot);
  const tr = new Map<number, [number, number]>();
  for (const c of cols) for (let j = 0; j < c.ti.length; j++) { const a = tr.get(c.ti[j]) || [0, 0]; a[0] += c.tb[j]; a[1] += c.ts[j]; tr.set(c.ti[j], a); }
  const ks = [...tr.keys()].sort((a, b) => a - b);
  const last = cols[cols.length - 1];
  const sum = (k: keyof HCol) => cols.reduce((s, c) => s + (c[k] as number), 0);
  const avg = (k: keyof HCol) => cols.reduce((s, c) => s + (c[k] as number) * c.n, 0) / Math.max(1, tot);
  return {
    t, bid: last.bid, ask: last.ask, last: last.last, depB: avg('depB'), depA: avg('depA'), addB: sum('addB'), addA: sum('addA'), pullB: sum('pullB'), pullA: sum('pullA'),
    base: lo, lv, ti: Int32Array.from(ks), tb: Float32Array.from(ks, k => tr.get(k)![0]), ts: Float32Array.from(ks, k => tr.get(k)![1]),
    ev: cols.flatMap(c => c.ev).slice(0, 500), n: tot,
  };
}

/** Risoluzioni disponibili (ms per colonna). */
export const RES = [500, 1000, 2000, 5000, 10000, 30000, 60000, 300000];
export const pickRes = (ms: number) => RES.reduce((b, r) => (r <= ms ? r : b), RES[0]);

/** Una sorgente (es. Binance Futures XAUUSDT) con le colonne alla risoluzione richiesta e quelle live a 0,5 s. */
export class HSource {
  meta: HMeta;
  on = true;
  hist: HCol[] = [];          // storico alla risoluzione res
  res = 500;
  live: HCol[] = [];          // colonne a 0,5 s arrivate dal websocket
  loadedFrom = Infinity; loadedTo = -Infinity; pLo = Infinity; pHi = -Infinity;
  constructor(meta: HMeta) { this.meta = meta; }
  get key() { return this.meta.src; }
  get bucket() { return this.meta.bucket; }

  /** Colonne nell'intervallo alla risoluzione res: storico + live (unite se res > 0,5 s). */
  cols(t0: number, t1: number): HCol[] {
    const out: HCol[] = [];
    const histEnd = this.hist.length ? this.hist[this.hist.length - 1].t + this.res : -Infinity;
    for (const c of this.hist) if (c.t + this.res >= t0 && c.t <= t1) out.push(c);
    const lv = this.live.filter(c => c.t >= Math.max(histEnd, t0 - this.res) && c.t <= t1);
    if (!lv.length) return out;
    if (this.res <= 500) return out.concat(lv);
    // live unite alla risoluzione corrente
    const groups = new Map<number, HCol[]>();
    for (const c of lv) { const k = Math.floor(c.t / this.res) * this.res; (groups.get(k) || groups.set(k, []).get(k)!).push(c); }
    for (const [k, g] of [...groups].sort((a, b) => a[0] - b[0])) out.push(mergeCols(g, k));
    return out;
  }
  latest(): HCol | null { return this.live[this.live.length - 1] || this.hist[this.hist.length - 1] || null; }
}

export class HeatData {
  srcs: HSource[] = [];
  ws: WebSocket | null = null;
  onChange: () => void = () => {};
  onMeta: () => void = () => {};
  private loading = false;
  private closed = false;
  private retry: any;

  async open(keys: string[]) {
    this.close(); this.closed = false;
    const metas: HMeta[] = await fetch(`/api/heatmap/meta?src=${encodeURIComponent(keys.join(','))}`).then(r => r.json());
    this.srcs = metas.map(m => new HSource(m));
    this.connect();
    this.onMeta();
  }

  private connect() {
    if (this.closed || !this.srcs.length) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/heatmap?src=${encodeURIComponent(this.srcs.map(s => s.key).join(','))}`);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = ev => {
      if (typeof ev.data === 'string') {
        const m = JSON.parse(ev.data);
        if (m.t === 'meta') { m.src.forEach((x: HMeta, i: number) => { if (this.srcs[i]) this.srcs[i].meta = x; }); this.onMeta(); }
        return;
      }
      const buf = ev.data as ArrayBuffer, i = new Uint8Array(buf, 0, 1)[0];
      const s = this.srcs[i]; if (!s) return;
      for (const c of decodeCols(buf, 1)) s.live.push(c);
      // live: 2 ore al massimo a 0,5 s
      if (s.live.length > 14400) s.live.splice(0, s.live.length - 14400);
      this.onChange();
    };
    ws.onclose = () => { if (!this.closed) this.retry = setTimeout(() => this.connect(), 2000); };
    this.ws = ws;
  }

  close() {
    this.closed = true; clearTimeout(this.retry);
    try { this.ws?.close(); } catch { /* */ }
    this.ws = null;
  }

  /** Carica lo storico per l'intervallo visibile alla risoluzione adatta allo zoom. */
  async ensure(t0: number, t1: number, res: number, lo: number, hi: number) {
    if (this.loading) return;
    const need = this.srcs.filter(s => s.res !== res || t0 < s.loadedFrom - res || (t1 < Date.now() - 5000 && t1 > s.loadedTo + res) || lo < s.pLo || hi > s.pHi);
    if (!need.length) return;
    this.loading = true;
    try {
      // margine: un'intera larghezza di vista a sinistra e il prezzo allargato
      const span = t1 - t0, a = t0 - span * 0.5, b = Math.max(t1, Date.now()), pad = (hi - lo) * 1.5;
      await Promise.all(need.map(async s => {
        const r = await fetch(`/api/heatmap/history?src=${s.key}&start=${Math.floor(a)}&end=${Math.ceil(b)}&res=${res}&lo=${lo - pad}&hi=${hi + pad}`);
        if (!r.ok) return;
        const raw = await new Response(r.body!.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
        const dv = new DataView(raw), hl = dv.getUint32(0, true);
        const head = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, hl)));
        s.meta = { ...s.meta, ...head };
        s.hist = decodeCols(raw, 4 + hl);
        s.res = res; s.loadedFrom = a; s.loadedTo = b; s.pLo = lo - pad; s.pHi = hi + pad;
      }));
    } catch { /* riprova al prossimo cambio di vista */ }
    this.loading = false;
    this.onChange();
  }
}
