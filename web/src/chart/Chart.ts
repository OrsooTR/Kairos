/* Motore del grafico: canvas HiDPI a due livelli (scena + crosshair), riquadri, scale, interazione e dati live. */
import { api, stream } from '../api';
import type { Alert, Bar, BookSnap, BtTrade, ChartState, ChartType, Drawing, ExtLine, IndState, Pt, SymbolInfo, Trade } from '../types';
import { clamp, el, fmtDateTime, fmtNum, fmtPrice, fmtVol, hexA, lowerBound, niceStep, tfLabel, timeLabel, tzOffsetMs, uid } from '../util';
import * as D from './drawings';
import { INDICATORS } from './indicators';
import type { IndDef, Out , IndStyle, TableSpec } from './plugin';
import { TF_GROUPS } from './plugin';
import { drawTable } from './hud';
import { AggBuilder, decodeAgg, medianSpan, pathFromBar, type ABar, type AggSpec } from './agg';
import { delta, vol } from './ta';
import { fgOn, monoContext, neutral, THEMES, type ChartTheme, FONT, MONO } from './theme';
import { LOCALE } from '../i18n';

interface Pane { id: string; ratio: number; top: number; height: number; min: number; max: number; auto: boolean; log: boolean; }
interface IndInst { uid: string; def: IndDef; inputs: Record<string, any>; pane: string; hidden: boolean; out?: Out; style: IndStyle; }
interface FP { rows: Map<number, [number, number]>; max: number; poc: number; n: number; vol: number; delta: number; }

export interface ChartOpts {
  onChange: () => void;
  onActivate: (c: Chart) => void;
  onAlertCreate: (c: Chart, price: number) => void;
  onAlertMove: (id: string, price: number) => void;
  onIndSettings: (c: Chart, uid: string) => void;
  onToolDone: () => void;
  drawingsFor: (sym: string) => Drawing[];
  getMagnet: () => boolean;
  onCross?: (c: Chart, t: number | null, price: number | null) => void;
  onDrawingsChange?: (c: Chart) => void;
  onIndAdded?: (c: Chart, id: string) => void;
  onIndRemoved?: (c: Chart, r: { id: string; inputs: Record<string, any>; sub: boolean }) => void;
  onIndManager?: (c: Chart, x: number, y: number) => void;
  onIndPanel?: (c: Chart, panel: string, uid: string) => void;
  /** scheda informativa dell'indicatore (spiegazione ed esempio sul grafico) */
  onIndInfo?: (c: Chart, uid: string) => void;
  /** disegno aggiuntivo sopra il grafico (usato dall'esempio nella scheda informativa) */
  onOverlay?: (c: Chart, o: CanvasRenderingContext2D) => void;
  /** trading dal grafico: pulsanti B/S sul mirino e Ctrl+clic (compra) / Ctrl+Maiusc+clic (vende) al prezzo */
  trade?: { enabled: (c: Chart) => boolean; place: (c: Chart, price: number, side: 1 | -1) => void; label: (c: Chart, price: number, side: 1 | -1) => string };
}

const AXIS_W = 72, TIME_H = 24, HISTORY = 1500;
const STEPS = [1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800, 2592000, 7776000, 31536000];

export class Chart {
  el: HTMLElement; canvas: HTMLCanvasElement; g: CanvasRenderingContext2D; over: HTMLCanvasElement; o: CanvasRenderingContext2D;
  legend: HTMLElement; subLegends = new Map<string, HTMLElement>(); msgEl: HTMLElement; loadEl: HTMLElement;
  w = 0; h = 0; dpr = 1; plotW = 0; timeH = TIME_H;
  opts: ChartOpts;
  theme: ChartTheme = THEMES.terminal;
  sym: SymbolInfo | null = null; tf = 900; type: ChartType = 'candles'; rowSize = 0;
  bars: Bar[] = []; ha: Bar[] | null = null;
  trades: Trade[] = []; tradesFrom: number | null = null; tradesLoading = false;
  book: BookSnap | null = null; bookSnaps: BookSnap[] = []; basis = 0;
  bid = NaN; ask = NaN;
  panes: Pane[] = [{ id: 'main', ratio: 1, top: 0, height: 0, min: 0, max: 1, auto: true, log: false }];
  inds: IndInst[] = [];
  bs = 8; ro = 8; from = 0; to = 0;
  drawings: Drawing[] = []; selected: Drawing | null = null; hoverDrawing: Drawing | null = null;
  tool: string | null = null; pending: Drawing | null = null;
  alerts: Alert[] = [];
  cross: { x: number; y: number; pane: number } | null = null;
  dirty = true; needCalc = true; lastCalc = 0; raf = 0;
  loadId = 0; loadingMore = false; exhausted = false; loading = false;
  unsubs: (() => void)[] = []; bookUnsub: (() => void) | null = null;
  fpCache = new Map<number, FP>();
  mode: any = null;
  timer: any;
  active = false;
  liqs: [number, number, number, number][] = []; liqUnsub: (() => void) | null = null;
  ghost: { t: number; p: number | null } | null = null;
  ext: ExtLine[] = [];
  bt: { trades: BtTrade[]; name: string } | null = null;
  replay: { all: Bar[]; sub: Bar[]; pos: number; subPos: number; playing: boolean; speed: number; timer: any; ui: HTMLElement; picking?: boolean } | null = null;
  replayT: number | null = null;

  constructor(el: HTMLElement, opts: ChartOpts) {
    this.el = el; this.opts = opts;
    el.classList.add('chart'); el.tabIndex = 0;
    this.canvas = el.appendChild(el.ownerDocument.createElement('canvas'));
    this.over = el.appendChild(el.ownerDocument.createElement('canvas'));
    this.g = this.canvas.getContext('2d')!; this.o = this.over.getContext('2d')!;
    this.legend = el.appendChild(el.ownerDocument.createElement('div')); this.legend.className = 'legend';
    this.freezeOnHover(this.legend);
    this.loadEl = el.appendChild(el.ownerDocument.createElement('div')); this.loadEl.className = 'loading';
    this.msgEl = el.appendChild(el.ownerDocument.createElement('div')); this.msgEl.className = 'msg'; this.msgEl.style.display = 'none';
    new ResizeObserver(() => this.resize()).observe(el);
    this.bindEvents();
    this.timer = setInterval(() => { if (this.bars.length) this.invalidate(); }, 1000);
  }

  /** Barre non temporali (tick, volume, range, renko, delta): costruttore e durata tipica di una barra. */
  builder: AggBuilder | null = null;
  aggMs = 60_000;
  aggFrom: number | null = null;          // inizio dei tick veri (prima: ricostruito da barre a 1 minuto)
  get agg(): AggSpec | null { return decodeAgg(this.tf); }
  get tfMs() { return this.tf < 0 ? this.aggMs : this.tf * 1000; }
  /** Fine della barra i: per le barre non temporali e' l'inizio della successiva. */
  barEnd(i: number) { const b = this.bars[i]; if (!b) return 0; if (this.tf >= 0) return b.t + this.tfMs; const nx = this.bars[i + 1]; return nx ? nx.t : Infinity; }
  get main() { return this.panes[0]; }

  // ------------------------------------------------------------------ stato
  getState(): ChartState {
    const paneRatios: Record<string, number> = {};
    this.panes.forEach(p => { paneRatios[p.id] = p.ratio; });
    return {
      sym: this.sym?.key || '', tf: this.tf, type: this.type, rowSize: this.rowSize, paneRatios,
      inds: this.inds.map(i => ({ uid: i.uid, id: i.def.id, inputs: { ...i.inputs }, pane: i.pane, hidden: i.hidden, style: JSON.parse(JSON.stringify(i.style || {})) })),
    };
  }

  restore(st: ChartState, sym: SymbolInfo | null) {
    this.tf = st.tf || 900; this.type = st.type || 'candles'; this.rowSize = st.rowSize || 0;
    this.inds = []; this.panes = [this.panes[0]];
    for (const s of st.inds || []) this.addIndicator(s.id, s.inputs, s, false);
    if (st.paneRatios) this.panes.forEach(p => { if (st.paneRatios![p.id]) p.ratio = st.paneRatios![p.id]; });
    if (sym) this.setSymbol(sym);
  }

  setTheme(name: string) { this.theme = THEMES[name] || THEMES.neutro; this.monoG = null; this.fpCache.clear(); this.invalidate(true); }
  /** Colore di indicatori e zone: nel tema neutro diventa grigio. */
  col(c: string) { return this.theme.mono ? neutral(c) : c; }
  monoG: CanvasRenderingContext2D | null = null;

  // ------------------------------------------------------------------- dati
  setSymbol(sym: SymbolInfo) {
    this.sym = sym; this.drawings = this.opts.drawingsFor(sym.key); this.selected = null;
    this.load();
  }
  setTf(tf: number) { if (tf === this.tf) return; this.tf = tf; this.load(); this.opts.onChange(); }
  setType(t: ChartType) { this.type = t; this.ha = null; this.fpCache.clear(); this.syncNeeds(); this.invalidate(true); this.opts.onChange(); }

  get priceFromTrades() { return !!this.sym && this.sym.trades && this.sym.flow.length === 0; }
  get needTrades() { return !!this.sym?.trades && (this.type === 'footprint' || this.inds.some(i => i.def.needsTrades && this.vis(i))); }
  get needBook() { return this.inds.some(i => i.def.needsBook && this.vis(i)); }
  get needLiq() { return this.inds.some(i => i.def.needsLiq && this.vis(i)); }

  async load() {
    if (!this.sym) return;
    const id = ++this.loadId, sym = this.sym;
    this.unsubs.forEach(f => f()); this.unsubs = [];
    this.bookUnsub?.(); this.bookUnsub = null;
    this.liqUnsub?.(); this.liqUnsub = null; this.liqs = [];
    if (this.replay) this.stopReplay(false);
    this.bars = []; this.ha = null; this.trades = []; this.tradesFrom = null; this.fpCache.clear(); this.bookSnaps = []; this.book = null;
    this.exhausted = false; this.bid = this.ask = NaN; this.ro = 8; this.main.auto = true;
    this.loading = true; this.loadEl.textContent = 'Caricamento…'; this.invalidate(true);
    this.builder = null; this.aggFrom = null;
    if (this.tf < 0) { await this.loadAgg(id, sym); return; }
    try {
      const res = await api.barsEx(sym.key, this.tf, HISTORY);
      if (id !== this.loadId) return;
      const bars = res.bars;
      this.bars = bars;
      this.loadEl.textContent = bars.length ? '' : res.pending ? 'Scarico lo storico gratuito Dukascopy… il grafico si riempie da solo tra poco.'
        : 'Nessun dato ancora: attendo le prime quotazioni. Riprovo da solo.';
      if (res.pending) { this.showMsg('Storico Dukascopy in download: il grafico si completa da solo', 6000); setTimeout(() => { if (id === this.loadId) this.load(); }, 6000); }
      else if (!bars.length && sym.live) setTimeout(() => { if (id === this.loadId && !this.bars.length) this.load(); }, 10_000);
    } catch (e: any) {
      if (id !== this.loadId) return;
      this.loadEl.textContent = 'Dati non disponibili (' + String(e.message || e).slice(0, 140) + '). Riprovo tra 10 secondi.';
      setTimeout(() => { if (id === this.loadId && !this.bars.length) this.load(); }, 10_000);
    }
    this.loading = false;
    this.unsubs.push(stream.onQuote(sym.key, (t, b, a) => this.onQuote(t, b, a)));
    if (sym.trades) this.unsubs.push(stream.onTrade(sym.key, (t, p, q, s) => this.onTrade(t, p, q, s)));
    this.syncNeeds();
    this.invalidate(true);
  }

  /** Barre non temporali: tick (trade o mid) delle ultime ore, prima ricostruito dalle barre a 1 minuto. */
  async loadAgg(id: number, sym: SymbolInfo) {
    const spec = this.agg!, now = Date.now();
    const hours = Math.max(1, Math.min(24, Number(localStorage.getItem('kairos.aggHours')) || 6));
    this.loadEl.textContent = `Costruisco le barre ${spec.kind === 'renko' ? 'Renko' : ''} dai tick…`;
    try {
      const tk = await api.ticks(sym.key, now - hours * 3600_000, now);
      if (id !== this.loadId) return;
      const b = new AggBuilder(spec, sym.tick || 0.01);
      const first = tk.t.length ? tk.t[0] : now;
      if (spec.kind === 'range' || spec.kind === 'renko' || spec.kind === 'vol') {
        // prima dei tick: percorso plausibile dentro ogni barra a 1 minuto, segnato come ricostruito
        try {
          const m1 = (await api.bars(sym.key, 60, 3000, first - 1)).filter(x => x.t < first - 60_000);
          for (const x of m1) for (const [t, p, q] of pathFromBar(x)) b.push(t, p, q, 0, true);
        } catch { /* nessuno storico a 1 minuto */ }
      }
      this.aggFrom = tk.t.length ? first : null;
      for (let i = 0; i < tk.t.length; i++) b.push(tk.t[i], tk.p[i], tk.q[i], tk.s[i]);
      if (id !== this.loadId) return;
      this.builder = b;
      this.bars = b.bars;
      if (this.bars.length > 20000) this.bars.splice(0, this.bars.length - 20000);
      this.aggMs = medianSpan(this.bars as ABar[]);
      if (sym.trades && tk.kind === 'trades') { this.trades = tk.t.map((t, i) => [t, tk.p[i], tk.q[i], tk.s[i]] as Trade); this.tradesFrom = first; }
      this.exhausted = true;
      this.loadEl.textContent = this.bars.length ? '' : 'Nessun tick ancora: le barre si formano con i prossimi scambi.';
      if (!this.bars.length) b.bars = this.bars;
      if (tk.kind === 'quotes') this.showMsg('Senza trade su questa fonte: le barre usano i cambi di prezzo (volume = numero di tick)', 5000);
    } catch (e: any) {
      if (id !== this.loadId) return;
      this.loadEl.textContent = 'Tick non disponibili (' + String(e.message || e).slice(0, 120) + '). Riprovo tra 10 secondi.';
      setTimeout(() => { if (id === this.loadId && !this.bars.length) this.load(); }, 10_000);
    }
    this.loading = false;
    if (!this.builder) this.builder = new AggBuilder(spec, sym.tick || 0.01, this.bars as ABar[]);
    this.unsubs.push(stream.onQuote(sym.key, (t, b, a) => this.onQuote(t, b, a)));
    if (sym.trades) this.unsubs.push(stream.onTrade(sym.key, (t, p, q, s) => this.onTrade(t, p, q, s)));
    this.syncNeeds();
    this.invalidate(true);
  }

  syncNeeds() {
    if (!this.sym) return;
    if (this.needBook && !this.bookUnsub) {
      const key = this.sym.book ? this.sym.key : this.sym.book_from;
      if (key) this.bookUnsub = stream.onBook(key, b => this.onBook(b));
    } else if (!this.needBook && this.bookUnsub) { this.bookUnsub(); this.bookUnsub = null; this.bookSnaps = []; }
    if (this.needTrades) this.ensureTrades();
    if (this.needLiq && !this.liqUnsub) {
      const key = this.sym.key, id = this.loadId;
      this.liqUnsub = stream.onLiq(key, (t, p, q, s) => { if (!this.replay) { this.liqs.push([t, p, q, s]); this.needCalc = true; this.invalidate(); } });
      api.liquidations(key, Date.now() - 72 * 3600_000, Date.now()).then(h => {
        if (id !== this.loadId) return;
        const first = this.liqs[0]?.[0] ?? Infinity;
        this.liqs = h.filter(x => x[0] < first).concat(this.liqs); this.needCalc = true; this.invalidate(true);
      }).catch(() => { /* nessuno storico */ });
    } else if (!this.needLiq && this.liqUnsub) { this.liqUnsub(); this.liqUnsub = null; this.liqs = []; }
  }

  async ensureTrades() {
    if (!this.sym || this.tradesLoading || !this.bars.length || this.tf < 0) return;
    const now = Date.now(), floor = now - 6 * 3600_000 + 60_000;
    const vis = this.bars[clamp(this.from - 2, 0, this.bars.length - 1)].t;
    const want = Math.max(floor, vis);
    if (this.tradesFrom !== null && want >= this.tradesFrom - 30_000) return;
    const end = this.tradesFrom ?? now;
    if (end - want < 30_000) return;
    this.tradesLoading = true;
    const id = this.loadId;
    try {
      const tr = await api.trades(this.sym.key, want, end);
      if (id !== this.loadId) return;
      const old = this.trades;
      this.trades = this.tradesFrom === null ? tr.concat(old).sort((a, b) => a[0] - b[0]) : tr.filter(x => x[0] < end).concat(old);
      this.tradesFrom = want;
      this.fpCache.clear(); this.invalidate(true);
    } catch { /* riprova al prossimo pan */ } finally { this.tradesLoading = false; }
  }

  async loadMore() {
    if (this.tf < 0) return;
    if (this.loadingMore || this.exhausted || !this.sym || !this.bars.length || this.replay) return;
    this.loadingMore = true;
    const id = this.loadId;
    try {
      const older = await api.bars(this.sym.key, this.tf, HISTORY, this.bars[0].t - 1);
      if (id !== this.loadId) return;
      const first = this.bars[0].t, add = older.filter(b => b.t < first);
      if (!add.length) this.exhausted = true;
      else { this.bars = add.concat(this.bars); this.ha = null; this.invalidate(true); }
    } catch { this.exhausted = true; } finally { this.loadingMore = false; }
  }

  private bucketBar(t: number): Bar | null {
    const n = this.bars.length, last = this.bars[n - 1];
    if (!last) return null;
    if (t < last.t) {
      const i = lowerBound(this.bars, t + 1) - 1;
      return i >= 0 && t < this.bars[i].t + this.tfMs ? this.bars[i] : null;
    }
    if (t < last.t + this.tfMs) return last;
    return null;
  }
  private newBarTime(t: number) {
    const last = this.bars[this.bars.length - 1];
    if (!last) return Math.floor(t / this.tfMs) * this.tfMs;
    if (this.tf >= 86400) return last.t + Math.floor((t - last.t) / this.tfMs) * this.tfMs;
    return Math.floor(t / this.tfMs) * this.tfMs;
  }
  private applyPrice(t: number, p: number): Bar | null {
    if (!isFinite(p) || !this.bars.length) return null;
    let b = this.bucketBar(t);
    if (!b) {
      const last = this.bars[this.bars.length - 1];
      if (t < last.t) return null;
      b = { t: this.newBarTime(t), o: p, h: p, l: p, c: p, v: 0 };
      if (this.sym && !this.priceFromTrades && this.sym.flow.length) { b.fv = 0; b.fbv = 0; }
      if (this.priceFromTrades) b.bv = 0;
      this.bars.push(b); this.ha = null;
      return b;
    }
    if (b === this.bars[this.bars.length - 1]) { b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p; }
    return b;
  }

  onQuote(t: number, bid: number, ask: number) {
    if (this.replay) return;
    this.bid = bid; this.ask = ask;
    if (this.builder) {
      if (!this.sym?.trades) { const m = (bid + ask) / 2; const nb = this.builder.push(t, m, 1, 0); this.afterAgg(nb); }
      else this.invalidate();
      return;
    }
    if (!this.priceFromTrades) {
      const b = this.applyPrice(t, bid);
      if (b) b.v += 1;
      this.needCalc = true; this.invalidate();
    } else this.invalidate();
  }

  onTrade(t: number, p: number, q: number, side: number) {
    if (this.replay) return;
    const tr: Trade = [t, p, q, side];
    const n = this.trades.length;
    if (!n || this.trades[n - 1][0] <= t) this.trades.push(tr);
    if (this.trades.length > 400_000) this.trades.splice(0, 100_000);
    if (this.builder) { const nb = this.builder.push(t, p, q, side); this.afterAgg(nb); return; }
    if (this.tradesFrom === null && this.needTrades) this.ensureTrades();
    let b: Bar | null;
    if (this.priceFromTrades) {
      b = this.applyPrice(t, p);
      if (b) { b.v += q; b.bv = (b.bv || 0) + (side > 0 ? q : 0); }
    } else {
      b = this.bucketBar(t);
      if (b) { b.fv = (b.fv || 0) + q; b.fbv = (b.fbv || 0) + (side > 0 ? q : 0); }
    }
    if (b) this.fpCache.delete(b.t);
    this.needCalc = true; this.invalidate();
  }

  private afterAgg(newBar: boolean) {
    const last = this.bars[this.bars.length - 1];
    if (last) this.fpCache.delete(last.t);
    if (newBar) {
      if (this.bars.length > 2) this.fpCache.delete(this.bars[this.bars.length - 2].t);
      if (this.bars.length % 50 === 0) this.aggMs = medianSpan(this.bars as ABar[]);
      this.ha = null;
    }
    this.needCalc = true; this.invalidate();
  }

  onBook(b: BookSnap) {
    if (this.replay) return;
    this.book = b;
    if (this.needBook) {
      this.bookSnaps.push(b);
      if (this.bookSnaps.length > 6000) this.bookSnaps.splice(0, 1000);
      this.invalidate();
    }
  }

  // ------------------------------------------------------------- indicatori
  addIndicator(id: string, inputs?: Record<string, any>, st?: Partial<IndState>, notify = true): string | null {
    const def = INDICATORS.find(d => d.id === id);
    if (!def) return null;
    // preset salvato dall'utente ("Salva come predefinito"), usato quando l'indicatore viene aggiunto da zero
    if (!inputs && !st) { const pr = loadPreset(id); if (pr) { inputs = pr.inputs; st = { style: pr.style }; } }
    const inp: Record<string, any> = {};
    def.inputs.forEach(i => { inp[i.key] = inputs?.[i.key] ?? i.def; });
    if (def.inputs.some(i => i.key === 'color') && !inputs?.color) {
      const used = this.inds.filter(x => x.def.pane === 'main').length;
      inp.color = this.theme.palette[used % this.theme.palette.length];
    }
    const u = st?.uid || uid();
    let pane = st?.pane || 'main';
    if (def.pane === 'sub') {
      pane = st?.pane && st.pane !== 'main' ? st.pane : 'p_' + u;
      if (!this.panes.find(p => p.id === pane)) this.panes.push({ id: pane, ratio: 0.22, top: 0, height: 0, min: 0, max: 1, auto: true, log: false });
    }
    this.inds.push({ uid: u, def, inputs: inp, pane, hidden: !!st?.hidden, style: JSON.parse(JSON.stringify(st?.style || {})) });
    this.needCalc = true; this.syncNeeds(); this.invalidate(true);
    if (notify) { this.opts.onChange(); this.opts.onIndAdded?.(this, id); }
    return u;
  }
  removeIndicator(u: string) {
    const ind = this.inds.find(i => i.uid === u); if (!ind) return;
    this.inds = this.inds.filter(i => i !== ind);
    if (ind.pane !== 'main' && !this.inds.some(i => i.pane === ind.pane)) {
      this.panes = this.panes.filter(p => p.id !== ind.pane);
      this.subLegends.get(ind.pane)?.remove(); this.subLegends.delete(ind.pane);
    }
    this.syncNeeds(); this.invalidate(true); this.opts.onChange();
    this.opts.onIndRemoved?.(this, { id: ind.def.id, inputs: { ...ind.inputs }, sub: ind.pane !== 'main' });
  }
  updateIndicator(u: string, inputs: Record<string, any>) {
    const ind = this.inds.find(i => i.uid === u); if (!ind) return;
    ind.inputs = { ...ind.inputs, ...inputs }; this.needCalc = true; this.invalidate(true); this.opts.onChange();
  }
  setIndStyle(u: string, patch: Partial<IndStyle>) {
    const ind = this.inds.find(i => i.uid === u); if (!ind) return;
    ind.style = { ...ind.style, ...patch }; this.syncNeeds(); this.invalidate(true); this.opts.onChange();
  }
  setPlotStyle(u: string, key: string, patch: Record<string, any>) {
    const ind = this.inds.find(i => i.uid === u); if (!ind) return;
    const pl = { ...(ind.style.plots || {}) }; pl[key] = { ...(pl[key] || {}), ...patch };
    ind.style = { ...ind.style, plots: pl }; this.invalidate(true); this.opts.onChange();
  }
  /** Visibile: non nascosto e non escluso sul timeframe corrente. */
  vis(ind: IndInst) {
    if (ind.hidden) return false;
    const tfs = ind.style?.tfs; if (!tfs?.length) return true;
    const gr = TF_GROUPS.find(g => g.test(this.tf)); return !gr || !tfs.includes(gr.k);
  }
  tablePos(ind: IndInst) { return ind.style?.table ?? ind.def.tableDefault ?? 'off'; }
  toggleIndicator(u: string) {
    const ind = this.inds.find(i => i.uid === u); if (!ind) return;
    ind.hidden = !ind.hidden; this.syncNeeds(); this.invalidate(true); this.opts.onChange();
  }

  private calc(force = false) {
    const now = performance.now();
    if (!this.needCalc && !force) return;
    if (!force && now - this.lastCalc < 120) { setTimeout(() => this.invalidate(), 130); return; }
    this.lastCalc = now; this.needCalc = false;
    for (const ind of this.inds) {
      if (!this.vis(ind)) continue;
      try { ind.out = ind.def.compute({ bars: this.bars, inp: ind.inputs, tfMs: this.tfMs, theme: this.theme, chart: this }); autoBands(ind.out, this.theme); }
      catch (e) { console.error(ind.def.id, e); ind.out = undefined; }
    }
  }

  // --------------------------------------------------------- coordinate
  xi(i: number) { return this.plotW - (this.bars.length - 1 - i + this.ro) * this.bs - this.bs / 2; }
  ix(x: number) { return this.bars.length - 1 + this.ro - (this.plotW - x - this.bs / 2) / this.bs; }
  idxT(t: number): number {
    const b = this.bars, n = b.length; if (!n) return 0;
    if (t <= b[0].t) return (t - b[0].t) / this.tfMs;
    if (t >= b[n - 1].t) return n - 1 + (t - b[n - 1].t) / this.tfMs;
    const k = lowerBound(b, t);
    if (b[k].t === t) return k;
    return k - 1 + (t - b[k - 1].t) / (b[k].t - b[k - 1].t);
  }
  tIdx(i: number): number {
    const b = this.bars, n = b.length; if (!n) return 0;
    if (i <= 0) return b[0].t + i * this.tfMs;
    if (i >= n - 1) return b[n - 1].t + (i - (n - 1)) * this.tfMs;
    const k = Math.floor(i); return b[k].t + (i - k) * (b[k + 1].t - b[k].t);
  }
  xt(t: number) { return this.xi(this.idxT(t)); }
  private val(p: Pane, v: number) { return p.log ? Math.log(Math.max(v, 1e-12)) : v; }
  py(p: Pane, v: number) {
    const a = this.val(p, p.min), b = this.val(p, p.max);
    return p.top + (1 - (this.val(p, v) - a) / (b - a || 1)) * p.height;
  }
  yp(p: Pane, y: number) {
    const a = this.val(p, p.min), b = this.val(p, p.max), v = a + (1 - (y - p.top) / p.height) * (b - a);
    return p.log ? Math.exp(v) : v;
  }
  ym(v: number) { return this.py(this.main, v); }
  my(y: number) { return this.yp(this.main, y); }
  paneAt(y: number) { return this.panes.findIndex(p => y >= p.top && y < p.top + p.height); }

  // ------------------------------------------------------------ layout
  resize() {
    const r = this.el.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.w = Math.max(50, Math.floor(r.width)); this.h = Math.max(50, Math.floor(r.height));
    for (const c of [this.canvas, this.over]) {
      c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr);
      c.style.width = this.w + 'px'; c.style.height = this.h + 'px';
    }
    this.g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); this.o.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.invalidate(true);
  }
  private layout() {
    this.plotW = this.w - AXIS_W;
    const avail = this.h - TIME_H, total = this.panes.reduce((s, p) => s + p.ratio, 0);
    let y = 0;
    this.panes.forEach((p, i) => {
      p.top = y; p.height = Math.round((p.ratio / total) * avail) - (i < this.panes.length - 1 ? 1 : 0);
      y += p.height + 1;
    });
    const n = this.bars.length;
    this.ro = clamp(this.ro, -(n - 3), this.plotW / this.bs - 3);
    this.from = clamp(Math.floor(this.ix(0)), 0, Math.max(0, n - 1));
    this.to = clamp(Math.ceil(this.ix(this.plotW)), 0, Math.max(0, n - 1));
  }

  private autoscale() {
    const n = this.bars.length; if (!n) return;
    const m = this.main;
    if (m.auto) {
      let lo = Infinity, hi = -Infinity;
      const src = this.type === 'heikin' ? this.heikin() : this.bars;
      for (let i = this.from; i <= this.to; i++) {
        const b = src[i];
        if (this.type === 'line' || this.type === 'area') { lo = Math.min(lo, b.c); hi = Math.max(hi, b.c); }
        else { lo = Math.min(lo, b.l); hi = Math.max(hi, b.h); }
      }
      for (const ind of this.inds) {
        if (ind.pane !== 'main' || !this.vis(ind) || !ind.out || this.type === 'footprint') continue;
        const r = ind.def.scaleRange?.(ind.out, this.from, this.to);
        if (r) { lo = Math.min(lo, r[0]); hi = Math.max(hi, r[1]); }
        for (const pl of ind.out.plots) {
          if (pl.scale === false || ind.style.plots?.[pl.key]?.hide) continue;
          const s = ind.out.s[pl.key]; if (!s) continue;
          for (let i = this.from; i <= this.to; i++) { const v = s[i]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
        }
      }
      if (!isFinite(lo)) { lo = this.bars[n - 1].l; hi = this.bars[n - 1].h; }
      if (hi - lo < (this.sym?.tick || 0.01) * 4) { const c = (hi + lo) / 2, d = (this.sym?.tick || 0.01) * 4; lo = c - d; hi = c + d; }
      const pad = (hi - lo) * 0.09;
      m.min = lo - pad; m.max = hi + pad;
      if (m.log && m.min <= 0) m.log = false;
    }
    for (const p of this.panes.slice(1)) {
      if (!p.auto) continue;
      let lo = Infinity, hi = -Infinity, fixed: [number, number] | undefined;
      for (const ind of this.inds) {
        if (ind.pane !== p.id || !this.vis(ind) || !ind.out) continue;
        if (ind.out.range) fixed = ind.out.range;
        for (const pl of ind.out.plots) {
          if (pl.scale === false || ind.style.plots?.[pl.key]?.hide) continue;
          const s = ind.out.s[pl.key]; if (!s) continue;
          for (let i = this.from; i <= this.to; i++) { const v = s[i]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
          const kd = ind.style.plots?.[pl.key]?.kind || pl.kind;
          if (kd === 'hist' || kd === 'area') { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
        }
      }
      if (fixed) { lo = Math.min(fixed[0], isFinite(lo) ? lo : fixed[0]); hi = Math.max(fixed[1], isFinite(hi) ? hi : fixed[1]); }
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (hi === lo) { hi += 1; lo -= 1; }
      const pad = fixed ? 0.02 * (hi - lo) : 0.1 * (hi - lo);
      p.min = lo - pad; p.max = hi + pad;
    }
  }

  heikin(): Bar[] {
    if (this.ha && this.ha.length === this.bars.length) {
      const i = this.bars.length - 1; if (i >= 0) this.ha[i] = this.haBar(i, this.ha[i - 1]);
      return this.ha;
    }
    const out: Bar[] = [];
    for (let i = 0; i < this.bars.length; i++) out.push(this.haBar(i, out[i - 1]));
    this.ha = out; return out;
  }
  private haBar(i: number, prev?: Bar): Bar {
    const b = this.bars[i], c = (b.o + b.h + b.l + b.c) / 4, o = prev ? (prev.o + prev.c) / 2 : (b.o + b.c) / 2;
    return { ...b, o, c, h: Math.max(b.h, o, c), l: Math.min(b.l, o, c) };
  }

  // ------------------------------------------------------------ footprint
  autoRow(): number {
    if (this.rowSize > 0) return this.rowSize;
    const tick = this.sym?.tick || 0.01, m = this.main;
    const raw = ((m.max - m.min) / Math.max(1, m.height)) * 14;
    const nice = niceStep(raw, 1);
    return Math.max(tick, Math.round(nice / tick) * tick);
  }
  footprint(i: number, row: number): FP | null {
    const b = this.bars[i]; if (!b) return null;
    const c = this.fpCache.get(b.t);
    if (c && (c as any).row === row && i !== this.bars.length - 1) return c;
    if (!this.trades.length || (this.tradesFrom !== null && b.t < this.tradesFrom - this.tfMs)) return null;
    let k = this.lbTrade(b.t); const end = Math.min(this.barEnd(i), this.replayT ?? Infinity);
    const rows = new Map<number, [number, number]>(); let n = 0, v = 0, d = 0;
    for (; k < this.trades.length && this.trades[k][0] < end; k++) {
      const [, p, q, s] = this.trades[k]; const r = Math.floor(p / row + 1e-7);
      let e = rows.get(r); if (!e) { e = [0, 0]; rows.set(r, e); }
      if (s > 0) e[1] += q; else e[0] += q; n++; v += q; d += s > 0 ? q : -q;
    }
    if (!n) return null;
    let max = 0, poc = 0;
    rows.forEach((e, r) => { const t = e[0] + e[1]; if (t > max) { max = t; poc = r; } });
    const fp = { rows, max, poc, n, vol: v, delta: d, row } as any;
    this.fpCache.set(b.t, fp);
    return fp;
  }
  lbTrade(t: number) {
    let lo = 0, hi = this.trades.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.trades[m][0] < t) lo = m + 1; else hi = m; }
    return lo;
  }

  /** Volume profile tra due indici di barra (usa i trade se presenti). */
  profile(i0: number, i1: number, rowOverride = 0) {
    if (i1 < i0 || !this.bars.length) return null;
    const row = rowOverride || this.autoRow();
    const rows = new Map<number, { v: number; b: number }>();
    const t0 = this.bars[i0].t, t1 = Math.min(this.barEnd(i1), this.replayT ?? Infinity);
    const useTr = this.trades.length > 0 && this.tradesFrom !== null && this.tradesFrom <= t0 + this.tfMs;
    if (useTr) {
      for (let k = this.lbTrade(t0); k < this.trades.length && this.trades[k][0] < t1; k++) {
        const [, p, q, s] = this.trades[k]; const r = Math.floor(p / row + 1e-7);
        const e = rows.get(r) || { v: 0, b: 0 }; e.v += q; if (s > 0) e.b += q; rows.set(r, e);
      }
    } else {
      for (let i = i0; i <= i1; i++) {
        const b = this.bars[i], v = vol(b); if (!v) continue;
        const bvRatio = (b.fbv ?? b.bv) !== undefined ? ((b.fbv ?? b.bv)! / v) : 0.5;
        const r0 = Math.floor(b.l / row + 1e-7), r1 = Math.floor(b.h / row + 1e-7), k = r1 - r0 + 1;
        for (let r = r0; r <= r1; r++) { const e = rows.get(r) || { v: 0, b: 0 }; e.v += v / k; e.b += (v / k) * bvRatio; rows.set(r, e); }
      }
    }
    if (!rows.size) return null;
    const list = [...rows.entries()].map(([r, e]) => ({ r, p: (r + 0.5) * row, v: e.v, b: e.b })).sort((a, b) => a.r - b.r);
    let tot = 0, pi = 0; list.forEach((x, i) => { tot += x.v; if (x.v > list[pi].v) pi = i; });
    let lo = pi, hi = pi, acc = list[pi].v;
    while (acc < tot * 0.7 && (lo > 0 || hi < list.length - 1)) {
      const a = lo > 0 ? list[lo - 1].v : -1, b = hi < list.length - 1 ? list[hi + 1].v : -1;
      if (a >= b) { lo--; acc += a; } else { hi++; acc += b; }
    }
    return { rows: list, step: row, poc: list[pi].p, vah: list[hi].p, val: list[lo].p, total: tot };
  }

  // -------------------------------------------------------------- render
  invalidate(calc = false) {
    if (calc) this.needCalc = true;
    this.dirty = true;
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }

  render() {
    if (!this.dirty || !this.w) return;
    this.dirty = false;
    const g = this.g, th = this.theme;
    this.layout();
    this.calc(!this.lastCalc);
    this.autoscale();
    g.fillStyle = th.bg; g.fillRect(0, 0, this.w, this.h);
    if (!this.bars.length) { this.renderOverlay(); this.renderLegend(); return; }
    if (this.from < 30 && !this.loadingMore && !this.exhausted) this.loadMore();
    if (this.needTrades && !this.tradesLoading) this.ensureTrades();

    const tticks = this.timeTicks();
    for (const p of this.panes) {
      g.save(); g.beginPath(); g.rect(0, p.top, this.plotW, p.height); g.clip();
      this.grid(p, tticks);
      if (p.id === 'main') this.renderMain(); else this.renderSub(p);
      this.renderTables(p);
      g.restore();
    }
    g.fillStyle = th.border;
    for (const p of this.panes.slice(1)) g.fillRect(0, p.top - 1, this.w, 1);
    g.fillRect(this.plotW, 0, 1, this.h - TIME_H);
    g.fillRect(0, this.h - TIME_H, this.w, 1);
    for (const p of this.panes) this.priceAxis(p);
    this.timeAxis(tticks);
    this.renderOverlay();
    this.renderLegend();
  }

  private grid(p: Pane, tticks: { i: number; label: string; major: boolean }[]) {
    const g = this.g; g.strokeStyle = this.theme.grid; g.lineWidth = 1;
    g.beginPath();
    for (const v of this.priceTicks(p)) { const y = Math.round(this.py(p, v)) + 0.5; g.moveTo(0, y); g.lineTo(this.plotW, y); }
    for (const t of tticks) { const x = Math.round(this.xi(t.i)) + 0.5; g.moveTo(x, p.top); g.lineTo(x, p.top + p.height); }
    g.stroke();
  }

  priceTicks(p: Pane): number[] {
    const step = niceStep(p.max - p.min, Math.max(2, p.height / 46));
    const out: number[] = [];
    for (let v = Math.ceil(p.min / step) * step; v <= p.max; v += step) out.push(+v.toFixed(10));
    return out;
  }

  timeTicks() {
    const out: { i: number; label: string; major: boolean }[] = [];
    if (!this.bars.length) return out;
    const minPx = 86, tf = this.tf < 0 ? Math.max(1, Math.round(this.aggMs / 1000)) : this.tf;
    let step = STEPS.find(s => s >= tf && (s / tf) * this.bs >= minPx) || STEPS[STEPS.length - 1];
    if (step < tf) step = tf;
    let prevKey = NaN, lastX = -1e9;
    for (let i = Math.max(0, this.from - 1); i <= this.to; i++) {
      const t = this.bars[i].t, lt = t + tzOffsetMs(t);
      let key: number;
      if (step >= 2592000) { const d = new Date(lt); key = d.getUTCFullYear() * 12 + d.getUTCMonth(); if (step >= 31536000) key = d.getUTCFullYear(); else if (step >= 7776000) key = Math.floor(key / 3); }
      else if (step === 604800) key = Math.floor((lt / 1000 - 345600) / 604800);
      else key = Math.floor(lt / 1000 / step);
      if (key !== prevKey) {
        const x = this.xi(i);
        if (!isNaN(prevKey) && x - lastX >= minPx * 0.7) {
          const dayStart = Math.floor(lt / 86400000) !== Math.floor((this.bars[i - 1]?.t + tzOffsetMs(t)) / 86400000);
          out.push({ i, label: timeLabel(t, step), major: dayStart && step < 86400 });
          lastX = x;
        }
        prevKey = key;
      }
    }
    return out;
  }

  private renderMain() {
    const g = this.g, th = this.theme, m = this.main;
    // watermark
    if (this.sym && th.watermark) {
      g.save(); g.fillStyle = hexA(th.text3, 0.07); g.font = `600 ${Math.min(64, this.plotW / 10)}px Inter, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(`${this.sym.name} · ${tfLabel(this.tf)}`, this.plotW / 2, m.top + m.height / 2);
      g.restore();
    }
    const ctx = this.drawCtx(m);
    for (const ind of this.inds) if (ind.pane === 'main' && this.vis(ind) && ind.out && ind.def.draw && ind.def.drawBehind) this.withAlpha(ind, () => ind.def.draw!(ctx, ind.out!, ind.inputs));
    this.renderSeries();
    for (const ind of this.inds) if (ind.pane === 'main' && this.vis(ind) && ind.out) {
      this.renderPlots(m, ind.out, ind.style);
      if (ind.def.draw && !ind.def.drawBehind) this.withAlpha(ind, () => ind.def.draw!(ctx, ind.out!, ind.inputs));
    }
    if (this.bt) this.renderBacktest();
    for (const d of this.drawings) D.render(g, d, this, d === this.selected);
    if (this.pending) D.render(g, this.pending, this, true);
    this.renderAlertLines();
    this.renderExtLines();
    this.renderPriceLines();
  }

  private renderExtLines() {
    const g = this.g, th = this.theme;
    // etichette a destra (prima dei pulsanti B/S del mirino): non coprono la legenda; quelle vicine si affiancano
    const placed: { y: number; x0: number }[] = [];
    const lines = [...this.ext].sort((a, b) => this.ym(a.price) - this.ym(b.price));
    for (const l of lines) {
      const y = Math.round(this.ym(l.price)) + 0.5;
      if (y < this.main.top - 2 || y > this.main.top + this.main.height + 2) continue;
      g.strokeStyle = l.color; g.lineWidth = 1; g.setLineDash(l.dashed ? [6, 4] : []);
      g.beginPath(); g.moveTo(0, y); g.lineTo(this.plotW, y); g.stroke(); g.setLineDash([]);
      g.font = '600 10.5px Inter, sans-serif'; const w = g.measureText(l.text).width + 14;
      const cw = l.cancel ? 18 : 0, bw = w + cw;
      let x1 = this.plotW - 56;
      for (const p of placed) if (Math.abs(p.y - y) < 19) x1 = Math.min(x1, p.x0 - 4);
      const x0 = Math.max(4, x1 - bw);
      placed.push({ y, x0 });
      g.fillStyle = th.bg; g.fillRect(x0, y - 9, bw, 18);
      g.fillStyle = hexA(l.color, 0.16); g.fillRect(x0, y - 9, bw, 18);
      g.strokeStyle = l.color; g.strokeRect(x0 + 0.5, y - 8.5, bw - 1, 17);
      g.fillStyle = l.color; g.fillRect(x0, y - 9, 3, 18);
      g.fillStyle = th.text; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(l.text, x0 + 8, y + 0.5);
      if (l.cancel) { g.fillStyle = hexA(l.color, 0.35); g.fillRect(x0 + w, y - 8, 1, 16); g.fillStyle = th.text2; g.textAlign = 'center'; g.fillText('✕', x0 + w + cw / 2, y + 0.5); }
      (l as any)._box = { x0, x1: x0 + bw, cx: x0 + w, y };
    }
  }

  private extAt(x: number, y: number): { line: ExtLine; part: 'cancel' | 'line' } | null {
    for (const l of this.ext) {
      const b = (l as any)._box; const ly = this.ym(l.price);
      if (Math.abs(ly - y) > 6) continue;
      if (b && l.cancel && x >= b.cx && x <= b.x1) return { line: l, part: 'cancel' };
      return { line: l, part: 'line' };
    }
    return null;
  }

  private renderBacktest() {
    const g = this.g, th = this.theme, list = this.bt!.trades, t0 = this.tIdx(this.from - 1), t1 = this.tIdx(this.to + 1);
    for (const tr of list) {
      if (tr.t1 < t0 || tr.t0 > t1) continue;
      const xa = this.xt(tr.t0), xb = this.xt(tr.t1), ya = this.ym(tr.p0), yb = this.ym(tr.p1), col = tr.pl >= 0 ? th.up : th.down;
      g.strokeStyle = hexA(col, 0.8); g.setLineDash([3, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(xa, ya); g.lineTo(xb, yb); g.stroke(); g.setLineDash([]);
      g.fillStyle = tr.side > 0 ? th.up : th.down; g.beginPath();
      if (tr.side > 0) { g.moveTo(xa, ya + 2); g.lineTo(xa - 5, ya + 10); g.lineTo(xa + 5, ya + 10); } else { g.moveTo(xa, ya - 2); g.lineTo(xa - 5, ya - 10); g.lineTo(xa + 5, ya - 10); }
      g.fill();
      g.fillStyle = col; g.beginPath(); g.arc(xb, yb, 3.5, 0, Math.PI * 2); g.fill();
      if (this.bs > 4) { g.font = '600 10px Inter, sans-serif'; g.textAlign = 'center'; g.textBaseline = tr.pl >= 0 ? 'bottom' : 'top'; g.fillText(`${tr.pl >= 0 ? '+' : ''}${fmtNum(tr.pl, 2)}`, xb, yb + (tr.pl >= 0 ? -6 : 6)); }
    }
  }

  drawCtx(p: Pane) {
    if (this.theme.mono && !this.monoG) this.monoG = monoContext(this.g);
    return {
      g: this.theme.mono ? this.monoG! : this.g, chart: this, theme: this.theme, x: (i: number) => this.xi(i), y: (v: number) => this.py(p, v),
      from: this.from, to: this.to, bs: this.bs, top: p.top, height: p.height, plotW: this.plotW,
    };
  }

  private renderSeries() {
    const g = this.g, th = this.theme, bs = this.bs, type = this.type;
    const src = type === 'heikin' ? this.heikin() : this.bars;
    if (type === 'line' || type === 'area') {
      g.beginPath();
      for (let i = this.from; i <= this.to; i++) { const x = this.xi(i), y = this.ym(src[i].c); i === this.from ? g.moveTo(x, y) : g.lineTo(x, y); }
      if (type === 'area') {
        const last = this.xi(this.to), first = this.xi(this.from), base = this.main.top + this.main.height;
        const path = new Path2D(); path.moveTo(first, base);
        for (let i = this.from; i <= this.to; i++) path.lineTo(this.xi(i), this.ym(src[i].c));
        path.lineTo(last, base); path.closePath();
        const grd = g.createLinearGradient(0, this.main.top, 0, base);
        grd.addColorStop(0, hexA(th.accent, 0.28)); grd.addColorStop(1, hexA(th.accent, 0.01));
        g.fillStyle = grd; g.fill(path);
      }
      g.strokeStyle = th.accent; g.lineWidth = 1.75; g.stroke();
      return;
    }
    const row = this.autoRow();
    const fpMode = type === 'footprint' && bs >= 46 && this.trades.length > 0;
    const bw = Math.max(1, Math.round(bs * (fpMode ? 0.9 : 0.72))), half = Math.floor(bw / 2);
    for (let i = this.from; i <= this.to; i++) {
      const b = src[i], x = Math.round(this.xi(i));
      if (fpMode) { const fp = this.footprint(i, row); if (fp) { this.renderFootprintBar(i, b, fp, row, x, bw); continue; } }
      let up = b.c >= b.o;
      if (type === 'footprint') { const d = delta(b); if (isFinite(d)) up = d >= 0; }
      const col = type === 'footprint' ? (up ? th.up : th.down) : up ? (th.candleUp || th.up) : (th.candleDown || th.down);
      const yo = this.ym(b.o), yc = this.ym(b.c), yh = this.ym(b.h), yl = this.ym(b.l);
      if (type === 'bars') {
        g.strokeStyle = col; g.lineWidth = Math.max(1, Math.min(2, bs / 6)); g.beginPath();
        g.moveTo(x + 0.5, yh); g.lineTo(x + 0.5, yl); g.moveTo(x - half, Math.round(yo) + 0.5); g.lineTo(x + 0.5, Math.round(yo) + 0.5);
        g.moveTo(x + 0.5, Math.round(yc) + 0.5); g.lineTo(x + half + 1, Math.round(yc) + 0.5); g.stroke();
        continue;
      }
      g.fillStyle = col;
      g.fillRect(x, Math.round(yh), 1, Math.max(1, Math.round(yl) - Math.round(yh)));
      const top = Math.round(Math.min(yo, yc)), hh = Math.max(1, Math.round(Math.abs(yc - yo)));
      if (bw <= 2) { g.fillRect(x, top, 1, hh); continue; }
      if (type === 'hollow' && up) {
        g.fillStyle = th.bg; g.fillRect(x - half, top, bw, hh);
        g.strokeStyle = col; g.lineWidth = 1; g.strokeRect(x - half + 0.5, top + 0.5, bw - 1, Math.max(0, hh - 1));
      } else g.fillRect(x - half, top, bw, hh);
    }
  }

  private renderFootprintBar(i: number, b: Bar, fp: FP, row: number, x: number, bw: number) {
    const g = this.g, th = this.theme, left = x - Math.floor(bw / 2), half = Math.floor((bw - 6) / 2);
    const ratio = 3, sample = this.ym(0) - this.ym(row), rh = Math.abs(sample);
    // corpo candela sottile a sinistra
    const up = b.c >= b.o, col = up ? th.up : th.down;
    g.fillStyle = col;
    g.fillRect(left + 1, Math.round(this.ym(b.h)), 1, Math.max(1, Math.round(this.ym(b.l) - this.ym(b.h))));
    g.fillRect(left, Math.round(Math.min(this.ym(b.o), this.ym(b.c))), 3, Math.max(1, Math.round(Math.abs(this.ym(b.o) - this.ym(b.c)))));
    const cx = left + 5, showTxt = rh >= 9 && half >= 20;
    g.font = `${Math.min(11, Math.floor(rh) - 1)}px "JetBrains Mono", Consolas, monospace`;
    g.textBaseline = 'middle';
    fp.rows.forEach((e, r) => {
      const yTop = this.ym((r + 1) * row), yBot = this.ym(r * row), hh = Math.max(1, yBot - yTop - (rh > 4 ? 1 : 0));
      const [sell, buy] = e;
      const below = fp.rows.get(r - 1), above = fp.rows.get(r + 1);
      const buyImb = below && buy >= ratio * Math.max(below[0], 1e-9) && buy > 0;
      const sellImb = above && sell >= ratio * Math.max(above[1], 1e-9) && sell > 0;
      g.fillStyle = hexA(th.down, 0.07 + 0.55 * (sell / fp.max)); g.fillRect(cx, yTop, half, hh);
      g.fillStyle = hexA(th.up, 0.07 + 0.55 * (buy / fp.max)); g.fillRect(cx + half + 1, yTop, half, hh);
      if (r === fp.poc) { g.strokeStyle = th.warn; g.lineWidth = 1; g.strokeRect(cx + 0.5, yTop + 0.5, half * 2, Math.max(0, hh - 1)); }
      if (showTxt) {
        g.textAlign = 'right'; g.fillStyle = sellImb ? th.down : th.text2; g.font = `${sellImb ? '700 ' : ''}${Math.min(11, Math.floor(rh) - 1)}px "JetBrains Mono", Consolas, monospace`;
        g.fillText(fmtVol(sell), cx + half - 3, yTop + hh / 2);
        g.textAlign = 'left'; g.fillStyle = buyImb ? th.up : th.text2; g.font = `${buyImb ? '700 ' : ''}${Math.min(11, Math.floor(rh) - 1)}px "JetBrains Mono", Consolas, monospace`;
        g.fillText(fmtVol(buy), cx + half + 4, yTop + hh / 2);
      }
    });
    void i;
  }

  private withAlpha(ind: IndInst, fn: () => void) {
    const op = ind.style?.opacity ?? 1;
    if (op >= 1) { fn(); return; }
    const g = this.g, prev = g.globalAlpha; g.globalAlpha = prev * op;
    try { fn(); } finally { g.globalAlpha = prev; }
  }

  renderPlots(p: Pane, out: Out, st: IndStyle = {}) {
    const g = this.g, prevA = g.globalAlpha;
    g.globalAlpha = prevA * (st.opacity ?? 1);
    const y = (v: number) => this.py(p, v);
    const DASH: Record<string, number[]> = { solid: [], dashed: [6, 4], dotted: [1.5, 3] };
    if (st.bands !== false) for (const bd of out.bands || []) {
      const y0 = clamp(y(bd.hi), p.top - 2, p.top + p.height + 2), y1 = clamp(y(bd.lo), p.top - 2, p.top + p.height + 2);
      g.fillStyle = this.col(bd.color); g.fillRect(0, Math.min(y0, y1), this.plotW, Math.abs(y1 - y0));
    }
    if (st.fills !== false) for (const f of out.fills || []) {
      const a = out.s[f.a], b = out.s[f.b]; if (!a || !b) continue;
      if (st.plots?.[f.a]?.hide && st.plots?.[f.b]?.hide) continue;
      const pa = g.globalAlpha; g.globalAlpha = Math.min(1, pa * (st.fillAlpha ?? 1));
      g.fillStyle = this.col(f.color);
      let i = this.from;
      while (i <= this.to) {
        while (i <= this.to && (!isFinite(a[i]) || !isFinite(b[i]))) i++;
        const s = i; while (i <= this.to && isFinite(a[i]) && isFinite(b[i])) i++;
        if (i - s < 2) continue;
        g.beginPath();
        for (let k = s; k < i; k++) { const xx = this.xi(k); k === s ? g.moveTo(xx, y(a[k])) : g.lineTo(xx, y(a[k])); }
        for (let k = i - 1; k >= s; k--) g.lineTo(this.xi(k), y(b[k]));
        g.closePath(); g.fill();
      }
      g.globalAlpha = pa;
    }
    if (st.levels !== false) for (const lv of out.levels || []) {
      g.strokeStyle = this.col(lv.color || hexA(this.theme.text3, 0.7)); g.setLineDash(lv.dash || [4, 4]); g.lineWidth = 1;
      const yy = Math.round(y(lv.v)) + 0.5; g.beginPath(); g.moveTo(0, yy); g.lineTo(this.plotW, yy); g.stroke(); g.setLineDash([]);
      if (lv.label) { g.font = '600 9.5px Inter, sans-serif'; g.fillStyle = this.col(lv.color || this.theme.text3); g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(lv.label, 4, yy - 2); }
    }
    for (const pl0 of out.plots) {
      const o = st.plots?.[pl0.key];
      if (o?.hide) continue;
      const pl = { ...pl0, color: o?.color || pl0.color, width: o?.width ?? pl0.width, kind: o?.kind || pl0.kind, dash: o?.dash ? DASH[o.dash] : pl0.dash };
      // con un colore scelto dall'utente i colori per barra di linee e punti lasciano il posto al suo colore
      if (o?.color && pl.kind !== 'hist') pl.colors = undefined;
      const s = out.s[pl.key]; if (!s) continue;
      g.lineWidth = pl.width || 1.5; g.strokeStyle = this.col(pl.color); g.fillStyle = this.col(pl.color);
      if (pl.dash) g.setLineDash(pl.dash);
      if (pl.kind === 'line' || pl.kind === 'step' || pl.kind === 'area') {
        if (pl.kind === 'area') {
          const base = pl.base ?? clamp(0, p.min, p.max);
          const yb = y(base);
          let lo = Infinity;
          for (let i = this.from; i <= this.to; i++) if (isFinite(s[i])) lo = Math.min(lo, y(s[i]));
          if (isFinite(lo)) {
            const grd = g.createLinearGradient(0, lo, 0, yb);
            grd.addColorStop(0, hexA(this.col(pl.color), 0.32)); grd.addColorStop(1, hexA(this.col(pl.color), 0.02));
            g.fillStyle = grd;
            let i = this.from;
            while (i <= this.to) {
              while (i <= this.to && !isFinite(s[i])) i++;
              const s0 = i; while (i <= this.to && isFinite(s[i])) i++;
              if (i - s0 < 2) continue;
              g.beginPath(); g.moveTo(this.xi(s0), yb);
              for (let k = s0; k < i; k++) g.lineTo(this.xi(k), y(s[k]));
              g.lineTo(this.xi(i - 1), yb); g.closePath(); g.fill();
            }
          }
        }
        g.beginPath(); let on = false, px = 0;
        for (let i = this.from; i <= this.to; i++) {
          const v = s[i]; if (!isFinite(v)) { on = false; continue; }
          const xx = this.xi(i), yy = y(v);
          if (pl.colors && pl.colors[i] && on) { g.stroke(); g.beginPath(); g.moveTo(px, y(s[i - 1])); g.strokeStyle = this.col(pl.colors[i]!); }
          if (!on) { g.moveTo(xx, yy); on = true; }
          else if (pl.kind === 'step') { g.lineTo(xx, y(s[i - 1])); g.lineTo(xx, yy); }
          else g.lineTo(xx, yy);
          px = xx;
        }
        g.stroke();
      } else if (pl.kind === 'hist') {
        const y0 = y(clamp(0, p.min, p.max)), w = Math.max(1, Math.round(this.bs * 0.7)), hw = Math.floor(w / 2);
        const th = this.theme;
        for (let i = this.from; i <= this.to; i++) {
          const v = s[i]; if (!isFinite(v)) continue;
          let c = o?.color ? pl.color : (pl.colors?.[i] || pl.color);
          if (st.hist4) { const pv = s[i - 1]; const rising = !isFinite(pv) || v >= pv; c = v >= 0 ? (rising ? th.up : hexA(th.up, 0.45)) : (rising ? hexA(th.down, 0.45) : th.down); }
          g.fillStyle = this.col(c);
          const yy = y(v); g.fillRect(Math.round(this.xi(i)) - hw, Math.min(yy, y0), w, Math.max(1, Math.abs(yy - y0)));
        }
      } else if (pl.kind === 'dots' || pl.kind === 'cross') {
        const r = Math.max(1.2, Math.min(3, this.bs / 4)) * Math.max(0.6, (pl.width || 1.5) / 1.5);
        for (let i = this.from; i <= this.to; i++) {
          const v = s[i]; if (!isFinite(v)) continue;
          g.fillStyle = this.col(o?.color ? pl.color : (pl.colors?.[i] || pl.color));
          if (pl.kind === 'cross') { const xx = this.xi(i), yy = y(v); g.fillRect(xx - r, yy - 0.6, r * 2, 1.2); g.fillRect(xx - 0.6, yy - r, 1.2, r * 2); }
          else { g.beginPath(); g.arc(this.xi(i), y(v), r, 0, Math.PI * 2); g.fill(); }
        }
      }
      g.setLineDash([]);
    }
    g.globalAlpha = prevA;
  }

  /** Tabelle degli indicatori negli angoli di ogni riquadro. */
  private renderTables(p: Pane) {
    const g = this.g, th = this.theme;
    const corners: Record<string, { ind: IndInst; spec: TableSpec }[]> = { tr: [], tl: [], br: [], bl: [] };
    for (const ind of this.inds) {
      if (ind.pane !== p.id || !this.vis(ind) || !ind.out) continue;
      const pos = this.tablePos(ind); if (pos === 'off') continue;
      let spec: TableSpec | null = null;
      try { spec = ind.def.table ? ind.def.table(ind.out, ind.inputs, this) : this.autoTable(ind); } catch (e) { console.error('tabella', ind.def.id, e); }
      if (spec && spec.rows.length) corners[pos].push({ ind, spec });
    }
    const legH = p.id === 'main' ? this.legend.offsetHeight : (this.subLegends.get(p.id)?.offsetHeight || 0);
    for (const [pos, list] of Object.entries(corners)) {
      if (!list.length) continue;
      const right = pos[1] === 'r', bottom = pos[0] === 'b';
      let yy = bottom ? p.top + p.height - 6 : p.top + 6 + (pos === 'tl' ? legH + 4 : 0);
      for (const { ind, spec } of list) {
        const sz = ind.style?.tableSize || 'm';
        const avail = bottom ? yy - p.top - 4 : p.top + p.height - yy - 4;
        if (avail < 24) break;
        const r = drawTable(g, spec, right ? this.plotW - 8 : 8, yy, right, bottom, sz, th, Math.min(560, this.plotW * 0.6), avail);
        yy += bottom ? -(r.h + 6) : r.h + 6;
      }
    }
  }

  /** Tabella generica: ultimo valore di ogni serie e variazione rispetto alla barra precedente. */
  autoTable(ind: IndInst): TableSpec | null {
    const out = ind.out!, n = this.bars.length; if (!n) return null;
    const i = this.hoverIndex(), dig = ind.pane === 'main' ? (this.sym?.digits ?? 2) : 2, th = this.theme;
    const rows = out.plots.filter(pl => pl.legend !== false && !ind.style.plots?.[pl.key]?.hide && out.s[pl.key]).map(pl => {
      const s = out.s[pl.key], v = s[i], pv = s[i - 1], d = v - pv;
      const pr = ind.style.prec ?? -1;
      const f = (x: number) => (pr >= 0 ? x.toLocaleString(LOCALE, { minimumFractionDigits: pr, maximumFractionDigits: pr }) : ind.pane === 'main' ? fmtPrice(x, dig) : fmtAxis(x));
      return [{ t: pl.label, c: this.col(ind.style.plots?.[pl.key]?.color || pl.colors?.[i] || pl.color) }, isFinite(v) ? f(v) : '—',
        isFinite(d) ? { t: (d >= 0 ? '+' : '') + f(d), c: d >= 0 ? th.up : th.down } : '—'];
    });
    return { title: ind.def.short || ind.def.name, color: this.col(out.plots[0]?.color || th.accent), rows };
  }

  private renderSub(p: Pane) {
    const ctx = this.drawCtx(p);
    for (const ind of this.inds) if (ind.pane === p.id && this.vis(ind) && ind.out) {
      if (ind.def.draw && ind.def.drawBehind) this.withAlpha(ind, () => ind.def.draw!(ctx, ind.out!, ind.inputs));
      this.renderPlots(p, ind.out, ind.style);
      if (ind.def.draw && !ind.def.drawBehind) this.withAlpha(ind, () => ind.def.draw!(ctx, ind.out!, ind.inputs));
    }
  }

  private renderAlertLines() {
    const g = this.g, th = this.theme;
    for (const a of this.alerts) {
      if (!a.active) continue;
      const y = Math.round(this.ym(a.price)) + 0.5;
      g.strokeStyle = hexA(th.warn, 0.85); g.setLineDash([6, 4]); g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, y); g.lineTo(this.plotW, y); g.stroke(); g.setLineDash([]);
      g.font = FONT; g.fillStyle = th.warn; g.textAlign = 'right'; g.textBaseline = 'bottom';
      g.fillText('🔔 ' + (a.msg || 'alert'), this.plotW - 6, y - 2);
    }
  }

  private renderPriceLines() {
    const g = this.g, th = this.theme, n = this.bars.length; if (!n) return;
    const last = this.bars[n - 1], up = last.c >= last.o;
    const y = Math.round(this.ym(last.c)) + 0.5;
    g.strokeStyle = up ? (th.candleUp || th.up) : (th.candleDown || th.down); g.setLineDash([2, 3]); g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y); g.lineTo(this.plotW, y); g.stroke();
    if (!this.priceFromTrades && isFinite(this.ask)) {
      const ya = Math.round(this.ym(this.ask)) + 0.5;
      g.strokeStyle = hexA(th.text3, 0.8); g.beginPath(); g.moveTo(0, ya); g.lineTo(this.plotW, ya); g.stroke();
    }
    g.setLineDash([]);
  }

  // --------------------------------------------------------------- assi
  private priceAxis(p: Pane) {
    const g = this.g, th = this.theme, x = this.plotW + 1, dig = p.id === 'main' ? (this.sym?.digits ?? 2) : 2;
    g.fillStyle = th.bg; g.fillRect(x, p.top, AXIS_W, p.height);
    g.font = MONO; g.fillStyle = th.text2; g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const v of this.priceTicks(p)) {
      const y = this.py(p, v); if (y < p.top + 6 || y > p.top + p.height - 6) continue;
      g.fillText(p.id === 'main' ? fmtPrice(v, dig) : fmtAxis(v), x + 8, y);
    }
    const labels: { y: number; txt: string; bg: string; fg: string; sub?: string }[] = [];
    if (p.id === 'main' && this.bars.length) {
      const last = this.bars[this.bars.length - 1], up = last.c >= last.o;
      let sub: string | undefined;
      if (this.builder) sub = this.builder.progress(last.c);
      else if (this.tf > 0 && this.tf <= 86400) {
        const left = Math.max(0, last.t + this.tfMs - Date.now());
        if (left < this.tfMs) { const s = Math.floor(left / 1000); sub = s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}` : `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }
      }
      const lc = up ? (th.candleUp || th.up) : (th.candleDown || th.down);
      labels.push({ y: this.ym(last.c), txt: fmtPrice(last.c, dig), bg: lc, fg: fgOn(lc), sub });
      for (const a of this.alerts) if (a.active) labels.push({ y: this.ym(a.price), txt: fmtPrice(a.price, dig), bg: th.warn, fg: '#111' });
      for (const d of this.drawings) if (d.type === 'hline' && !d.hidden) labels.push({ y: this.ym(d.pts[0].p), txt: fmtPrice(d.pts[0].p, dig), bg: d.color, fg: fgOn(d.color) });
      for (const l of this.ext) labels.push({ y: this.ym(l.price), txt: fmtPrice(l.price, dig), bg: l.color, fg: '#000' });
    }
    for (const ind of this.inds) {
      if (ind.pane !== p.id || !this.vis(ind) || !ind.out || ind.style.axis === false) continue;
      for (const pl of ind.out.plots) {
        const o = ind.style.plots?.[pl.key];
        if (pl.legend === false || pl.kind === 'dots' || o?.hide) continue;
        const s = ind.out.s[pl.key]; if (!s) continue;
        const v = s[this.bars.length - 1]; if (!isFinite(v)) continue;
        const bg = this.col(o?.color || pl.colors?.[this.bars.length - 1] || pl.color);
        labels.push({ y: this.py(p, v), txt: p.id === 'main' ? fmtPrice(v, dig) : fmtAxis(v), bg, fg: fgOn(bg) });
      }
    }
    labels.sort((a, b) => a.y - b.y);
    const H = 18;
    for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < H) labels[i].y = labels[i - 1].y + H;
    for (const l of labels) {
      if (l.y < p.top - 4 || l.y > p.top + p.height + 4) continue;
      const hh = l.sub ? 30 : H;
      g.fillStyle = l.bg; g.fillRect(x + 1, l.y - 9, AXIS_W - 2, hh);
      g.fillStyle = l.fg; g.font = MONO; g.fillText(l.txt, x + 7, l.y + 0.5);
      if (l.sub) { g.globalAlpha = 0.85; g.fillText(l.sub, x + 7, l.y + 13); g.globalAlpha = 1; }
    }
  }

  private timeAxis(ticks: { i: number; label: string; major: boolean }[]) {
    const g = this.g, th = this.theme, y = this.h - TIME_H;
    g.fillStyle = th.bg; g.fillRect(0, y + 1, this.w, TIME_H - 1);
    g.font = FONT; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const t of ticks) {
      const x = this.xi(t.i); if (x < 20 || x > this.plotW - 20) continue;
      g.fillStyle = t.major ? th.text : th.text2;
      g.font = t.major ? '600 11px Inter, sans-serif' : FONT;
      g.fillText(t.label, x, y + TIME_H / 2);
    }
  }

  // -------------------------------------------------------------- overlay
  renderOverlay() {
    const o = this.o, th = this.theme;
    o.clearRect(0, 0, this.w, this.h);
    if (!this.cross && this.ghost && this.bars.length) {
      const gx = Math.round(this.xt(this.ghost.t)) + 0.5;
      o.strokeStyle = hexA(th.cross, 0.7); o.setLineDash([2, 4]); o.lineWidth = 1; o.beginPath();
      if (gx >= 0 && gx <= this.plotW) { o.moveTo(gx, 0); o.lineTo(gx, this.h - TIME_H); }
      if (this.ghost.p !== null) { const gy = Math.round(this.ym(this.ghost.p)) + 0.5; o.moveTo(0, gy); o.lineTo(this.plotW, gy); }
      o.stroke(); o.setLineDash([]);
    }
    if (this.opts.onOverlay && this.bars.length) { o.save(); this.opts.onOverlay(this, o); o.restore(); }
    if (!this.cross || !this.bars.length) return;
    const { x, y, pane } = this.cross;
    const i = Math.round(this.ix(x)), cx = Math.round(this.xi(i)) + 0.5;
    o.strokeStyle = th.cross; o.setLineDash(th.crossDash || [4, 4]); o.lineWidth = 1;
    o.beginPath(); o.moveTo(cx, 0); o.lineTo(cx, this.h - TIME_H);
    if (pane >= 0 && x < this.plotW) { const yy = Math.round(y) + 0.5; o.moveTo(0, yy); o.lineTo(this.plotW, yy); }
    o.stroke(); o.setLineDash([]);
    // etichette
    o.font = MONO; o.textBaseline = 'middle';
    if (pane >= 0) {
      const p = this.panes[pane], v = this.yp(p, y);
      const txt = p.id === 'main' ? fmtPrice(v, this.sym?.digits ?? 2) : fmtAxis(v);
      o.fillStyle = th.crossLabel; o.fillRect(this.plotW + 1, y - 9, AXIS_W - 2, 18);
      o.fillStyle = th.crossLabelText; o.textAlign = 'left'; o.fillText(txt, this.plotW + 8, y + 0.5);
    }
    const t = this.tIdx(i), tl = fmtDateTime(t, this.tf);
    o.font = FONT; const tw = o.measureText(tl).width + 16;
    o.fillStyle = th.crossLabel; o.fillRect(clamp(cx - tw / 2, 0, this.w - tw), this.h - TIME_H + 2, tw, TIME_H - 4);
    o.fillStyle = th.crossLabelText; o.textAlign = 'center'; o.fillText(tl, clamp(cx, tw / 2, this.w - tw / 2), this.h - TIME_H / 2 + 0.5);
    // pulsanti di acquisto e vendita sul mirino, al bordo destro del grafico
    this.tradeBtns = [];
    if (pane === 0 && x < this.plotW && !this.tool && !this.mode && this.opts.trade?.enabled(this)) {
      const p = this.snapTick(this.my(y)), bw = 20, bh = 16, bx = this.plotW - 2 * bw - 6, by = Math.round(y - bh / 2);
      for (const [k, side] of [[0, 1], [1, -1]] as const) {
        const rx = bx + k * (bw + 2), hov = x >= rx && x <= rx + bw && Math.abs(y - (by + bh / 2)) <= bh / 2;
        const col = side > 0 ? th.up : th.down;
        o.fillStyle = hov ? col : hexA(col, 0.22); o.fillRect(rx, by, bw, bh);
        o.strokeStyle = col; o.lineWidth = 1; o.strokeRect(rx + 0.5, by + 0.5, bw - 1, bh - 1);
        o.fillStyle = hov ? fgOn(col) : col; o.font = '600 10px ' + MONO.split(' ').slice(1).join(' '); o.textAlign = 'center'; o.fillText(side > 0 ? 'B' : 'S', rx + bw / 2, by + bh / 2 + 0.5);
        this.tradeBtns.push({ x: rx, y: by, w: bw, h: bh, side, p });
        if (hov) {
          const txt = this.opts.trade.label(this, p, side); o.font = FONT; const tw = o.measureText(txt).width + 12;
          o.fillStyle = th.crossLabel; o.fillRect(bx - tw - 4, by, tw, bh); o.fillStyle = th.crossLabelText; o.textAlign = 'left'; o.fillText(txt, bx - tw + 2, by + bh / 2 + 0.5);
        }
      }
    }
    // righello rapido con Shift
    if (this.mode?.kind === 'measure') {
      const a = this.mode.a, bx = x, by = y;
      const pa = this.my(a.y), pb = this.my(by), dp = pb - pa, i0 = Math.round(this.ix(a.x)), i1 = Math.round(this.ix(bx));
      o.fillStyle = hexA(dp >= 0 ? th.up : th.down, 0.15); o.fillRect(Math.min(a.x, bx), Math.min(a.y, by), Math.abs(bx - a.x), Math.abs(by - a.y));
      const txt = `${dp >= 0 ? '+' : ''}${fmtNum(dp, this.sym?.digits ?? 2)} (${fmtNum((dp / pa) * 100, 2)}%)  ${i1 - i0} barre`;
      o.font = FONT; const w = o.measureText(txt).width + 14;
      o.fillStyle = dp >= 0 ? th.up : th.down; o.beginPath(); o.roundRect(bx - w / 2, by + (dp >= 0 ? -30 : 10), w, 20, 4); o.fill();
      o.fillStyle = fgOn(dp >= 0 ? th.up : th.down); o.textAlign = 'center'; o.fillText(txt, bx, by + (dp >= 0 ? -20 : 20));
    }
  }

  // --------------------------------------------------------------- legenda
  hoverIndex() {
    if (!this.bars.length) return -1;
    if (this.cross) return clamp(Math.round(this.ix(this.cross.x)), 0, this.bars.length - 1);
    return this.bars.length - 1;
  }

  legendHover = false;
  /** Mentre il mouse e' sulla legenda non la ridisegno, cosi' i clic non si perdono. */
  private freezeOnHover(e: HTMLElement) {
    e.addEventListener('mouseenter', () => { this.legendHover = true; });
    e.addEventListener('mouseleave', () => { this.legendHover = false; this.renderLegend(); });
  }

  renderLegend() {
    if (this.legendHover) return;
    const i = this.hoverIndex(), b = this.bars[i], dig = this.sym?.digits ?? 2, th = this.theme;
    const parts: string[] = [];
    if (this.sym) {
      const prev = this.bars[i - 1];
      const chg = b && prev ? b.c - prev.c : 0, col = chg >= 0 ? th.up : th.down;
      const d = b ? delta(b) : NaN;
      parts.push(`<div class="row"><span class="title">${this.sym.name} <span class="muted" style="font-weight:600;font-size:9.5px;letter-spacing:.1em;text-transform:uppercase">${this.sym.venue}</span><span class="tf">${tfLabel(this.tf)}</span></span>` +
        (b ? `<span class="ohlc num">O<b>${fmtPrice(b.o, dig)}</b> H<b>${fmtPrice(b.h, dig)}</b> L<b>${fmtPrice(b.l, dig)}</b> C<b style="color:${col}">${fmtPrice(b.c, dig)}</b> <span style="color:${col}">${chg >= 0 ? '+' : ''}${fmtNum(chg, dig)} (${fmtNum(prev ? (chg / prev.c) * 100 : 0, 2)}%)</span>` +
          ` Vol<b>${fmtVol(vol(b))}</b>${isFinite(d) ? ` Δ<b style="color:${d >= 0 ? th.up : th.down}">${fmtVol(d)}</b>` : ''}</span>` : '') + `</div>`);
    }
    for (const ind of this.inds.filter(x => x.pane === 'main')) parts.push(this.indRow(ind, i));
    parts.push(`<div class="row"><button class="leg-add" data-a="manage" title="Gestisci indicatori: accendi, spegni, togli, rimetti (Ctrl+I)">＋ Indicatori${this.inds.some(x => x.hidden) ? ` · ${this.inds.filter(x => x.hidden).length} nascosti` : ''}</button></div>`);
    this.legend.innerHTML = parts.join('');
    this.bindLegend(this.legend);
    // legende dei riquadri inferiori
    const seen = new Set<string>();
    for (const p of this.panes.slice(1)) {
      seen.add(p.id);
      let elx = this.subLegends.get(p.id);
      if (!elx) { elx = this.el.appendChild(el('div', { class: 'legend' })); this.freezeOnHover(elx); this.subLegends.set(p.id, elx); }
      elx.style.top = p.top + 4 + 'px';
      elx.innerHTML = this.inds.filter(x => x.pane === p.id).map(ind => this.indRow(ind, i)).join('');
      this.bindLegend(elx);
    }
    for (const [k, v] of this.subLegends) if (!seen.has(k)) { v.remove(); this.subLegends.delete(k); }
  }

  private indRow(ind: IndInst, i: number) {
    const pr = ind.style.prec ?? -1;
    const fmt = (v: number) => (pr >= 0 ? v.toLocaleString(LOCALE, { minimumFractionDigits: pr, maximumFractionDigits: pr }) : ind.pane === 'main' ? fmtPrice(v, this.sym?.digits ?? 2) : fmtAxis(v));
    const vals = ind.style.legendVals === false ? '' : (ind.out?.plots || []).filter(p => p.legend !== false && !ind.style.plots?.[p.key]?.hide).map(p => {
      const v = ind.out!.s[p.key]?.[i];
      const col = this.col(ind.style.plots?.[p.key]?.color || p.colors?.[i] || p.color);
      return `<span class="val" style="color:${col}">${isFinite(v as number) ? fmt(v as number) : '—'}</span>`;
    }).join(' ');
    const args = ind.def.inputs.filter(x => x.type === 'int' || x.type === 'float').slice(0, 3).map(x => ind.inputs[x.key]).join(' ');
    const dotCol = this.col(ind.style.plots?.[ind.out?.plots[0]?.key || '']?.color || ind.out?.plots[0]?.color || ind.inputs.color || this.theme.accent);
    const off = !this.vis(ind) && !ind.hidden ? ' <span class="muted" title="Nascosto su questo timeframe">· tf</span>' : '';
    const tbl = this.tablePos(ind) !== 'off';
    return `<div class="row ${ind.hidden || off ? 'hidden-ind' : ''}" data-uid="${ind.uid}"><span class="ind-dot" style="background:${dotCol}"></span><span class="ind-name">${ind.def.short || ind.def.name}${args ? ' ' + args : ''}${off}</span>${ind.hidden ? '' : vals}` +
      `<span class="acts"><button data-a="info" class="info" title="Come funziona e come si usa">i</button>${ind.def.panel ? '<button data-a="panel" title="Apri il pannello dedicato">▦</button>' : ''}<button data-a="table" class="${tbl ? 'on' : ''}" title="Tabella sul grafico">▤</button><button data-a="hide" title="Mostra o nascondi">◐</button><button data-a="set" title="Impostazioni">⚙</button><button data-a="del" title="Rimuovi">✕</button></span></div>`;
  }
  private bindLegend(root: HTMLElement) {
    root.querySelectorAll<HTMLElement>('.leg-add').forEach(btn => {
      btn.onclick = ev => { ev.stopPropagation(); const r = btn.getBoundingClientRect(); this.opts.onIndManager?.(this, r.left, r.bottom + 4); };
    });
    root.querySelectorAll<HTMLElement>('.row[data-uid] .ind-name').forEach(n => {
      n.title = 'Clic: mostra/nascondi · doppio clic: impostazioni';
      n.onclick = ev => { ev.stopPropagation(); this.toggleIndicator((n.closest('.row') as HTMLElement).dataset.uid!); this.legendHover = false; this.renderLegend(); this.legendHover = true; };
      n.ondblclick = ev => { ev.stopPropagation(); this.opts.onIndSettings(this, (n.closest('.row') as HTMLElement).dataset.uid!); };
    });
    root.querySelectorAll<HTMLElement>('.row[data-uid] button').forEach(btn => {
      btn.onclick = ev => {
        ev.stopPropagation();
        const u = (btn.closest('.row') as HTMLElement).dataset.uid!;
        const a = btn.dataset.a;
        this.legendHover = false;
        const ind = this.inds.find(x => x.uid === u);
        if (a === 'hide') this.toggleIndicator(u); else if (a === 'del') this.removeIndicator(u);
        else if (a === 'panel' && ind?.def.panel) this.opts.onIndPanel?.(this, ind.def.panel, u);
        else if (a === 'info') this.opts.onIndInfo?.(this, u);
        else if (a === 'table' && ind) this.setIndStyle(u, { table: this.tablePos(ind) === 'off' ? (ind.def.tableDefault && ind.def.tableDefault !== 'off' ? ind.def.tableDefault : 'tr') : 'off' });
        else this.opts.onIndSettings(this, u);
        this.renderLegend(); this.legendHover = true;
      };
    });
  }

  showMsg(txt: string, ms = 2500) {
    this.msgEl.textContent = txt; this.msgEl.style.display = 'block';
    clearTimeout((this.msgEl as any)._t); (this.msgEl as any)._t = setTimeout(() => { this.msgEl.style.display = 'none'; }, ms);
  }

  // -------------------------------------------------------------- input
  setTool(t: string | null) { this.tool = t; this.pending = null; this.over.style.cursor = t ? 'crosshair' : 'default'; this.invalidate(); }

  private ptAt(x: number, y: number, snap = true): Pt {
    let i = this.ix(x), p = this.my(y);
    const ri = Math.round(i);
    if (ri >= 0 && ri < this.bars.length) {
      i = ri;
      if (snap && this.opts.getMagnet()) {
        const b = this.bars[ri]; let best = p, bd = 14;
        for (const v of [b.o, b.h, b.l, b.c]) { const d = Math.abs(this.ym(v) - y); if (d < bd) { bd = d; best = v; } }
        p = best;
      }
    } else i = Math.round(i);
    return { t: this.tIdx(i), p };
  }

  private bindEvents() {
    const ov = this.over;
    ov.addEventListener('pointerdown', e => this.onDown(e));
    ov.addEventListener('pointermove', e => this.onMove(e));
    ov.addEventListener('pointerup', e => this.onUp(e));
    ov.addEventListener('pointerleave', () => { if (!this.mode) { this.cross = null; this.opts.onCross?.(this, null, null); this.renderOverlay(); this.renderLegend(); } });
    ov.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    ov.addEventListener('dblclick', e => this.onDbl(e));
    ov.addEventListener('contextmenu', e => { e.preventDefault(); this.onContext(e); });
  }

  private tradeBtns: { x: number; y: number; w: number; h: number; side: 1 | -1; p: number }[] = [];
  snapTick(p: number) { const tk = this.sym?.tick || 0; return tk > 0 ? +(Math.round(p / tk) * tk).toFixed(this.sym?.digits ?? 2) : p; }
  private local(e: MouseEvent) { const r = this.over.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  private onDown(e: PointerEvent) {
    this.opts.onActivate(this); this.el.focus({ preventScroll: true });
    if (e.button !== 0) return;
    const { x, y } = this.local(e);
    this.over.setPointerCapture(e.pointerId);
    // separatore dei riquadri
    for (let k = 1; k < this.panes.length; k++) {
      if (Math.abs(y - this.panes[k].top) < 4) { this.mode = { kind: 'resize', k, y0: y, r0: this.panes[k - 1].ratio, r1: this.panes[k].ratio, h0: this.panes[k - 1].height, h1: this.panes[k].height }; return; }
    }
    if (y > this.h - TIME_H) { this.mode = { kind: 'scaleX', x0: x, bs0: this.bs }; return; }
    const pi = this.paneAt(y);
    if (x > this.plotW) {
      if (pi < 0) return;
      const p = this.panes[pi];
      this.mode = { kind: 'scaleY', pi, y0: y, min0: p.min, max0: p.max };
      p.auto = false; return;
    }
    if (this.replay?.picking && pi === 0) { this.startReplayAt(this.tIdx(Math.round(this.ix(x)))); return; }
    if (pi === 0 && !this.tool && this.opts.trade?.enabled(this)) {
      const b = this.tradeBtns.find(r => x >= r.x && x <= r.x + r.w && y >= r.y - 2 && y <= r.y + r.h + 2);
      if (b) { this.opts.trade.place(this, b.p, b.side); return; }
      if (e.ctrlKey || e.metaKey) { this.opts.trade.place(this, this.snapTick(this.my(y)), e.shiftKey ? -1 : 1); return; }
    }
    if (e.altKey && pi === 0) { this.opts.onAlertCreate(this, this.my(y)); return; }
    if (e.shiftKey && !this.tool) { this.mode = { kind: 'measure', a: { x, y } }; return; }
    if (this.tool && pi === 0) {
      const pt = this.ptAt(x, y);
      const def = D.TOOLS.find(t => t.id === this.tool)!;
      if (!this.pending) {
        const d: Drawing = { id: uid(), type: def.id, pts: def.n === 1 ? D.initPts(def.id, pt, this) : [pt, { ...pt }], color: this.theme.accent, width: 1.5 };
        if (def.id === 'text') { const txt = prompt('Testo:', ''); if (!txt) { this.setTool(null); this.opts.onToolDone(); return; } d.text = txt; }
        if (def.n === 1) { this.drawings.push(d); this.selected = d; this.setTool(null); this.opts.onToolDone(); this.opts.onChange(); }
        else { this.pending = d; this.mode = { kind: 'drawNew' }; }
      }
      this.invalidate(); return;
    }
    // ordini, posizioni, stop e target
    if (pi === 0 && !this.tool) {
      const hit = this.extAt(x, y);
      if (hit?.part === 'cancel') { hit.line.cancel!(); return; }
      if (hit?.line.drag) { this.mode = { kind: 'dragExt', l: hit.line, p0: hit.line.price }; return; }
    }
    // alert esistenti
    if (pi === 0) {
      for (const a of this.alerts) if (a.active && Math.abs(this.ym(a.price) - y) < 5) { this.mode = { kind: 'dragAlert', a }; return; }
      // disegni
      const order = this.selected ? [this.selected, ...this.drawings.filter(d => d !== this.selected)] : [...this.drawings].reverse();
      for (const d of order) {
        const part = D.hit(d, this, x, y);
        if (part) {
          this.selected = d;
          if (!d.locked) this.mode = { kind: 'dragDrawing', d, part, orig: d.pts.map(p => ({ ...p })), from: this.ptAt(x, y, false) };
          this.invalidate(); return;
        }
      }
    }
    if (this.selected) { this.selected = null; this.invalidate(); }
    const p = this.panes[Math.max(0, pi)];
    this.mode = { kind: 'pan', x0: x, y0: y, ro0: this.ro, pi: Math.max(0, pi), min0: p.min, max0: p.max };
    this.over.style.cursor = 'grabbing';
  }

  private onMove(e: PointerEvent) {
    const { x, y } = this.local(e);
    const m = this.mode;
    this.cross = { x, y, pane: this.paneAt(y) };
    if (!m) {
      let cur = this.tool ? 'crosshair' : 'default';
      if (y > this.h - TIME_H) cur = 'ew-resize';
      else if (x > this.plotW) cur = 'ns-resize';
      else if (this.panes.slice(1).some(p => Math.abs(y - p.top) < 4)) cur = 'row-resize';
      else if (!this.tool && this.cross.pane === 0) {
        const hd = this.drawings.find(d => D.hit(d, this, x, y)) || null;
        const ha = this.alerts.some(a => a.active && Math.abs(this.ym(a.price) - y) < 5);
        const he = this.extAt(x, y);
        if (hd || ha) cur = 'pointer';
        if (he) cur = he.part === 'cancel' ? 'pointer' : he.line.drag ? 'ns-resize' : cur;
        if (this.replay?.picking) cur = 'col-resize';
        if (hd !== this.hoverDrawing) { this.hoverDrawing = hd; this.invalidate(); }
      }
      this.over.style.cursor = cur;
      if (this.pending) { this.pending.pts[this.pending.pts.length - 1] = this.ptAt(x, y); this.invalidate(); }
    } else if (m.kind === 'pan') {
      this.ro = m.ro0 + (x - m.x0) / this.bs;
      const p = this.panes[m.pi];
      if (!p.auto) { const dv = ((y - m.y0) / p.height) * (m.max0 - m.min0); p.min = m.min0 + dv; p.max = m.max0 + dv; }
      this.invalidate();
    } else if (m.kind === 'scaleX') {
      const k = Math.exp((x - m.x0) * 0.006); this.bs = clamp(m.bs0 * k, 0.5, 400); this.invalidate();
    } else if (m.kind === 'scaleY') {
      const p = this.panes[m.pi], k = Math.exp((y - m.y0) * 0.006), c = (m.max0 + m.min0) / 2, h = ((m.max0 - m.min0) / 2) * k;
      p.min = c - h; p.max = c + h; this.invalidate();
    } else if (m.kind === 'resize') {
      const tot = m.h0 + m.h1, dy = clamp(y - m.y0, -m.h0 + 30, m.h1 - 30), rs = m.r0 + m.r1;
      this.panes[m.k - 1].ratio = (rs * (m.h0 + dy)) / tot; this.panes[m.k].ratio = (rs * (m.h1 - dy)) / tot; this.invalidate();
    } else if (m.kind === 'drawNew' && this.pending) {
      this.pending.pts[this.pending.pts.length - 1] = this.ptAt(x, y); this.invalidate();
    } else if (m.kind === 'dragDrawing') {
      D.drag(m.d, m.part, m.orig, m.from, this.ptAt(x, y, m.part !== 'body')); this.invalidate();
    } else if (m.kind === 'dragAlert') {
      m.a.price = this.my(y); this.invalidate();
    } else if (m.kind === 'dragExt') {
      const tick = this.sym?.tick || 0.01; m.l.price = Math.round(this.my(y) / tick) * tick; this.invalidate();
    }
    if (!m || m.kind === 'pan') this.opts.onCross?.(this, this.tIdx(Math.round(this.ix(x))), this.paneAt(y) === 0 ? this.my(y) : null);
    this.renderOverlay(); this.renderLegend();
  }

  private onUp(e: PointerEvent) {
    const m = this.mode; this.mode = null;
    try { this.over.releasePointerCapture(e.pointerId); } catch { /* */ }
    this.over.style.cursor = this.tool ? 'crosshair' : 'default';
    if (!m) return;
    if (m.kind === 'drawNew' && this.pending) {
      const { x, y } = this.local(e);
      const a = this.pending.pts[0], moved = Math.abs(this.xt(a.t) - x) + Math.abs(this.ym(a.p) - y) > 6;
      if (moved) this.finishPending();
      else this.mode = null; // secondo clic per completare
    } else if (m.kind === 'dragDrawing' || m.kind === 'resize') { this.opts.onChange(); this.opts.onDrawingsChange?.(this); }
    else if (m.kind === 'dragAlert') this.opts.onAlertMove(m.a.id, m.a.price);
    else if (m.kind === 'dragExt') { if (m.l.price !== m.p0) m.l.drag!(m.l.price); }
    else if (m.kind === 'pan' && this.pending) { /* */ }
    this.renderOverlay();
  }

  finishPending() {
    if (!this.pending) return;
    this.drawings.push(this.pending); this.selected = this.pending; this.pending = null;
    this.setTool(null); this.opts.onToolDone(); this.opts.onChange(); this.opts.onDrawingsChange?.(this); this.invalidate();
  }

  // -------------------------------------------------------------- replay
  /** Prima fase: si sceglie col clic il punto da cui ripartire. */
  pickReplay() {
    if (!this.bars.length) return;
    if (this.tf < 0) { this.showMsg('Il replay funziona sulle barre a tempo: passa a un timeframe in minuti o secondi', 5000); return; }
    if (this.replay) this.stopReplay(false);
    this.replay = { all: [], sub: [], pos: 0, subPos: 0, playing: false, speed: 2, timer: 0, ui: this.replayUi(), picking: true };
    this.showMsg('Replay: clicca sul grafico il punto da cui ripartire', 5000);
    this.over.style.cursor = 'col-resize';
  }

  async startReplayAt(t: number) {
    const r = this.replay; if (!r || !this.sym) return;
    r.picking = false;
    r.all = this.bars.slice();
    let pos = lowerBound(r.all, t); if (pos >= r.all.length) pos = r.all.length - 1;
    r.pos = Math.max(1, pos);
    // barre da 1 minuto per far crescere la barra corrente durante la riproduzione
    if (this.tf > 60) {
      try {
        const span = Math.ceil((r.all[r.all.length - 1].t - r.all[r.pos].t) / 60000) + this.tf / 60 + 5;
        r.sub = (await api.bars(this.sym.key, 60, Math.min(20000, span), r.all[r.all.length - 1].t + this.tfMs)).filter(b => b.t >= r.all[r.pos].t);
      } catch { r.sub = []; }
    }
    r.subPos = 0;
    this.bars = r.all.slice(0, r.pos);
    this.trades = this.trades.filter(x => x[0] < r.all[r.pos].t);
    this.replayT = r.all[r.pos].t; this.ha = null; this.fpCache.clear(); this.ro = 8;
    this.updReplayUi(); this.needCalc = true; this.invalidate(true);
  }

  stepReplay() {
    const r = this.replay; if (!r || r.picking || r.pos >= r.all.length) { this.playReplay(false); return; }
    const target = r.all[r.pos];
    if (r.sub.length && r.subPos < r.sub.length && r.sub[r.subPos].t < target.t + this.tfMs) {
      const s = r.sub[r.subPos++];
      let last = this.bars[this.bars.length - 1];
      if (!last || last.t !== target.t) { last = { t: target.t, o: s.o, h: s.h, l: s.l, c: s.c, v: 0 }; if (target.fv !== undefined) { last.fv = 0; last.fbv = 0; } if (target.bv !== undefined) last.bv = 0; this.bars.push(last); }
      last.h = Math.max(last.h, s.h); last.l = Math.min(last.l, s.l); last.c = s.c; last.v += s.v;
      if (s.fv !== undefined) { last.fv = (last.fv || 0) + s.fv; last.fbv = (last.fbv || 0) + (s.fbv || 0); }
      if (s.bv !== undefined) last.bv = (last.bv || 0) + s.bv;
      this.replayT = s.t + 60_000;
      if (r.subPos >= r.sub.length || r.sub[r.subPos].t >= target.t + this.tfMs) { this.bars[this.bars.length - 1] = { ...target }; r.pos++; }
    } else {
      while (r.sub.length && r.subPos < r.sub.length && r.sub[r.subPos].t < target.t + this.tfMs) r.subPos++;
      if (this.bars[this.bars.length - 1]?.t === target.t) this.bars[this.bars.length - 1] = { ...target }; else this.bars.push({ ...target });
      r.pos++; this.replayT = target.t + this.tfMs;
    }
    this.ha = null; this.fpCache.delete(target.t); this.needCalc = true; this.invalidate(); this.updReplayUi();
  }

  playReplay(on = !this.replay?.playing) {
    const r = this.replay; if (!r) return;
    clearInterval(r.timer); r.playing = on && !r.picking && r.pos < r.all.length;
    if (r.playing) r.timer = setInterval(() => this.stepReplay(), 1000 / r.speed);
    this.updReplayUi();
  }

  stopReplay(reload = true) {
    const r = this.replay; if (!r) return;
    clearInterval(r.timer); r.ui.remove(); this.replay = null; this.replayT = null;
    if (reload) this.load();
  }

  private replayUi(): HTMLElement {
    const ui = el('div', { class: 'replay-bar' });
    this.el.append(ui); return ui;
  }
  private updReplayUi() {
    const r = this.replay; if (!r) return;
    const b = this.bars[this.bars.length - 1];
    const speeds = [1, 2, 5, 10, 30, 60];
    r.ui.replaceChildren(
      el('span', { class: 'rp-tag' }, 'REPLAY'),
      el('button', { class: 'tb-btn', title: 'Riproduci / pausa (Spazio)', onclick: () => this.playReplay() }, r.playing ? '❚❚' : '▶'),
      el('button', { class: 'tb-btn', title: 'Avanti di un passo (→)', onclick: () => { this.playReplay(false); this.stepReplay(); } }, '▸|'),
      el('select', { class: 'inp', title: 'Velocità (passi al secondo)', onchange: (e: any) => { r.speed = Number(e.target.value); if (r.playing) this.playReplay(true); } },
        ...speeds.map(v => el('option', { value: v, selected: v === r.speed }, `${v}×`))),
      el('span', { class: 'num muted' }, b ? fmtDateTime(this.replayT ?? b.t, 60) : ''),
      el('span', { class: 'num muted' }, r.all.length ? `${Math.max(0, r.all.length - r.pos)} barre rimaste` : 'scegli il punto di partenza'),
      el('button', { class: 'tb-btn', title: 'Nuovo punto di partenza', onclick: () => { clearInterval(r.timer); r.playing = false; r.picking = true; this.bars = r.all.length ? r.all.slice() : this.bars; this.replayT = null; this.invalidate(true); this.updReplayUi(); this.showMsg('Clicca il nuovo punto di partenza', 3000); } }, '⟲'),
      el('button', { class: 'tb-btn', title: 'Esci dal replay', onclick: () => this.stopReplay() }, 'Esci ✕'),
    );
  }

  /** Barre visibili nel grafico in CSV (per Excel e analisi esterne). */
  barsCsv(): string {
    const rows = ['time_utc,time_ms,open,high,low,close,volume,buy_volume,delta'];
    for (const b of this.bars) {
      const bv = b.fbv ?? b.bv, v = b.fv ?? b.v;
      rows.push(`${new Date(b.t).toISOString().replace('T', ' ').slice(0, 19)},${b.t},${b.o},${b.h},${b.l},${b.c},${v ?? ''},${bv ?? ''},${bv !== undefined ? 2 * bv - (v || 0) : ''}`);
    }
    return rows.join('\n') + '\n';
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const { x, y } = this.local(e);
    if (x > this.plotW) {
      const pi = this.paneAt(y); if (pi < 0) return;
      const p = this.panes[pi], k = Math.exp(e.deltaY * 0.0015), c = (p.max + p.min) / 2, h = ((p.max - p.min) / 2) * k;
      p.auto = false; p.min = c - h; p.max = c + h; this.invalidate(); return;
    }
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.ro += (e.shiftKey ? e.deltaY : e.deltaX) / this.bs * 0.6; this.invalidate(); return;
    }
    const idx = this.ix(x), nb = clamp(this.bs * Math.exp(-e.deltaY * 0.0016), 0.5, 400);
    this.bs = nb;
    this.ro = idx - (this.bars.length - 1) + (this.plotW - x - nb / 2) / nb;
    this.invalidate();
  }

  private onDbl(e: MouseEvent) {
    const { x, y } = this.local(e);
    if (x > this.plotW) { const pi = this.paneAt(y); if (pi >= 0) { this.panes[pi].auto = true; this.invalidate(); } return; }
    if (y > this.h - TIME_H) { this.bs = 8; this.ro = 8; this.invalidate(); return; }
    if (this.pending) { this.finishPending(); return; }
    if (this.selected?.type === 'text') {
      const t = prompt('Testo:', this.selected.text || ''); if (t !== null) { this.selected.text = t; this.opts.onChange(); this.invalidate(); }
    }
  }

  private onContext(e: MouseEvent) {
    const { x, y } = this.local(e);
    (this.el as any).dispatchEvent(new CustomEvent('chartmenu', { detail: { x: e.clientX, y: e.clientY, price: this.my(y), lx: x, ly: y, pane: x < this.plotW ? this.paneAt(y) : -1 }, bubbles: true }));
  }

  key(e: KeyboardEvent): boolean {
    if (this.replay && !this.replay.picking) {
      if (e.key === ' ') { this.playReplay(); return true; }
      if (e.key === 'ArrowRight' && e.shiftKey) { this.playReplay(false); this.stepReplay(); return true; }
    }
    if (e.key === 'Escape' && this.replay) { this.stopReplay(); return true; }
    if (e.key === 'Escape') {
      if (this.pending || this.tool) { this.setTool(null); this.opts.onToolDone(); return true; }
      if (this.selected) { this.selected = null; this.invalidate(); return true; }
      return false;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) {
      this.drawings.splice(this.drawings.indexOf(this.selected), 1); this.selected = null; this.opts.onChange(); this.invalidate(); return true;
    }
    if (e.key === 'ArrowLeft') { this.ro -= Math.max(1, (this.plotW / this.bs) * 0.1); this.invalidate(); return true; }
    if (e.key === 'ArrowRight') { this.ro += Math.max(1, (this.plotW / this.bs) * 0.1); this.invalidate(); return true; }
    if (e.key === 'ArrowUp' || e.key === '+') { this.zoom(1.2); return true; }
    if (e.key === 'ArrowDown' || e.key === '-') { this.zoom(1 / 1.2); return true; }
    if (e.key === 'End') { this.ro = 8; this.main.auto = true; this.invalidate(); return true; }
    if (e.key === 'Home') { this.ro = this.bars.length - this.plotW / this.bs; this.invalidate(); return true; }
    return false;
  }
  zoom(k: number) {
    const x = this.plotW - this.bs * 8, idx = this.ix(x);
    this.bs = clamp(this.bs * k, 0.5, 400);
    this.ro = idx - (this.bars.length - 1) + (this.plotW - x - this.bs / 2) / this.bs; this.invalidate();
  }
  resetView() { this.bs = 8; this.ro = 8; this.panes.forEach(p => { p.auto = true; }); this.invalidate(); }
  toggleLog() { this.main.log = !this.main.log; this.invalidate(); }

  screenshot(): string {
    const c = document.createElement('canvas'); c.width = this.canvas.width; c.height = this.canvas.height;
    const g = c.getContext('2d')!; g.drawImage(this.canvas, 0, 0);
    g.scale(this.dpr, this.dpr); g.font = '600 13px Inter, sans-serif'; g.fillStyle = this.theme.text; g.textBaseline = 'top';
    g.fillText(`${this.sym?.name || ''} ${this.sym?.venue || ''} · ${tfLabel(this.tf)} · ${new Date().toLocaleString(LOCALE)}`, 10, 8);
    return c.toDataURL('image/png');
  }

  destroy() {
    if (this.replay) clearInterval(this.replay.timer);
    this.unsubs.forEach(f => f()); this.bookUnsub?.(); this.liqUnsub?.(); clearInterval(this.timer);
    cancelAnimationFrame(this.raf); this.el.innerHTML = '';
  }
}

function fmtAxis(v: number): string {
  const a = Math.abs(v);
  if (a < 1e-9) return '0';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(1) + 'K';
  if (a >= 100) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(4);
}

/** Preset salvati con "Salva come predefinito" nelle impostazioni di un indicatore. */
export function loadPreset(id: string): { inputs: Record<string, any>; style: IndStyle } | null {
  try { const v = localStorage.getItem('kairos.indPreset.' + id); return v ? JSON.parse(v) : null; } catch { return null; }
}
export function savePreset(id: string, p: { inputs: Record<string, any>; style: IndStyle } | null) {
  try { if (p) localStorage.setItem('kairos.indPreset.' + id, JSON.stringify(p)); else localStorage.removeItem('kairos.indPreset.' + id); } catch { /* */ }
}

/** Oscillatori con scala fissa (0-100, -100-0) e due livelli estremi: fasce colorate oltre i livelli. */
function autoBands(out: Out | undefined, th: ChartTheme) {
  if (!out || out.bands || !out.range || !out.levels) return;
  const lv = out.levels.filter(l => !l.dash || l.dash[0] > 2).map(l => l.v).sort((a, b) => a - b);
  if (lv.length < 2) return;
  const [lo, hi] = out.range, a = lv[0], b = lv[lv.length - 1];
  if (!(a > lo && b < hi)) return;
  out.bands = [{ lo: b, hi, color: hexA(th.down, 0.07) }, { lo, hi: a, color: hexA(th.up, 0.07) }];
}
