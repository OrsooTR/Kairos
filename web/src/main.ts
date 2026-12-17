import './styles.css';
import { api, getJSON, stream } from './api';
import { Chart } from './chart/Chart';
import { TOOLS } from './chart/drawings';
import { categories, INDICATORS } from './chart/indicators';
import { onData } from './data';
import type { Alert, AppState, Bar, ChartState, ChartType, SymbolInfo } from './types';
import { calendarPanel, correlPanel, countdown, nextEvent, statsModal } from './ui/insights';
import { closeIndManager, indManager, refreshIndManager } from './ui/indmanager';
import { journalModal } from './ui/journal';
import { alertsPanel, dataPanel, domPanel, tapePanel, watchlist, type Panel, type PanelCtx } from './ui/panels';
import { closeModals, detachHead, menu, modal, picker, toast } from './ui/overlays';
import { registerScripts, scriptEditor, type Script } from './ui/scripts';
import { tradeLines, tradeMenu, tradingPanel, type TradeSnap } from './ui/trading';
import { indSettings as indSettingsDlg } from './ui/indsettings';
import { volatilityWindow } from './ui/volatility';
import { cotPanel } from './ui/cotpanel';
import { derivPanel } from './ui/derivpanel';
import { liqPanel } from './ui/liqpanel';
import { symbolSearch as symSearchDlg, type CatItem } from './ui/symsearch';
import { symIcon } from './ui/symicon';
import { indInfo } from './ui/indinfo';
import * as NB from './chart/newsbias';
import { calendar as calData } from './data';
import { mountHeatmap, type HeatPanel } from './heatmap/panel';
import { Dock, emptyDock, type DockState } from './ui/dock';
import { detachPanel } from './ui/panelkit';
import { beep, debounce, el, fmtNum, fmtPrice, fmtVol, icon, parseTf, setTz, tfLabel, TFS, uid } from './util';
import { openBarPicker, tfFavorites } from './ui/barpick';
import { openSymDrop } from './ui/symdrop';
import { closeIntermarket, intermarketOpen, openIntermarket } from './ui/intermarket';
import { AGG_HELP, AGG_KINDS, AGG_PRESETS, encodeAgg } from './chart/agg';
import { applyPrefs, openSettings } from './ui/settings';
import { prefs, tone } from './ui/prefs';
import { trade } from './ui/trading';
import { currentAccount, fsel, fstore, fut, KIND_LABEL, LIVE_KINDS, setFillHook } from './futures/store';
import { flattenActive, futuresLines, futuresMenu, orderTicket, positionsPanel, sendOrder, superDom, type FutCtx } from './futures/panels';
import { futuresGate } from './futures/gate';
import type { CatRes } from './ui/symsearch';
import { LOCALE } from './i18n';
import { initI18n } from './i18n';

// lingua e catalogo prima di costruire l'interfaccia
await initI18n();

/** Modalita' dell'app: mercati (predefinita) o Kairos Futures, con stato, pannelli e aspetto separati. */
const QS = new URLSearchParams(location.search);
const FUT = QS.get('mode') === 'futures';
declare const __APP_VERSION__: string;
// pagina rimasta in cache da una versione precedente: si ricarica una volta con l'indirizzo della versione del server
getJSON<{ version?: string }>('/api/status').then(st => {
  if (!st?.version || st.version === 'dev' || st.version === __APP_VERSION__) { try { sessionStorage.removeItem('kairos.vreload'); } catch { /* */ } return; }
  try { if (sessionStorage.getItem('kairos.vreload') === st.version) return; sessionStorage.setItem('kairos.vreload', st.version); } catch { /* */ }
  const u = new URL(location.href); u.searchParams.set('v', st.version); location.replace(u.toString());
}).catch(() => { /* */ });
/** Ordine dal grafico: limit dalla parte favorevole del prezzo, stop dalla parte opposta. */
function chartOrderType(c: Chart, p: number, side: 1 | -1): 'limit' | 'stop' {
  const ref = side > 0 ? (c.ask > 0 ? c.ask : c.bars[c.bars.length - 1]?.c) : (c.bid > 0 ? c.bid : c.bars[c.bars.length - 1]?.c);
  if (!(ref > 0)) return 'limit';
  return side > 0 ? (p < ref ? 'limit' : 'stop') : (p > ref ? 'limit' : 'stop');
}
const NS = FUT ? 'futures' : '';
const MODE_Q = FUT ? '&mode=futures' : '';

const TYPES: { id: ChartType; name: string }[] = [
  { id: 'candles', name: 'Candele' }, { id: 'hollow', name: 'Candele vuote' }, { id: 'bars', name: 'Barre OHLC' },
  { id: 'heikin', name: 'Heikin Ashi' }, { id: 'line', name: 'Linea' }, { id: 'area', name: 'Area' }, { id: 'footprint', name: 'Footprint (bid × ask)' },
];

const DEFAULT_INDS = (sym: SymbolInfo | undefined) => [
  { uid: uid(), id: 'vwap', inputs: {}, pane: 'main' },
  FUT ? { uid: uid(), id: 'cmesess', inputs: {}, pane: 'main' } : { uid: uid(), id: 'sessions', inputs: {}, pane: 'main' },
  ...(prefs.get().volumeOnNew ? [{ uid: uid(), id: 'volume', inputs: {}, pane: '' }, ...(sym?.trades ? [{ uid: uid(), id: 'cvd', inputs: {}, pane: '' }] : [])] : []),
];

class App {
  state!: AppState;
  symbols: SymbolInfo[] = [];
  charts: Chart[] = [];
  active!: Chart;
  alerts: Alert[] = [];
  status: any = {};
  watchPx: Record<string, [number, number, number]> = {};
  panels: Panel[] = [];
  dock!: Dock;
  ws!: HTMLElement; sideTabs!: HTMLElement; quoteEl!: HTMLElement; qPrev = NaN;
  topSym!: HTMLElement; tfGroup!: HTMLElement; typeBtn!: HTMLElement; toolBtns = new Map<string, HTMLElement>();
  statusEl!: HTMLElement; magnetBtn!: HTMLElement;
  tsnap: TradeSnap = { connected: false };
  detached = new URLSearchParams(location.search).get('detached');
  /** Finestra con un solo pannello laterale staccato (watchlist, DOM, tape, alert, trading...). */
  sideOnly = (new URLSearchParams(location.search).get('panel') || '').startsWith('side:') ? new URLSearchParams(location.search).get('panel')!.slice(5) : null;
  follow = true;
  bus: BroadcastChannel | null = (() => { try { return new BroadcastChannel('kairos'); } catch { return null; } })();
  lastSent = '';
  save = debounce(() => { if (this.detached || this.sideOnly) return; this.collect(); api.saveState(this.state, NS).catch(() => {}); }, 700);

  async init() {
    const root = document.getElementById('app')!;
    if (FUT) document.body.classList.add('fut-mode');
    applyPrefs(prefs.get(), FUT);
    try { this.symbols = FUT ? [] : await api.symbols(); } catch { root.innerHTML = '<div style="padding:40px">Server Kairos non raggiungibile. Avvialo con Kairos.bat.</div>'; return; }
    if (FUT && !this.detached && !this.sideOnly) {
      document.title = 'Kairos Futures';
      await futuresGate(root, () => this.switchMode(false));
      root.replaceChildren();
    } else if (FUT) await fstore.load().catch(() => {});
    const saved = await api.state(NS).catch(() => ({}));
    this.alerts = await api.alerts().catch(() => []);
    // indicatori scritti dall'utente: vanno registrati prima di ripristinare i grafici
    registerScripts(await api.scripts().catch(() => []) as Script[], THEMES_PALETTE);
    this.state = this.defaults(saved);
    if (FUT) await this.seedFutures();
    else if (!(this.state as any).watchV && !this.sideOnly && !this.detached) {
      // 0.13: watchlist essenziale per categoria (forex, materie prime, indici, crypto, azioni) al posto della lista lunga
      const d = await getJSON<{ watch: string[] }>('/api/watch/defaults').catch(() => null);
      if (d?.watch?.length) { this.state.watch = d.watch; (this.state as any).watchV = 1; setTimeout(() => this.save(), 4000); }
    }
    if (!FUT && (this.state as any).watchV === 1 && !this.sideOnly && !this.detached) {
      // 0.13.3: in Materie prime l'oro di Binance (book reale) al posto dello spot, nella stessa posizione
      const w = this.state.watch, i = w.indexOf('spot:XAUUSD');
      if (i >= 0) { const rest = w.filter(k => k !== 'binance:XAUUSDT'); rest[rest.indexOf('spot:XAUUSD')] = 'binance:XAUUSDT'; this.state.watch = rest; }
      (this.state as any).watchV = 2; setTimeout(() => this.save(), 4000);
    }
    // simboli del catalogo (crypto, azioni, indici...) usati nei grafici, in watchlist o nelle finestre staccate
    const need = new Set<string>([...(this.state.charts || []).map(c => c.sym), ...(this.state.watch || [])]);
    if (this.detached) { try { const d = JSON.parse(localStorage.getItem('kairos.detach.' + this.detached) || 'null'); if (d?.sym) need.add(d.sym); } catch { /* */ } }
    await Promise.all([...need].filter(k => k && !this.sym(k)).map(k => this.ensureSym(k)));
    if (this.sideOnly) {
      // pannello staccato: un grafico nascosto che fornisce simbolo attivo e quotazioni, nessun indicatore
      const follow = localStorage.getItem('kairos.activeSym') || this.state.charts[this.state.active || 0]?.sym || this.state.charts[0].sym;
      if (!this.sym(follow)) await this.ensureSym(follow);
      this.state.grid = 1; this.state.active = 0;
      this.state.charts = [{ sym: this.sym(follow) ? follow : this.state.charts[0].sym, tf: 300, type: 'candles', inds: [] }];
      this.state.side = { top: null, bottom: null };
      const dk = emptyDock(); dk.right.items = [{ id: this.sideOnly, r: 1 }]; this.state.dock = dk;
      document.body.classList.add('side-mode');
    }
    if (this.detached) {
      // finestra staccata: un solo grafico, niente pannelli, stato non salvato
      let st: ChartState | null = null;
      try { st = JSON.parse(localStorage.getItem('kairos.detach.' + this.detached) || 'null'); } catch { st = null; }
      this.state.grid = 1; this.state.active = 0; this.state.side = { top: null, bottom: null }; this.state.dock = emptyDock();
      if (st) this.state.charts = [st];
      document.title = 'Kairos · ' + (this.sym(this.state.charts[0].sym)?.name || '') + ' ' + tfLabel(this.state.charts[0].tf);
    }
    document.documentElement.dataset.theme = this.state.theme;
    setTz(this.state.tz);
    this.build(root);
    this.layoutCharts();
    this.bindStream();
    this.bindKeys();
    this.dock.render();
    setInterval(() => this.renderQuote(), 250);
    setInterval(() => this.renderStatus(), 1000);
    onData(() => this.charts.forEach(c => c.invalidate(true)));
    if (!FUT) stream.tradingL.add(x => { this.tsnap = x; this.pushTradeLines(); this.openPanels.find(p => p.id === 'trade')?.refresh?.(); });
    stream.journalL.add(e => this.journalShot(e));
    if (!this.detached && !this.sideOnly) setInterval(() => this.checkIndAlerts(), 15_000);
    this.bindBus();
    if (this.sideOnly) this.openSidePanel(this.sideOnly);
    if (!this.detached && !this.sideOnly) setInterval(() => this.checkNews(), 20_000);
    this.bindPrefs();
    if (FUT) this.bindFutures();
    (window as any).pywebview === undefined && addEventListener('pywebviewready', () => this.renderStatus());
  }

  defaults(saved: any): AppState {
    const pref = ['spot:XAUUSD', 'binance:XAUUSDT', 'bybit:XAUUSDT', 'demo:XAUUSD'];
    const first = pref.map(k => this.symbols.find(s => s.key === k)).find(Boolean) || this.symbols[0];
    const P = prefs.get();
    const st: AppState = {
      theme: 'neutro', grid: 1, active: 0, drawings: {}, watch: this.symbols.map(s => s.key),
      side: { top: 'watch', bottom: 'dom' }, tz: 'local', magnet: true, bigTradeMin: 0,
      charts: [{ sym: first?.key || '', tf: P.defaultTf, type: P.defaultType as ChartType, inds: DEFAULT_INDS(first) }],
      ...saved,
    };
    if (FUT && !saved?.dock) st.dock = this.futDock();
    const v0 = st.v || 0;
    // migrazione dalla 0.1: dock a due pannelli
    if (v0 < 2) st.side = { top: 'watch', bottom: 'dom' };
    if (!st.side || 'tab' in (st.side as any)) st.side = { top: 'watch', bottom: 'dom' };
    // 0.6: tema neutro bianco/grigio come predefinito
    if (v0 < 4) st.theme = 'neutro';
    if (!['neutro', 'terminal', 'graphite'].includes(st.theme)) st.theme = 'neutro';
    for (const s of this.symbols) if (!st.watch.includes(s.key) && !saved?.watch) st.watch.push(s.key);
    if (!st.charts?.length) st.charts = [{ sym: first?.key || '', tf: P.defaultTf, type: P.defaultType as ChartType, inds: DEFAULT_INDS(first) }];
    // 0.5: mercati di contesto in watchlist, sincronizzazione e template
    if (v0 < 3) for (const k of ['ctx:DXY', 'ctx:XAGUSD', 'ctx:US10Y_REAL']) if (this.sym(k) && !st.watch.includes(k)) st.watch.push(k);
    st.sync ??= { cross: true, symbol: false, tf: false };
    st.templates ??= { layouts: [], inds: [] };
    st.ticket ??= { units: 1, type: 'market' };
    st.indRecent ??= []; st.indUsage ??= {};
    // 0.10: dock libero; il vecchio pannello laterale a due slot diventa la colonna di destra
    if (!st.dock) {
      const dk = emptyDock();
      for (const id of [st.side?.top, st.side?.bottom]) if (id) dk.right.items.push({ id, r: 1 });
      dk.right.items.forEach(i => { i.r = 1 / dk.right.items.length; });
      st.dock = dk;
    }
    const known = new Set(FUT ? ['watch', 'superdom', 'fticket', 'fpos', 'tape', 'alerts', 'cal', 'heatmap'] : ['watch', 'dom', 'tape', 'alerts', 'trade', 'cal', 'corr', 'data', 'heatmap']);
    for (const r of ['left', 'right', 'bottom'] as const) st.dock[r].items = st.dock[r].items.filter(i => known.has(i.id));
    st.dock.float = st.dock.float.filter(f => known.has(f.id));
    // 0.12: Kairos Futures parte pulito: grafico e SuperDOM; watchlist nel menu del simbolo, ticket e posizioni su richiesta
    if (FUT && v0 < 5) st.dock = this.futDock();
    st.v = 5;
    return st;
  }

  // ================================================================ Kairos Futures
  futChip: HTMLElement | null = null;
  /** Passa da Kairos a Kairos Futures (o ritorno): stessa finestra, interfaccia e stato separati. */
  switchMode(futures: boolean) {
    try { localStorage.setItem('kairos.mode', futures ? 'futures' : 'markets'); } catch { /* */ }
    if (this.state && this.charts.length) { this.collect(); api.saveState(this.state, NS).catch(() => {}); }
    location.href = futures ? '/?mode=futures' : '/?mode=markets';
  }
  /** Disposizione iniziale di Kairos Futures: solo il SuperDOM a destra del grafico. */
  futDock(): DockState {
    const dk = emptyDock();
    dk.right.items = [{ id: 'superdom', r: 1 }];
    return dk;
  }
  /** Prima apertura di Kairos Futures: watchlist con i contratti principali del feed collegato. */
  async seedFutures() {
    const st = this.state;
    if (!st.watch.length) {
      const roots = ['ES', 'NQ', 'MES', 'MNQ', 'GC', 'CL'];
      const res = await Promise.all(roots.map(r => fut.search(r).catch(() => [] as any[])));
      st.watch = res.map(r => r.find((c: any) => c.root === roots[res.indexOf(r)]) || r[0]).filter(Boolean).map((c: any) => c.key);
    }
    await Promise.all(st.watch.map(k => this.ensureSym(k)));
    st.watch = st.watch.filter(k => this.sym(k));
    for (const c of st.charts) if (!this.sym(c.sym)) c.sym = st.watch[0] || '';
    if (!st.charts[0].sym) toast('Nessun contratto', 'Cerca un contratto con le lettere della tastiera (es. NQ) o dalla watchlist.', 'warn', 6000);
  }
  async futSource(q: string): Promise<CatRes> {
    const qs = q.trim() ? [q.trim()] : ['ES', 'NQ', 'YM', 'RTY', 'GC', 'CL', 'ZN', '6E'];
    const res = (await Promise.all(qs.map(x => fut.search(x).catch(() => [] as any[])))).flat();
    const seen = new Set<string>();
    const items = res.filter(c => !seen.has(c.key) && seen.add(c.key)).map(c => ({ key: c.key, sym: c.name, name: c.desc, cat: 'future', venue: c.venue, sub: c.src, icon: c.icon, live: true }));
    return { items, counts: {}, total: items.length, cats: [] };
  }
  bindFutures() {
    let pend = false;
    fstore.on(() => {
      if (pend) return; pend = true;
      requestAnimationFrame(() => { pend = false; this.pushTradeLines(); this.renderFutChip(); });
    });
    setFillHook(f => {
      const p = prefs.get();
      if (p.soundFills) { tone(f.side > 0 ? 880 : 660, 90); setTimeout(() => tone(f.side > 0 ? 1175 : 523, 110), 95); }
      if (p.toastFills) toast(`${f.side > 0 ? 'Comprati' : 'Venduti'} ${f.qty} ${f.key.replace('fut:', '')}`, `a ${f.price}${f.pnl != null ? ` · P&L ${f.pnl >= 0 ? '+' : ''}${f.pnl.toFixed(2)} $` : ''}`, f.side > 0 ? 'ok' : 'warn', 2600);
    });
    this.renderFutChip();
    setInterval(() => this.renderFutChip(), 2000);
  }
  renderFutChip() {
    if (!this.futChip) return;
    const s = fstore.snap, live = s.conns.filter(c => c.state === 'live'), acc = currentAccount();
    const lat = live.map(c => c.latency_ms).filter((x): x is number => x != null);
    const err = s.conns.some(c => c.state === 'error');
    this.futChip.className = 'fut-chip' + (err ? ' err' : live.length ? '' : ' off') + (acc && LIVE_KINDS.includes(acc.kind) ? ' live' : '');
    this.futChip.replaceChildren(el('span', { class: 'dot ' + (live.length ? (err ? 'error' : 'live') : 'error') }),
      el('span', {}, live.length ? live.map(c => c.label).join(' · ') : 'Nessun feed'), el('span', { class: 'num muted' }, lat.length ? ` ${Math.round(Math.min(...lat))} ms` : ''),
      el('span', { class: 'fut-acc' }, acc ? `${acc.name} · ${KIND_LABEL[acc.kind] || acc.kind}` : 'nessun conto'));
  }
  futMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect(), s = fstore.snap;
    menu(r.left, r.bottom + 4, [
      ...s.accounts.map(a => ({ label: `${currentAccount()?.id === a.id ? '● ' : ''}${a.name}`, hint: `${KIND_LABEL[a.kind] || a.kind}${LIVE_KINDS.includes(a.kind) && !s.allow_live ? ' · bloccato' : ''}`, run: () => { fsel.account = a.id; } })),
      '-',
      ...s.conns.map(c => ({ label: `${c.state === 'live' ? '✓' : '✕'} ${c.label}`, hint: c.state === 'live' ? `${c.latency_ms != null ? Math.round(c.latency_ms) + ' ms' : ''}${c.depth ? ' · L2' : ''}` : c.message.slice(0, 40), run: () => fut.reconnect(c.id) })),
      { label: 'Feed e prop: collega, ricollega, rimuovi…', run: () => this.settings('feeds') },
      { label: 'Template ATM…', run: () => import('./futures/panels').then(m => m.atmEditor()) },
      { label: 'Chiudi TUTTE le posizioni e annulla tutti gli ordini', run: () => { if (confirm('Chiudere tutte le posizioni a mercato e annullare tutti gli ordini su tutti i conti?')) fut.flattenAll(); } },
    ]);
  }
  /** Ticket di esecuzione istantanea della modalita' mercati: finestra flottante sopra i grafici. */
  openTicket() {
    if (this.dock.has('trade')) { this.dock.close('trade'); return; }
    this.dock.openFloat('trade', 340, 560);
  }
  settings(section = 'look') {
    openSettings({
      futures: FUT, theme: () => this.state.theme, setTheme: t => { this.state.theme = t; document.documentElement.dataset.theme = t; applyPrefs(prefs.get(), FUT); this.charts.forEach(c => c.setTheme(t)); this.save(); },
      magnet: () => this.state.magnet, setMagnet: v => { this.state.magnet = v; this.magnetBtn.classList.toggle('on', v); this.save(); },
      tz: () => this.state.tz, toggleTz: () => this.toggleTz(),
      sync: () => ({ ...this.state.sync! }), setSync: sy => { this.state.sync = sy; this.save(); },
      resetLayout: () => { for (const id of this.dock.ids()) this.dock.close(id); const dk = FUT ? this.futDock() : null; if (dk) { for (const z of ['left', 'right', 'bottom'] as const) for (const it of dk[z].items) this.dock.open(it.id, z); } else { this.dock.open('watch', 'right'); this.dock.open('dom', 'right'); } closeModals(); },
      openOanda: () => { closeModals(); if (FUT) toast('OANDA', 'Si collega dalla modalità mercati, pannello Feed e dati.', 'warn'); else this.openPanel('data', true); },
      version: this.status.version || '',
    }, section);
  }
  bindPrefs() {
    let prev = JSON.stringify(prefs.get());
    prefs.on(p => {
      applyPrefs(p, FUT);
      this.charts.forEach(c => c.setTheme(this.state.theme));
      const now = JSON.stringify(p); if (now !== prev) { prev = now; this.pushTradeLines(); }
    });
  }
  /** Scorciatoie di trading (solo se attive nelle impostazioni). */
  tradeKey(e: KeyboardEvent): boolean {
    if (!prefs.get().hotkeys || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    const k = e.key.toLowerCase(), s = this.active?.sym; if (!s || !['b', 's', 'f', 'x'].includes(k)) return false;
    if (FUT) {
      if (k === 'b') sendOrder(s, 1, 'market'); else if (k === 's') sendOrder(s, -1, 'market');
      else if (k === 'f') flattenActive(s); else { const a = currentAccount(); if (a) fut.cancelAll(a.id, s.key); }
      return true;
    }
    const snap = this.tsnap; if (!snap.connected) return false;
    const sym = s.key.startsWith('spot:') ? s.name : null; if (!sym && snap.broker !== 'ibkr') return false;
    const name = sym || s.name, u = this.state.ticket?.units || 1;
    if (k === 'b') trade.market(name, 'buy', u); else if (k === 's') trade.market(name, 'sell', u);
    else if (k === 'f') (snap.trades || []).filter(t => t.sym === name).forEach(t => trade.close(t.id));
    else (snap.orders || []).filter(o => o.sym === name).forEach(o => trade.cancel(o.id));
    return true;
  }

  sym(key: string) { return this.symbols.find(s => s.key === key) || null; }
  /** Recupera dal server un simbolo del catalogo non ancora noto all'interfaccia. */
  async ensureSym(key: string): Promise<SymbolInfo | null> {
    const have = this.sym(key); if (have) return have;
    try {
      const info = await api.symbol(key);
      const s = { ...info, flow: info.flow || [] } as SymbolInfo;
      if (!this.sym(key)) this.symbols.push(s);
      return s;
    } catch { return null; }
  }
  rememberSym(s: SymbolInfo) {
    const it = { key: s.key, sym: s.name, name: s.desc, cat: s.cat || '', icon: s.icon };
    this.state.recentSyms = [it, ...(this.state.recentSyms || []).filter(r => r.key !== s.key)].slice(0, 12);
  }

  // ---------------------------------------------------------------- DOM
  build(root: HTMLElement) {
    // barra superiore
    this.topSym = el('button', { class: 'tb-btn sym-btn', title: FUT ? 'Contratto e watchlist (o digita lettere)' : 'Cambia simbolo (digita lettere)', onclick: () => (FUT ? this.symDrop() : this.symbolSearch()) });
    this.tfGroup = el('div', { class: 'tf-group' });
    this.typeBtn = el('button', { class: 'tb-btn type-btn', title: 'Tipo di grafico', onclick: (e: MouseEvent) => this.typeMenu(e) });
    const top = el('div', { class: 'topbar' },
      el('div', { class: 'brand', html: `<img src="/logo-k.png" alt="" class="brand-k">KAIROS${FUT ? '<span class="brand-fut">FUTURES</span>' : ''}` }),
      this.topSym, el('div', { class: 'tb-sep' }), this.tfGroup,
      el('button', { class: 'tb-btn tf-more', title: 'Tipo di barra: tempo, tick, volume, range, renko, delta', html: '▾', onclick: (e: MouseEvent) => this.tfMenu(e) }),
      el('div', { class: 'tb-sep' }), this.typeBtn,
      el('button', { class: 'tb-btn ind-btn', title: 'Indicatori: accendi, spegni, togli, rimetti (Ctrl+I) · tutti gli indicatori (/)', html: `${icon('ind')}Indicatori`, onclick: () => this.indicatorManager() }),
      el('div', { class: 'tb-sep' }),
      ...([1, 2, 4] as const).map(n => el('button', { class: 'tb-btn grid-btn', 'data-n': n, title: n === 1 ? 'Griglia 1 grafico' : `Griglia ${n} grafici`, html: icon('grid' + n), onclick: () => { this.state.grid = n; this.layoutCharts(); this.save(); } })),
      el('button', { class: 'tb-btn', title: 'Screenshot (Ctrl+Shift+S)', html: icon('camera'), onclick: () => this.screenshot() }),
      el('button', { class: 'tb-btn', title: 'Layout e template', html: icon('layout'), onclick: (e: MouseEvent) => this.templateMenu(e) }),
      el('div', { class: 'tb-sep' }),
      el('button', { class: 'tb-btn', title: 'Replay di mercato', html: icon('replay'), onclick: () => this.active.pickReplay() }),
      el('button', { class: 'tb-btn', title: 'Editor di script e backtest', html: icon('code'), onclick: () => this.openEditor() }),
      el('button', { class: 'tb-btn', title: 'Journal dei trade', html: icon('journal'), onclick: () => journalModal() }),
      el('button', { class: 'tb-btn', title: 'Statistiche di sessione', html: icon('stats'), onclick: () => statsModal(this.active.sym) }),
      FUT ? null : el('button', { class: 'tb-btn opt-btn', title: 'Volatilità e opzioni: livelli, catena, esposizioni greche, flussi, superficie IV 3D', html: `${icon('cube')}Opzioni`, onclick: () => this.openVol() }),
      (this.imBtn = el('button', { class: 'tb-btn imk-btn', title: 'Analisi intermarket: confronta l\'asset con i mercati collegati, modelli statistici e sentiment (Ctrl+Shift+I)', html: `${icon('corr')}Intermarket`, onclick: () => this.openIntermarket() })),
      el('button', { class: 'tb-btn hm-btn', title: 'Heatmap della liquidità: book completo, bolle dei volumi, iceberg, vista 3D', html: '<span class="hm-ico"></span>Heatmap', onclick: () => this.openHeatmap() }),
      el('button', { class: 'tb-btn pan-btn', title: 'Pannelli di analisi: opzioni, COT, derivati, liquidazioni', html: `${icon('layout')}Pannelli ▾`, onclick: (e: MouseEvent) => this.panelsMenu(e) }),
      FUT ? null : el('button', { class: 'tb-btn trd-btn', title: 'Ticket di esecuzione istantanea (OANDA o Interactive Brokers)', html: `${icon('trade')}Trading`, onclick: () => this.openTicket() }),
      el('div', { class: 'flex1' }),
      FUT ? (this.futChip = el('div', { class: 'fut-chip', title: 'Feed collegati e conto degli ordini', onclick: (e: MouseEvent) => this.futMenu(e) })) : null,
      el('button', { class: 'tb-btn cmd-btn', title: 'Comandi (Ctrl+K)', html: `${icon('search')}<span>Comando, simbolo, indicatore…</span><kbd>CTRL K</kbd>`, onclick: () => this.palette() }),
      el('div', { class: 'tb-sep' }),
      el('button', { class: 'tb-btn mode-btn', title: FUT ? 'Torna a Kairos (mercati) · Ctrl+Shift+F' : 'Passa a Kairos Futures: feed della prop o del broker, DOM e ordini · Ctrl+Shift+F', html: FUT ? '← Mercati' : `${icon('trade')}Futures`, onclick: () => this.switchMode(!FUT) }),
      el('button', { class: 'tb-btn', title: 'Impostazioni (Ctrl+,)', html: icon('gear'), onclick: () => this.settings() }),
      el('button', { class: 'tb-btn', title: 'Tema: Neutro / Terminal / Graphite', html: icon('moon'), onclick: () => this.toggleTheme() }),
      el('button', { class: 'tb-btn', title: 'Spegni Kairos (ferma server, feed e alert)', html: icon('power'), onclick: () => this.shutdown() }),
    );
    this.quoteEl = el('div', { class: 'quotebar' });
    // barra strumenti
    const tb = el('div', { class: 'toolbar' });
    const cur = el('button', { class: 'tool on', 'data-tip': 'Cursore (Esc)', html: icon('cursor'), onclick: () => this.setTool(null) });
    this.toolBtns.set('', cur); tb.append(cur, el('div', { class: 'tool-sep' }));
    for (const t of TOOLS) {
      const b = el('button', { class: 'tool', 'data-tip': t.name + (t.key ? ` (${t.key})` : ''), html: icon(t.icon), onclick: () => this.setTool(t.id) });
      this.toolBtns.set(t.id, b); tb.append(b);
      if (t.id === 'vline' || t.id === 'fib' || t.id === 'short' || t.id === 'vprofile') tb.append(el('div', { class: 'tool-sep' }));
    }
    this.magnetBtn = el('button', { class: 'tool' + (this.state.magnet ? ' on' : ''), 'data-tip': 'Magnete su OHLC', html: icon('magnet'), onclick: () => { this.state.magnet = !this.state.magnet; this.magnetBtn.classList.toggle('on', this.state.magnet); this.save(); } });
    tb.append(this.magnetBtn,
      el('button', { class: 'tool', 'data-tip': 'Mostra/nascondi disegni', html: icon('eye'), onclick: () => { const ds = this.active.drawings; const h = !ds.some(d => d.hidden); ds.forEach(d => { d.hidden = h; }); this.active.invalidate(); this.save(); } }),
      el('button', { class: 'tool', 'data-tip': 'Elimina tutti i disegni del simbolo', html: icon('trash'), onclick: () => { if (this.active.drawings.length && confirm('Eliminare tutti i disegni di questo simbolo?')) { this.active.drawings.splice(0); this.active.invalidate(); this.save(); } } }));
    // area grafici e pannello laterale
    this.ws = el('div', { class: 'workspace' });
    this.ws.addEventListener('chartmenu', (e: any) => this.chartMenu(e.detail));
    this.sideTabs = el('div', { class: 'side-tabs' });
    const ctx: PanelCtx = this.pctx = {
      symbols: () => this.symbols, active: () => this.active?.sym || null,
      // da una finestra staccata il clic apre il simbolo nella finestra principale
      open: k => { if (this.sideOnly) { this.post({ t: 'open', key: k }); if (!this.follow) this.openSymbol(k); } else this.openSymbol(k); },
      watch: () => this.state.watch, setWatch: w => { Promise.all(w.map(k => this.ensureSym(k))).then(() => { this.state.watch = w; this.save(); this.post({ t: 'watch', w }); this.openPanels.forEach(p => p.refresh?.()); }); },
      searchSym: (onPick, title) => this.symbolSearch('', it => onPick(it), title),
      alerts: () => this.alerts, reloadAlerts: () => this.reloadAlerts(),
      lastPrice: k => this.watchPx[k]?.[0] ?? NaN, status: () => this.status,
      basis: s => (s.book_from ? this.status.basis?.[`${s.key}|${s.book_from}`] || 0 : 0), bigMin: () => this.state.bigTradeMin,
      reloadSpot: async () => { this.symbols = await api.symbols(); this.charts.forEach(c => { if (c.sym?.key.startsWith('spot:')) { const ns = this.sym(c.sym.key); if (ns) c.setSymbol(ns); } }); },
    };
    const tctx = {
      snap: () => this.tsnap, sym: () => this.active?.sym || null, quote: () => ({ bid: this.active?.bid ?? NaN, ask: this.active?.ask ?? NaN }),
      ticket: () => this.state.ticket!, setTicket: (t: any) => { this.state.ticket = t; this.save(); }, openData: () => (this.tsnap.broker === 'ibkr' ? this.settings('feeds') : this.openPanel('data', true)),
    };
    let hp: HeatPanel | null = null;
    const heatPanel: Panel = {
      id: 'heatmap', title: 'Heatmap della liquidità', icon: 'heat',
      mount: b => { b.classList.add('hm-dock'); hp = mountHeatmap(b, { sources: this.hmSources() }); },
      unmount: () => { hp?.destroy(); hp = null; },
    };
    const fctx: FutCtx = {
      sym: () => this.active?.sym || null,
      quote: () => { const c = this.active, L = c?.sym ? fstore.snap.last[c.sym.key] : null; return { bid: L?.[0] ?? c?.bid ?? NaN, ask: L?.[1] ?? c?.ask ?? NaN, last: L?.[2] ?? c?.bars[c.bars.length - 1]?.c ?? NaN }; },
      open: k => this.openSymbol(k), connect: () => this.settings('feeds'),
    };
    this.panels = FUT ? [watchlist(ctx), superDom(fctx), orderTicket(fctx), positionsPanel(fctx), tapePanel(ctx), alertsPanel(ctx), calendarPanel(ctx), heatPanel]
      : [watchlist(ctx), domPanel(ctx), tapePanel(ctx), alertsPanel(ctx), tradingPanel(tctx), calendarPanel(ctx), correlPanel(ctx), dataPanel(ctx), heatPanel];
    for (const p of this.panels) this.sideTabs.append(el('button', { class: 'tool', 'data-id': p.id, title: p.title + ' · clic: apri/chiudi · trascina l\'intestazione del pannello per spostarlo', html: icon(p.icon), onclick: () => p.id === 'heatmap' ? this.openHeatmap(true) : this.openPanel(p.id) }));
    this.dock = new Dock(this.state.dock as DockState, this.ws, {
      panels: () => this.panels,
      save: () => this.save(),
      layout: () => requestAnimationFrame(() => this.charts.forEach(c => c.resize())),
      detach: (id, sx, sy) => this.detachSide(id, sx, sy),
      sizeOf: id => id === 'heatmap' ? { w: Math.round(innerWidth * 0.8), h: Math.round(innerHeight * 0.76) } : id === 'fpos' ? { w: 860, h: 320 } : id === 'trade' ? { w: 340, h: 520 } : { w: 380, h: 560 },
      solo: !!this.sideOnly,
    });
    this.dock.onChange = () => this.syncSide();
    // barra di stato
    this.statusEl = el('div', { class: 'statusbar' });
    root.append(top, this.quoteEl, tb, this.dock.root, this.sideTabs, this.statusEl, this.dock.floats);
    if (this.detached) root.classList.add('detached');
    if (this.sideOnly) root.classList.add('side-mode');
    this.renderStatus();
  }

  // ------------------------------------------------ finestre multiple (altri monitor)
  /** Messaggi tra le finestre di Kairos: simbolo attivo, watchlist, alert. */
  bindBus() {
    if (!this.bus) return;
    this.bus.onmessage = async (e: MessageEvent) => {
      const m = e.data || {};
      if (m.t === 'active' && this.sideOnly && this.follow && m.key && m.key !== this.active?.sym?.key) await this.openSymbol(m.key);
      else if (m.t === 'watch' && Array.isArray(m.w)) {
        await Promise.all(m.w.map((k: string) => this.ensureSym(k)));
        this.state.watch = m.w; if (!this.sideOnly && !this.detached) this.save();
        this.openPanels.forEach(p => p.refresh?.());
      } else if (m.t === 'alerts') { this.alerts = await api.alerts().catch(() => this.alerts); this.pushAlerts(); this.openPanels.find(p => p.id === 'alerts')?.refresh?.(); }
      else if (m.t === 'open' && !this.sideOnly && !this.detached && m.key) this.openSymbol(m.key);
      else if (!this.sideOnly && !this.detached && (m.t === 'dock-drag' || m.t === 'dock-drop' || m.t === 'dock-back')) {
        if (m.t === 'dock-drag') this.dock.externalMove(m.id, m.sx, m.sy);
        else if (m.t === 'dock-back') { this.dock.open(m.id, 'right'); this.post({ t: 'docked', id: m.id }); }
        else if (this.dock.externalDrop(m.id, m.sx, m.sy)) this.post({ t: 'docked', id: m.id });
      } else if (m.t === 'docked' && this.sideOnly && m.id === this.sideOnly) this.closeSelf();
    };
  }
  /** Chiude questa finestra separata (pannello riagganciato alla principale). */
  closeSelf() {
    const native = (window as any).pywebview?.api;
    if (native?.close_window) native.close_window(location.search.slice(1)); else window.close();
    // il browser non chiude le finestre aperte a mano: avviso al posto del pannello
    setTimeout(() => { if (!document.hidden) document.body.innerHTML = '<div style="padding:40px;font:13px Inter,sans-serif;color:#9aa3b2">Pannello rimesso nella finestra principale di Kairos. Puoi chiudere questa finestra.</div>'; }, 400);
  }
  post(m: any) { try { this.bus?.postMessage(m); } catch { /* */ } }
  /** Stacca un pannello laterale in una finestra propria. */
  detachSide(id: string, sx?: number, sy?: number) {
    const p = this.panels.find(x => x.id === id); if (!p) return;
    const native = (window as any).pywebview?.api;
    const big = id === 'heatmap';
    if (native?.open_window) native.open_window(`panel=side:${id}${MODE_Q}`, 'Kairos · ' + p.title, sx ?? null, sy ?? null);
    else window.open(`/?panel=side:${id}${MODE_Q}`, '_blank', big ? 'width=1500,height=900' : 'width=420,height=760');
    if (this.dock.has(id)) this.dock.close(id);
  }
  openSidePanel(id: string) {
    const p = this.panels.find(x => x.id === id); if (!p) { document.title = 'Kairos'; return; }
    document.title = 'Kairos · ' + p.title;
    const symBtn = el('button', { class: 'tb-btn sym-btn', title: 'Simbolo del pannello', onclick: () => { this.follow = false; renderStrip(); this.symbolSearch(); } });
    const followBtn = el('button', { class: 'tb-btn', title: 'Segue il simbolo del grafico attivo nella finestra principale', onclick: () => { this.follow = !this.follow; renderStrip(); if (this.follow) { const k = localStorage.getItem('kairos.activeSym'); if (k) this.openSymbol(k); } } });
    const renderStrip = () => {
      const s = this.active?.sym;
      symBtn.innerHTML = s ? `${s.icon ? symIcon(s.icon, 16) : ''}<span>${s.name}</span> <span class="venue">${s.venue}</span>` : 'Simbolo';
      followBtn.textContent = this.follow ? '⇄ Segue il grafico' : '⇄ Simbolo fisso';
      followBtn.classList.toggle('on', this.follow);
    };
    this.renderSideStrip = renderStrip;
    // maniglia per rimettere il pannello nella finestra principale trascinandolo sopra di essa
    const back = el('button', { class: 'tb-btn dock-back', title: 'Trascina sopra la finestra principale di Kairos e rilascia dove vuoi agganciarlo (il fantasma ti mostra la posizione). Un clic lo rimette a destra.' }, '⇱ Rimetti in Kairos');
    back.addEventListener('pointerdown', e => {
      back.setPointerCapture(e.pointerId);
      const sx0 = e.screenX, sy0 = e.screenY; let moved = false;
      const mv = (ev: PointerEvent) => { if (!moved && Math.hypot(ev.screenX - sx0, ev.screenY - sy0) < 5) return; moved = true; document.body.classList.add('dk-dragging'); this.post({ t: 'dock-drag', id, sx: ev.screenX, sy: ev.screenY }); };
      const up = (ev: PointerEvent) => {
        back.removeEventListener('pointermove', mv); back.removeEventListener('pointerup', up);
        document.body.classList.remove('dk-dragging');
        this.post(moved ? { t: 'dock-drop', id, sx: ev.screenX, sy: ev.screenY } : { t: 'dock-back', id });
      };
      back.addEventListener('pointermove', mv); back.addEventListener('pointerup', up);
    });
    const strip = el('div', { class: 'side-strip' }, el('img', { src: '/logo-k.png', class: 'brand-k' }), symBtn, el('span', { class: 'flex1' }), followBtn, back);
    this.dock.root.prepend(strip);
    renderStrip();
  }
  renderSideStrip: () => void = () => {};

  /** Quando esce il dato di una notizia importante: verdetto long/short per il simbolo del grafico attivo. */
  checkNews() {
    const evs = calData(); if (!evs) return;
    const c = this.active, sym = c?.sym?.name || 'XAUUSD', now = Date.now();
    let seen: string[] = []; try { seen = JSON.parse(localStorage.getItem('kairos.newsSeen') || '[]'); } catch { /* */ }
    const fresh = evs.filter(e => e.impact === 'High' && e.actual && e.t <= now && now - e.t < 2 * 3600_000 && !seen.includes(`${e.country}|${e.title}|${e.t}`) && NB.ruleFor(e.title));
    if (!fresh.length) return;
    const an = evs.filter(e => Math.abs(e.t - fresh[0].t) <= 5 * 60_000 && e.country === fresh[0].country).map(e => NB.analyze(e, sym));
    const v = NB.verdicts(an, c?.bars || [], 15)[0];
    for (const e of fresh) seen.push(`${e.country}|${e.title}|${e.t}`);
    try { localStorage.setItem('kairos.newsSeen', JSON.stringify(seen.slice(-200))); } catch { /* */ }
    if (!v) return;
    const head = `${fresh[0].country} ${v.events.map(x => x.ev.title).join(', ')}`;
    const verdict = `${NB.dirArrow(v.finalDir)} ${NB.dirWord(v.finalDir)} ${sym}${v.strength !== 'in linea' ? ' · ' + v.strength : ''}`;
    toast(verdict, `${head}: ${v.text}`, v.finalDir > 0 ? 'ok' : v.finalDir < 0 ? 'err' : '', 14000);
  }

  /** Sorgenti di book per la heatmap a partire dal simbolo del grafico attivo. */
  hmSources(key = this.active?.sym?.key || ''): string[] {
    const [src, name0 = ''] = key.split(':'), name = name0.toUpperCase();
    if (src === 'fut') return [`fx:${name}`];       // heatmap sul book L2 del feed futures
    if (name.startsWith('XAU') || src === 'demo' || src === 'spot') return ['bf:XAUUSDT', 'by:XAUUSDT'];
    if (src === 'bperp' || src === 'binance') return [`bf:${name}`];
    if (src === 'bspot') return [`bs:${name}`];
    if (src === 'bybit') return [`by:${name}`];
    return ['bf:XAUUSDT', 'by:XAUUSDT'];
  }
  /** Heatmap della liquidita': finestra flottante grande, poi agganciabile dove si vuole o staccabile. */
  openHeatmap(toggle = false) {
    if (this.dock.has('heatmap')) { if (toggle) this.dock.close('heatmap'); else this.dock.open('heatmap'); return; }
    this.dock.openFloat('heatmap', Math.round(innerWidth * 0.82), Math.round(innerHeight * 0.78));
  }

  /** Scheda informativa dell'indicatore: esempio sul grafico attivo e spiegazione tecnica. */
  indInfoFor(c: Chart, u: string) {
    const ind = c.inds.find(x => x.uid === u); if (!ind) return;
    indInfo({ def: ind.def, inputs: ind.inputs, style: ind.style, sym: c.sym, tf: c.tf, theme: this.state.theme, onSettings: () => this.indSettings(c, u) });
  }
  indInfoById(id: string) {
    const def = INDICATORS.find(d => d.id === id); if (!def) return;
    const c = this.active;
    indInfo({ def, sym: c?.sym || null, tf: c?.tf || 300, theme: this.state.theme, onAdd: () => c?.addIndicator(id) });
  }

  get openPanels(): Panel[] { return this.dock ? this.dock.mounted() : []; }

  /** Apre o chiude un pannello del dock (force = apri sempre). */
  openPanel(id: string, force = false) {
    if (force) this.dock.open(id, 'right'); else this.dock.toggle(id, 'right');
  }
  syncSide() {
    const ids = this.dock.ids();
    this.sideTabs.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', ids.includes((b as HTMLElement).dataset.id!)));
  }

  layoutCharts() {
    const n = this.state.grid;
    this.ws.style.gridTemplateColumns = n === 1 ? '1fr' : '1fr 1fr';
    this.ws.style.gridTemplateRows = n === 4 ? '1fr 1fr' : '1fr';
    document.querySelectorAll('.grid-btn').forEach(b => b.classList.toggle('on', Number((b as HTMLElement).dataset.n) === n));
    this.collect();
    while (this.charts.length > n) this.charts.pop()!.destroy();
    this.ws.querySelectorAll('.chart').forEach((e, i) => { if (i >= n) e.remove(); });
    const tfs = [300, 3600, 60, 900];
    while (this.charts.length < n) {
      const i = this.charts.length;
      const st: ChartState = this.state.charts[i] || { ...this.state.charts[0], tf: tfs[i % 4], inds: this.state.charts[0].inds.map(x => ({ ...x, uid: uid() })) };
      this.state.charts[i] = st;
      const box = el('div');
      this.ws.append(box);
      const c = new Chart(box, {
        onChange: () => { if (c === this.active) this.syncTop(); this.save(); },
        onActivate: ch => this.setActive(ch),
        onAlertCreate: (ch, price) => this.quickAlert(ch, price),
        trade: FUT ? {
          enabled: ch => prefs.get().chartTrade && !!ch.sym?.key.startsWith('fut:') && !!currentAccount() && !ch.replay,
          label: (ch, p, side) => `${side > 0 ? 'BUY' : 'SELL'} ${chartOrderType(ch, p, side) === 'limit' ? 'LMT' : 'STP'} ${fsel.qty} @ ${fmtPrice(p, ch.sym?.digits ?? 2)}`,
          place: (ch, p, side) => { const t = chartOrderType(ch, p, side); sendOrder(ch.sym, side, t, t === 'limit' ? { price: p } : { stop: p }); },
        } : undefined,
        onAlertMove: async (id, price) => { await api.updAlert(id, { price }); await this.reloadAlerts(); },
        onIndSettings: (ch, u) => this.indSettings(ch, u),
        onIndPanel: (_ch, panel) => this.openDataPanel(panel),
        onIndInfo: (ch, u) => this.indInfoFor(ch, u),
        onToolDone: () => this.markTool(null),
        drawingsFor: key => (this.state.drawings[key] ??= []),
        getMagnet: () => this.state.magnet,
        onCross: (src, t, price) => {
          if (!this.state.sync?.cross) return;
          for (const o of this.charts) if (o !== src) { o.ghost = t === null ? null : { t, p: o.sym?.key === src.sym?.key ? price : null }; o.renderOverlay(); }
        },
        onDrawingsChange: src => { for (const o of this.charts) if (o !== src && o.sym?.key === src.sym?.key) o.invalidate(); },
        onIndAdded: (_c, id) => { const u = this.state.indUsage!; u[id] = (u[id] || 0) + 1; this.state.indRecent = this.state.indRecent!.filter(r => r.id !== id); refreshIndManager(); this.save(); },
        onIndRemoved: (ch, r) => {
          this.state.indRecent = [{ ...r, t: Date.now() }, ...this.state.indRecent!.filter(x => x.id !== r.id)].slice(0, 10);
          refreshIndManager(); this.save();
          const d = INDICATORS.find(x => x.id === r.id);
          toast('Indicatore tolto', `${d?.short || d?.name || r.id} · clic qui per rimetterlo`, '', 5000, () => this.restoreInd(r, ch));
        },
        onIndManager: (ch, x, y) => { this.setActive(ch); this.indicatorManager(x, y); },
      });
      c.setTheme(this.state.theme);
      // simboli non piu' disponibili (es. MT5 delle versioni precedenti) -> oro spot
      const symInfo = this.sym(st.sym) || (FUT ? null : this.sym('spot:XAUUSD')) || this.symbols[0] || null;
      if (symInfo) st.sym = symInfo.key;
      c.restore(st, symInfo);
      this.charts.push(c);
    }
    this.pushTradeLines();
    this.setActive(this.charts[Math.min(this.state.active, n - 1)] || this.charts[0]);
    this.pushAlerts();
    this.save();
  }

  setActive(c: Chart) {
    if (this.active !== c) closeIndManager();
    if (this.active === c && c.active) return;
    this.charts.forEach(x => { x.active = x === c; x.el.classList.toggle('active-frame', x === c && this.charts.length > 1); });
    this.active = c; this.state.active = this.charts.indexOf(c);
    if (this.tool) c.setTool(this.tool);
    this.syncTop(); this.openPanels.forEach(p => p.refresh?.());
  }

  syncTop() {
    const c = this.active, s = c?.sym;
    if (s && !this.sideOnly && !this.detached && this.lastSent !== s.key) { this.lastSent = s.key; localStorage.setItem('kairos.activeSym', s.key); this.post({ t: 'active', key: s.key }); }
    if (this.sideOnly) this.renderSideStrip();
    this.topSym.innerHTML = s ? `${s.icon ? symIcon(s.icon, 18) : ''}<span>${s.name}</span> <span class="venue">${s.venue}</span>` : 'Scegli simbolo';
    const favs = tfFavorites(FUT);
    this.tfGroup.replaceChildren(...favs.map(tf => el('button', { class: 'tb-btn' + (c.tf === tf ? ' on' : '') + (tf < 0 ? ' agg' : ''), onclick: () => c.setTf(tf) }, tfLabel(tf))));
    if (!favs.includes(c.tf)) this.tfGroup.append(el('button', { class: 'tb-btn on' + (c.tf < 0 ? ' agg' : ''), onclick: (e: MouseEvent) => this.tfMenu(e) }, tfLabel(c.tf)));
    const t = TYPES.find(x => x.id === c.type)!;
    this.typeBtn.innerHTML = `${icon('candles')}${t.name}`;
    this.renderQuote();
  }

  collect() { this.state.charts = this.state.charts.map((st, i) => (this.charts[i] ? this.charts[i].getState() : st)); }

  async openSymbol(key: string, c = this.active) {
    const s = this.sym(key) || await this.ensureSym(key); if (!s || !c) { toast('Simbolo non disponibile', key, 'warn'); return; }
    this.rememberSym(s);
    const targets = this.state.sync?.symbol ? this.charts : [c];
    for (const x of targets) x.setSymbol(s);
    this.syncTop(); this.openPanels.forEach(p => p.refresh?.()); this.pushAlerts(); this.pushTradeLines(); this.save();
  }

  // --------------------------------------------------------- trading, journal
  pushTradeLines() {
    for (const c of this.charts) { c.ext = FUT ? futuresLines(c.sym, c.theme) : tradeLines(this.tsnap, c.sym, c.theme); c.invalidate(); }
  }
  /** Alla chiusura di un trade OANDA: screenshot del grafico del simbolo nel journal. */
  journalShot(e: any) {
    const c = this.charts.find(x => x.sym?.name === e.sym && x.sym?.key.startsWith('spot:')) || this.charts.find(x => x.sym?.name.startsWith(String(e.sym).slice(0, 3)));
    toast('Trade chiuso', `${e.side === 'long' ? 'Long' : 'Short'} ${e.units} ${e.sym}: ${e.pl >= 0 ? '+' : ''}${fmtNum(e.pl, 2)} · salvato nel journal`, e.pl >= 0 ? 'ok' : 'warn', 6000);
    if (c && !this.detached) setTimeout(() => api.journalShot(e.id, c.screenshot()).catch(() => {}), 800);
  }

  // --------------------------------------------------------- script, export, finestre
  openVol() { volatilityWindow(() => this.active); }
  /** Pannelli dedicati agli indicatori di contesto (aperti dalla legenda, dalle impostazioni o dal menu). */
  openDataPanel(id: string) {
    if (id === 'options') this.openVol();
    else if (id === 'cot') cotPanel();
    else if (id === 'derivs') derivPanel();
    else if (id === 'liq') liqPanel();
    else if (id === 'calendar') this.openPanel('cal', true);
    else if (id === 'corr') this.openPanel('corr', true);
  }
  panelsMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu(r.left, r.bottom + 4, [
      { label: 'Volatilità e opzioni', hint: 'livelli, catena, greche, flussi', run: () => this.openDataPanel('options') },
      { label: 'COT CFTC', hint: 'posizionamento settimanale', run: () => this.openDataPanel('cot') },
      { label: 'Derivati perpetual', hint: 'funding, OI, long/short, taker', run: () => this.openDataPanel('derivs') },
      { label: 'Liquidazioni', hint: 'eventi reali e mappa stimata', run: () => this.openDataPanel('liq') },
      { label: 'Heatmap della liquidità', hint: 'book completo stile Bookmap, bolle 3D', run: () => this.openHeatmap() },
      '-',
      { label: 'Calendario economico', hint: 'pannello laterale', run: () => this.openDataPanel('calendar') },
      { label: 'Correlazioni', hint: 'pannello laterale', run: () => this.openDataPanel('corr') },
      { label: 'Analisi intermarket', hint: 'modelli e sentiment', run: () => this.openIntermarket() },
      '-',
      { label: '⧉ Nuova finestra: Volatilità e opzioni', hint: 'altro monitor', run: () => detachPanel('options', 'Volatilità e opzioni') },
      { label: '⧉ Nuova finestra: COT', hint: 'altro monitor', run: () => detachPanel('cot', 'COT') },
      { label: '⧉ Nuova finestra: Derivati', hint: 'altro monitor', run: () => detachPanel('derivs', 'Derivati') },
      { label: '⧉ Nuova finestra: Liquidazioni', hint: 'altro monitor', run: () => detachPanel('liq', 'Liquidazioni') },
      { label: '⧉ Nuova finestra: Heatmap della liquidità', hint: 'altro monitor', run: () => this.detachSide('heatmap') },
      { label: '⧉ Nuova finestra: grafico attivo', hint: 'altro monitor', run: () => this.detach() },
      ...this.panels.map(p => ({ label: `⧉ Nuova finestra: ${p.title}`, hint: 'altro monitor', run: () => this.detachSide(p.id) })),
    ]);
  }
  openEditor(id?: string) {
    scriptEditor({
      chart: () => this.active, palette: () => this.active.theme.palette,
      addIndicator: iid => { this.active.addIndicator(iid); },
      loadBars: async n => { const c = this.active; return api.bars(c.sym!.key, c.tf, n); },
    }, id);
  }
  async saveText(name: string, content: string) {
    const native = (window as any).pywebview?.api;
    if (native?.save_text) {
      try { const p = await native.save_text(name, content); if (p) toast('File salvato', p, 'ok', 4000); return; } catch { /* download */ }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type: 'text/csv' })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('File salvato', 'Nella cartella Download.', 'ok', 2500);
  }
  exportBars(c = this.active) {
    if (!c.sym || !c.bars.length) return;
    this.saveText(`kairos-${c.sym.name}-${tfLabel(c.tf)}-${new Date().toISOString().slice(0, 10)}.csv`, c.barsCsv());
  }
  async exportTicks(c = this.active) {
    if (!c.sym) return;
    const v = prompt('Giorni di tick da esportare (massimo 7):', '1'); if (!v) return;
    const days = Math.max(1, Math.min(7, Number(v) || 1)), end = Date.now();
    toast('Esporto i tick…', 'Può volerci qualche secondo.', '', 2000);
    try { const csv = await api.exportTicks(c.sym.key, end - days * 86400_000, end); this.saveText(`kairos-${c.sym.name}-tick-${days}g.csv`, csv); }
    catch (e: any) { toast('Esportazione non riuscita', String(e.message || e), 'err'); }
  }
  detach(c = this.active) {
    const id = uid(), st = c.getState();
    localStorage.setItem('kairos.detach.' + id, JSON.stringify(st));
    const title = `Kairos · ${c.sym?.name || ''} ${tfLabel(c.tf)}`;
    const native = (window as any).pywebview?.api;
    if (native?.open_window) native.open_window(`detached=${id}${MODE_Q}`, title);
    else window.open(`/?detached=${id}${MODE_Q}`, '_blank', 'width=1100,height=720');
  }

  // --------------------------------------------------------- template
  templateMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect(), T = this.state.templates!;
    menu(r.left, r.bottom + 4, [
      { label: 'Salva il layout come template…', run: () => this.saveLayoutTemplate() },
      ...T.layouts.map(t => ({ label: `Layout: ${t.name}`, hint: `${t.grid} graf.`, run: () => this.applyLayout(t) })),
      '-',
      { label: 'Salva gli indicatori del grafico come template…', run: () => this.saveIndTemplate() },
      ...T.inds.map(t => ({ label: `Indicatori: ${t.name}`, hint: `${t.inds.length}`, run: () => this.applyInds(t) })),
      '-',
      { label: 'Stacca il grafico in una finestra', run: () => this.detach() },
      { label: `${this.state.sync!.cross ? '✓ ' : ''}Sincronizza crosshair tra i grafici`, run: () => { this.state.sync!.cross = !this.state.sync!.cross; this.save(); } },
      { label: `${this.state.sync!.symbol ? '✓ ' : ''}Stesso simbolo su tutti i grafici`, run: () => { this.state.sync!.symbol = !this.state.sync!.symbol; if (this.state.sync!.symbol && this.active.sym) this.openSymbol(this.active.sym.key); this.save(); } },
      ...(T.layouts.length || T.inds.length ? ['-' as const, { label: 'Elimina un template…', run: () => this.deleteTemplate() }] : []),
    ]);
  }
  saveLayoutTemplate() {
    const name = prompt('Nome del template di layout:', `Layout ${this.state.templates!.layouts.length + 1}`); if (!name) return;
    this.collect();
    const T = this.state.templates!;
    T.layouts = T.layouts.filter(t => t.name !== name).concat({ name, grid: this.state.grid, charts: JSON.parse(JSON.stringify(this.state.charts.slice(0, this.state.grid))) });
    this.save(); toast('Template salvato', name, 'ok', 2000);
  }
  applyLayout(t: { grid: 1 | 2 | 4; charts: ChartState[] }) {
    while (this.charts.length) this.charts.pop()!.destroy();
    this.ws.replaceChildren();
    this.state.charts = JSON.parse(JSON.stringify(t.charts)).map((c: ChartState) => ({ ...c, inds: c.inds.map(i => ({ ...i, uid: uid() })) }));
    this.state.grid = t.grid; this.state.active = 0;
    this.layoutCharts(); this.save();
  }
  saveIndTemplate() {
    const name = prompt('Nome del template di indicatori:', `Indicatori ${this.state.templates!.inds.length + 1}`); if (!name) return;
    const T = this.state.templates!;
    T.inds = T.inds.filter(t => t.name !== name).concat({ name, inds: this.active.getState().inds });
    this.save(); toast('Template salvato', name, 'ok', 2000);
  }
  applyInds(t: { inds: any[] }) {
    const c = this.active;
    for (const i of [...c.inds]) c.removeIndicator(i.uid);
    for (const i of t.inds) c.addIndicator(i.id, i.inputs, { pane: i.pane === 'main' ? 'main' : undefined, hidden: i.hidden });
    this.save();
  }
  deleteTemplate() {
    const T = this.state.templates!;
    picker('Elimina template…', [
      ...T.layouts.map(t => ({ label: t.name, hint: 'layout', run: () => { T.layouts = T.layouts.filter(x => x !== t); this.save(); } })),
      ...T.inds.map(t => ({ label: t.name, hint: 'indicatori', run: () => { T.inds = T.inds.filter(x => x !== t); this.save(); } })),
    ]);
  }

  // --------------------------------------------------------- alert su indicatori
  indAlertLast = new Map<string, number>();
  async checkIndAlerts() {
    const list = this.alerts.filter(a => a.type === 'ind' && a.active);
    const groups = new Map<string, Alert[]>();
    for (const a of list) { const k = `${a.s}|${a.tf}`; (groups.get(k) || groups.set(k, []).get(k)!).push(a); }
    for (const [k, als] of groups) {
      const [key, tfs] = k.split('|'), tf = Number(tfs), sym = this.sym(key); if (!sym) continue;
      const live = this.charts.find(c => c.sym?.key === key && c.tf === tf && !c.replay);
      let bars: Bar[];
      try { bars = live ? live.bars : await api.bars(key, tf < 0 ? 60 : tf, 800); } catch { continue; }
      if (bars.length < 5) continue;
      for (const a of als) {
        const def = INDICATORS.find(d => d.id === a.ind?.id); if (!def) continue;
        const inp: Record<string, any> = {}; def.inputs.forEach(i => { inp[i.key] = a.ind?.inputs?.[i.key] ?? i.def; });
        const proxy = live || { sym, bars, trades: [], tradesFrom: null, bookSnaps: [], liqs: [], basis: 0, tfMs: tf * 1000, autoRow: () => (sym.tick || 0.01) * 10, profile: () => null, footprint: () => null, lbTrade: () => 0, tIdx: () => 0, xt: () => 0 };
        let out;
        try { out = def.compute({ bars, inp, tfMs: tf * 1000, theme: this.active.theme, chart: proxy }); } catch { continue; }
        const ser = out.s[a.plot || ''] || out.s[out.plots[0]?.key || '']; if (!ser) continue;
        const n = bars.length, i1 = n - 2, i0 = n - 3; // barre chiuse
        const x = (i: number) => (a.target === 'value' ? ser[i] : bars[i].c), y = (i: number) => (a.target === 'value' ? a.value! : ser[i]);
        const d0 = x(i0) - y(i0), d1 = x(i1) - y(i1); if (!isFinite(d0) || !isFinite(d1)) continue;
        const hit = (a.cond !== 'below' && d0 <= 0 && d1 > 0) || (a.cond !== 'above' && d0 >= 0 && d1 < 0);
        if (!hit || this.indAlertLast.get(a.id) === bars[i1].t) continue;
        this.indAlertLast.set(a.id, bars[i1].t);
        const what = a.target === 'value' ? `${a.label || def.short} ${d1 > 0 ? 'sopra' : 'sotto'} ${a.value}` : `prezzo ${d1 > 0 ? 'sopra' : 'sotto'} ${a.label || def.short}`;
        api.fireAlert(a.id, bars[i1].c, `${sym.name} ${tfLabel(tf)}: ${what}`).then(() => this.reloadAlerts()).catch(() => {});
      }
    }
  }
  indAlertForm(c: Chart, u: string) {
    const ind = c.inds.find(i => i.uid === u); if (!ind || !c.sym) return;
    if (!ind.out) { try { ind.out = ind.def.compute({ bars: c.bars, inp: ind.inputs, tfMs: c.tfMs, theme: c.theme, chart: c }); } catch { return; } }
    const plots = ind.out.plots.length ? ind.out.plots : [{ key: '', label: ind.def.short || ind.def.name } as any];
    const plot = el('select', { class: 'inp' }, ...plots.map(p => el('option', { value: p.key }, p.label))) as HTMLSelectElement;
    const target = el('select', { class: 'inp' }, el('option', { value: 'price' }, 'Il prezzo attraversa la serie'), el('option', { value: 'value' }, 'La serie attraversa un valore')) as HTMLSelectElement;
    const cond = el('select', { class: 'inp' }, el('option', { value: 'cross' }, 'In entrambe le direzioni'), el('option', { value: 'above' }, 'Solo verso l\'alto'), el('option', { value: 'below' }, 'Solo verso il basso')) as HTMLSelectElement;
    const value = el('input', { class: 'inp num', type: 'number', step: 'any', value: ind.def.id === 'abszones' ? '0.5' : '0' }) as HTMLInputElement;
    const rep = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
    if (ind.def.id === 'abszones') target.value = 'value';
    modal(`Alert su ${ind.def.name}`, el('div', { class: 'form' },
      el('div', { class: 'muted' }, `${c.sym.name} ${tfLabel(c.tf)} · controllato ogni 15 secondi a barra chiusa, finché Kairos è acceso (anche ridotto nell'area di notifica).`),
      el('label', { class: 'field' }, el('span', {}, 'Serie'), plot), el('label', { class: 'field' }, el('span', {}, 'Condizione'), target),
      el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, 'Direzione'), cond), el('label', { class: 'field' }, el('span', {}, 'Valore (se serve)'), value)),
      el('label', { class: 'chk' }, rep, 'Ripeti (al massimo una volta al minuto)'),
      ind.def.id === 'abszones' ? el('div', { class: 'muted', style: 'font-size:11px' }, 'Per ABS Zones: la serie "Segnale" vale +1 sui rifiuti rialzisti e -1 su quelli ribassisti. "Verso l\'alto" sopra 0,5 = segnale long; "verso il basso" sotto -0,5 = short.') : el('span')),
      el('div', { class: 'modal-f' }, el('button', { class: 'btn primary', onclick: async () => {
        await api.addAlert({ type: 'ind', s: c.sym!.key, tf: c.tf, ind: { id: ind.def.id, inputs: { ...ind.inputs } }, plot: plot.value, target: target.value as any, cond: cond.value, value: Number(value.value) || 0, label: plot.selectedOptions[0]?.textContent || '', repeat: rep.checked, msg: '' } as any);
        await this.reloadAlerts(); closeModals(); toast('Alert creato', `${ind.def.short || ind.def.name} su ${c.sym!.name}`, 'ok', 2500);
      } }, 'Crea alert')), 460);
  }
  async drawingAlert(c: Chart, d: any) {
    if (!c.sym) return;
    if (d.type === 'hline' || d.type === 'hray') { await this.quickAlert(c, d.pts[0].p); return; }
    const [a, b] = d.pts;
    await api.addAlert({ type: 'line', s: c.sym.key, t1: a.t, p1: a.p, t2: b.t, p2: b.p, extend: d.type === 'trend' ? 'right' : 'right', drawing: d.id, cond: 'cross', msg: 'trendline' } as any);
    await this.reloadAlerts();
    toast('Alert sulla trendline', 'Scatta quando il prezzo attraversa la linea (estesa verso destra).', 'ok', 3000);
  }

  // ------------------------------------------------------------- comandi
  imBtn!: HTMLElement;
  /** Scheda di analisi intermarket sopra l'area dei grafici (si apre e si chiude dallo stesso pulsante). */
  openIntermarket(key?: string) {
    openIntermarket({
      active: () => this.active?.sym || null, futures: FUT, watch: () => this.state.watch, sym: k => this.sym(k) || undefined,
      open: k => { closeIntermarket(); this.imBtn?.classList.remove('on'); this.openSymbol(k); },
      onClose: () => this.imBtn?.classList.remove('on'),
    }, key);
    this.imBtn?.classList.toggle('on', intermarketOpen());
  }
  pctx!: PanelCtx;
  /** Kairos Futures: menu del contratto con watchlist e ricerca, sotto il pulsante del simbolo. */
  symDrop(prefill = '') {
    const h = openSymDrop(this.topSym, {
      ctx: this.pctx,
      search: async q => (await this.futSource(q)).items.map(i => ({ key: i.key, sym: i.sym, name: i.name, venue: i.venue })),
      openDialog: v => this.symbolSearch(v),
    });
    if (prefill && h) h.setQuery(prefill);
  }
  symbolSearch(prefill = '', onPick?: (it: CatItem) => void, title?: string) {
    return symSearchDlg({
      open: k => this.openSymbol(k),
      addWatch: k => { if (!this.state.watch.includes(k)) { this.ensureSym(k).then(() => { this.state.watch = [...this.state.watch, k]; this.save(); this.post({ t: 'watch', w: this.state.watch }); this.openPanels.forEach(p => p.refresh?.()); }); } },
      detach: k => this.detachSymbol(k),
      favs: () => (this.state.favs || []).map(f => f.key),
      toggleFav: it => {
        const f = this.state.favs || [];
        this.state.favs = f.some(x => x.key === it.key) ? f.filter(x => x.key !== it.key) : [...f, { key: it.key, sym: it.sym, name: it.name, cat: it.cat, icon: it.icon }];
        this.save();
      },
      recents: () => [...(this.state.favs || []), ...(this.state.recentSyms || [])] as CatItem[],
      onPick, title,
      ...(FUT ? { source: (q: string) => this.futSource(q), placeholder: 'Cerca un contratto: NQ, ES, MNQ, GC, CL, 6E, ZN, NQH7…' } : {}),
    }, prefill);
  }
  /** Apre un simbolo direttamente in una finestra separata (altro schermo). */
  async detachSymbol(key: string) {
    const s = await this.ensureSym(key); if (!s) return;
    const c = this.active, st = { ...c.getState(), sym: key, drawings: undefined } as any;
    const id = uid();
    localStorage.setItem('kairos.detach.' + id, JSON.stringify(st));
    const native = (window as any).pywebview?.api;
    if (native?.open_window) native.open_window(`detached=${id}${MODE_Q}`, `Kairos · ${s.name} ${tfLabel(c.tf)}`);
    else window.open(`/?detached=${id}${MODE_Q}`, '_blank', 'width=1100,height=720');
  }

  /** Pannello rapido: indicatori sul grafico con interruttore, rimossi di recente e usati spesso. */
  indicatorManager(x?: number, y?: number) {
    if (x === undefined) { const b = document.querySelector('.ind-btn') as HTMLElement; const r = b.getBoundingClientRect(); x = r.left; y = r.bottom + 4; }
    indManager(x, y!, {
      chart: () => this.active, recent: () => this.state.indRecent!, usage: () => this.state.indUsage!,
      settings: (c, u) => this.indSettings(c, u), restore: r => this.restoreInd(r), all: () => this.indicatorPicker(), editor: () => this.openEditor(),
      info: (c, u) => this.indInfoFor(c, u), infoId: id => this.indInfoById(id),
    });
  }
  restoreInd(r: { id: string; inputs: Record<string, any> }, c = this.active) {
    c.addIndicator(r.id, r.inputs);
    this.state.indRecent = this.state.indRecent!.filter(x => x.id !== r.id);
    refreshIndManager(); this.save();
  }

  indicatorPicker() {
    const cats = categories();
    const items = [...INDICATORS].sort((a, b) => cats.indexOf(a.cat) - cats.indexOf(b.cat)).map(d => ({
      label: d.name, desc: d.desc, cat: d.cat, hint: d.pane === 'sub' ? 'riquadro' : 'grafico',
      run: () => { this.active.addIndicator(d.id); if (d.needsBook) toast('Heatmap attivata', 'Il book viene registrato da adesso: la mappa si riempie col passare del tempo.'); },
    }));
    items.push({ label: 'Scrivi un indicatore tuo…', desc: 'Editor JavaScript con anteprima sul grafico', cat: 'I miei indicatori', hint: 'editor', run: () => this.openEditor() } as any);
    picker(`Cerca tra ${INDICATORS.length} indicatori…`, items, { grouped: true, width: 600 });
  }

  palette() {
    const c = this.active, items: any[] = [];
    items.push({ label: 'Cerca in tutti gli asset (forex, indici, crypto, azioni, ETF…)', cat: 'Simboli', hint: 'lettera', run: () => setTimeout(() => this.symbolSearch(), 30) });
    for (const s of this.symbols) items.push({ label: `Apri ${s.name} ${s.venue}`, desc: s.desc, cat: 'Simboli', run: () => this.openSymbol(s.key) });
    for (const tf of TFS) items.push({ label: `Timeframe ${tfLabel(tf)}`, cat: 'Timeframe', run: () => c.setTf(tf) });
    for (const k of AGG_KINDS) for (const size of AGG_PRESETS[k]) { const tf = encodeAgg({ kind: k, size }); items.push({ label: `Barre ${tfLabel(tf)}`, hint: AGG_HELP[k], cat: 'Tipo di barra', run: () => c.setTf(tf) }); }
    for (const t of TYPES) items.push({ label: `Grafico: ${t.name}`, cat: 'Tipo di grafico', run: () => c.setType(t.id) });
    for (const d of INDICATORS) items.push({ label: `Aggiungi ${d.name}`, cat: 'Indicatori', run: () => c.addIndicator(d.id) });
    for (const t of TOOLS) items.push({ label: `Disegna: ${t.name}`, cat: 'Strumenti', hint: t.key, run: () => this.setTool(t.id) });
    for (const p of this.panels) items.push({ label: `Pannello: ${p.title}`, cat: 'Pannelli', run: () => this.openPanel(p.id) });
    for (const p of this.panels) items.push({ label: `Stacca in una nuova finestra: ${p.title}`, cat: 'Finestre', run: () => this.detachSide(p.id) });
    for (const p of this.panels) items.push({ label: `Finestra flottante: ${p.title}`, cat: 'Finestre', run: () => { if (!this.dock.has(p.id)) this.dock.open(p.id); this.dock.toFloat(p.id); } });
    items.push({ label: 'Ripristina la disposizione dei pannelli (watchlist e DOM a destra)', cat: 'Finestre', run: () => {
      for (const id of this.dock.ids()) this.dock.close(id);
      this.dock.open('watch', 'right'); this.dock.open('dom', 'right');
    } });
    for (const [id, t] of [['options', 'Volatilità e opzioni'], ['cot', 'COT'], ['derivs', 'Derivati'], ['liq', 'Liquidazioni'], ['journal', 'Journal']] as const) items.push({ label: `Stacca in una nuova finestra: ${t}`, cat: 'Finestre', run: () => detachPanel(id, t) });
    items.push(
      { label: 'Cambia tema: Neutro / Terminal / Graphite', cat: 'Vista', run: () => this.toggleTheme() },
      { label: 'Griglia 1 grafico', cat: 'Vista', run: () => { this.state.grid = 1; this.layoutCharts(); } },
      { label: 'Griglia 2 grafici', cat: 'Vista', run: () => { this.state.grid = 2; this.layoutCharts(); } },
      { label: 'Griglia 4 grafici', cat: 'Vista', run: () => { this.state.grid = 4; this.layoutCharts(); } },
      { label: 'Reimposta vista', hint: 'Fine', cat: 'Vista', run: () => c.resetView() },
      { label: 'Scala logaritmica on/off', cat: 'Vista', run: () => c.toggleLog() },
      { label: `Orari in ${this.state.tz === 'utc' ? 'ora locale' : 'UTC'}`, cat: 'Vista', run: () => this.toggleTz() },
      { label: 'Screenshot del grafico', hint: 'Ctrl+Shift+S', cat: 'Vista', run: () => this.screenshot() },
      { label: 'Dimensione riga footprint…', cat: 'Order flow', run: () => this.rowSizePrompt() },
      { label: 'Soglia big trades nel nastro…', cat: 'Order flow', run: () => { const v = prompt('Quantità minima per evidenziare un trade (0 = automatico):', String(this.state.bigTradeMin)); if (v !== null) { this.state.bigTradeMin = parseFloat(v) || 0; this.save(); } } },
      { label: 'Replay di mercato da un punto…', cat: 'Analisi', run: () => c.pickReplay() },
      { label: 'Editor di script (indicatori e strategie)', cat: 'Analisi', run: () => this.openEditor() },
      { label: 'Statistiche di sessione e stagionalità', cat: 'Analisi', run: () => statsModal(c.sym) },
      { label: 'Analisi intermarket', hint: 'Ctrl+Shift+I', cat: 'Analisi', run: () => this.openIntermarket() },
      { label: 'Volatilità e opzioni: livelli chiave, catena, esposizioni greche, flussi insoliti, 3D', cat: 'Analisi', run: () => this.openVol() },
      { label: 'COT CFTC: posizionamento sull\'oro per categoria', cat: 'Analisi', run: () => this.openDataPanel('cot') },
      { label: 'Derivati: funding, open interest, long/short, flusso taker', cat: 'Analisi', run: () => this.openDataPanel('derivs') },
      { label: 'Liquidazioni: eventi reali e mappa stimata', cat: 'Analisi', run: () => this.openDataPanel('liq') },
      { label: 'Heatmap della liquidità (book completo, bolle 3D, iceberg)', cat: 'Analisi', run: () => this.openHeatmap() },
      { label: 'Journal dei trade', cat: 'Trading', run: () => journalModal() },
      ...(FUT ? [] : [{ label: 'Pannello trading (OANDA / Interactive Brokers)', cat: 'Trading', run: () => this.openPanel('trade', true) }]),
      { label: 'Calendario economico', cat: 'Pannelli', run: () => this.openPanel('cal', true) },
      { label: 'Correlazioni con l\'oro', cat: 'Pannelli', run: () => this.openPanel('corr', true) },
      { label: 'Salva il layout come template…', cat: 'Template', run: () => this.saveLayoutTemplate() },
      ...this.state.templates!.layouts.map(t => ({ label: `Applica layout: ${t.name}`, cat: 'Template', run: () => this.applyLayout(t) })),
      { label: 'Salva gli indicatori come template…', cat: 'Template', run: () => this.saveIndTemplate() },
      ...this.state.templates!.inds.map(t => ({ label: `Applica indicatori: ${t.name}`, cat: 'Template', run: () => this.applyInds(t) })),
      { label: 'Stacca il grafico in una finestra', cat: 'Vista', run: () => this.detach() },
      { label: `Sincronizza crosshair: ${this.state.sync!.cross ? 'disattiva' : 'attiva'}`, cat: 'Vista', run: () => { this.state.sync!.cross = !this.state.sync!.cross; this.save(); } },
      { label: `Stesso simbolo su tutti i grafici: ${this.state.sync!.symbol ? 'disattiva' : 'attiva'}`, cat: 'Vista', run: () => { this.state.sync!.symbol = !this.state.sync!.symbol; this.save(); } },
      { label: 'Esporta barre del grafico in CSV', cat: 'Esporta', run: () => this.exportBars() },
      { label: 'Esporta tick in CSV…', cat: 'Esporta', run: () => this.exportTicks() },
      { label: 'Scorciatoie da tastiera', cat: 'Aiuto', run: () => this.shortcuts() },
      { label: 'Impostazioni', hint: 'Ctrl+,', cat: 'Applicazione', run: () => this.settings() },
      { label: 'Feed e broker', cat: 'Applicazione', run: () => this.settings('feeds') },
      { label: FUT ? 'Torna a Kairos (mercati)' : 'Passa a Kairos Futures', hint: 'Ctrl+Shift+F', cat: 'Applicazione', run: () => this.switchMode(!FUT) },
      ...(FUT ? [
        { label: 'SuperDOM', cat: 'Futures', run: () => this.openPanel('superdom', true) },
        { label: 'Ticket ordini futures', cat: 'Futures', run: () => this.openPanel('fticket', true) },
        { label: 'Posizioni, ordini, eseguiti e conti', cat: 'Futures', run: () => this.openPanel('fpos', true) },
        { label: 'Template ATM (stop, target, breakeven, trailing)…', cat: 'Futures', run: () => import('./futures/panels').then(m => m.atmEditor()) },
        { label: 'Chiudi posizione e ordini del contratto', hint: 'Shift+F', cat: 'Futures', run: () => flattenActive(this.active?.sym || null) },
        { label: 'Chiudi tutte le posizioni di tutti i conti', cat: 'Futures', run: () => { if (confirm('Chiudere tutte le posizioni e annullare tutti gli ordini?')) fut.flattenAll(); } },
        ...fstore.snap.accounts.map(a => ({ label: `Usa il conto ${a.name}`, hint: KIND_LABEL[a.kind] || a.kind, cat: 'Futures', run: () => { fsel.account = a.id; } })),
      ] : [{ label: 'Ticket di esecuzione istantanea', cat: 'Trading', run: () => this.openTicket() }]),
      { label: 'Spegni Kairos', cat: 'Applicazione', run: () => this.shutdown() },
    );
    picker('Cosa vuoi fare?', items, { grouped: true, width: 620 });
  }

  tfMenu(e: MouseEvent) {
    openBarPicker(e.currentTarget as HTMLElement, this.active.tf, FUT, tf => this.active.setTf(tf), () => this.syncTop());
  }
  typeMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu(r.left, r.bottom + 4, TYPES.map(t => ({ label: t.name, run: () => { this.active.setType(t.id); this.syncTop(); if (t.id === 'footprint' && !this.active.sym?.trades) toast('Footprint non disponibile', 'Questo simbolo non ha trade: usa XAUUSD con flusso perpetual o XAUUSDT.', 'warn'); } })));
  }

  chartMenu(d: { x: number; y: number; price: number; pane: number }) {
    const c = this.active, dig = c.sym?.digits ?? 2;
    const last = c.bars[c.bars.length - 1]?.c ?? d.price;
    const sel = c.selected && ['trend', 'ray', 'hline', 'hray'].includes(c.selected.type) ? c.selected : null;
    const onPrice: any[] = d.pane === 0 ? [
      ...(FUT ? futuresMenu(c.sym, d.price, last) : tradeMenu(this.tsnap, c.sym, d.price, this.state.ticket?.units || 1, last)),
      ...(sel ? [{ label: 'Alert quando il prezzo attraversa questa linea', run: () => this.drawingAlert(c, sel) }] : []),
      { label: `Alert a ${fmtPrice(d.price, dig)}`, hint: 'Alt+clic', run: () => this.quickAlert(c, d.price) },
      { label: `Linea orizzontale a ${fmtPrice(d.price, dig)}`, run: () => { c.drawings.push({ id: uid(), type: 'hline', pts: [{ t: Date.now(), p: d.price }], color: c.theme.accent, width: 1.5 }); c.invalidate(); this.save(); } },
      '-'] : [];
    menu(d.x, d.y, [
      ...onPrice,
      { label: c.replay ? 'Esci dal replay' : 'Replay da un punto…', run: () => (c.replay ? c.stopReplay() : c.pickReplay()) },
      ...(c.bt ? [{ label: 'Nascondi le operazioni del backtest', run: () => { c.bt = null; c.invalidate(); } }] : []),
      { label: 'Stacca in una finestra', run: () => this.detach(c) },
      { label: 'Esporta barre in CSV', run: () => this.exportBars(c) },
      { label: 'Reimposta vista', hint: 'Fine', run: () => c.resetView() },
      { label: c.main.log ? 'Scala lineare' : 'Scala logaritmica', run: () => c.toggleLog() },
      { label: 'Aggiungi indicatore…', hint: '/', run: () => this.indicatorPicker() },
      { label: 'Screenshot', run: () => this.screenshot() },
      '-',
      { label: 'Elimina disegni del simbolo', run: () => { c.drawings.splice(0); c.invalidate(); this.save(); } },
    ]);
  }

  tool: string | null = null;
  setTool(id: string | null) { this.tool = id; this.charts.forEach(c => c.setTool(c === this.active ? id : null)); this.markTool(id); }
  markTool(id: string | null) { this.tool = id; this.toolBtns.forEach((b, k) => b.classList.toggle('on', (k || null) === id)); }

  indSettings(c: Chart, u: string) {
    indSettingsDlg(c, u, { info: (ch, uu) => this.indInfoFor(ch, uu), panel: (_ch, panel) => this.openDataPanel(panel), alert: (ch, uid) => this.indAlertForm(ch, uid), editor: id => this.openEditor(id) });
  }

  rowSizePrompt() {
    const c = this.active, v = prompt('Dimensione riga del footprint in punti di prezzo (0 = automatica):', String(c.rowSize || 0));
    if (v !== null) { c.rowSize = Math.max(0, parseFloat(v) || 0); c.fpCache.clear(); c.invalidate(); this.save(); }
  }

  shortcuts() {
    this.settings('keys'); return;
    const rows: [string, string][] = [
      ['Ctrl+K', 'Cerca comandi'], ['lettere', 'Cerca simbolo'], ['numeri + Invio', 'Cambia timeframe (15 = 15m, 1h, 4h, 1d)'], ['Ctrl+I', 'Indicatori sul grafico: accendi, spegni, togli, rimetti'], ['/', 'Tutti gli indicatori'],
      ['Clic sul nome', 'Nella legenda: mostra/nascondi l\'indicatore (doppio clic: impostazioni)'],
      ['Rotella', 'Zoom; sull\'asse prezzi: scala verticale'], ['Shift + trascina', 'Righello rapido'], ['Alt + clic', 'Alert al prezzo'],
      ['Alt+T / H / V / R / F', 'Trend, orizzontale, verticale, rettangolo, Fibonacci'], ['Canc', 'Elimina disegno selezionato'], ['Esc', 'Annulla strumento / deseleziona'],
      ['Frecce', 'Scorri e zoom'], ['Fine', 'Torna all\'ultima barra'], ['Doppio clic sull\'asse', 'Scala automatica'], ['Ctrl+Shift+S', 'Screenshot'], ['Ctrl+Z', 'Annulla ultimo disegno'],
      ['Spazio (replay)', 'Riproduci / pausa'], ['Shift + → (replay)', 'Avanti di un passo'], ['Esc (replay)', 'Esci dal replay'],
    ];
    modal('Scorciatoie da tastiera', el('div', { class: 'form' }, ...rows.map(([k, d]) => el('div', { style: 'display:flex;gap:12px' }, el('kbd', { style: 'min-width:140px;text-align:center' }, k), d))), undefined, 520);
  }

  toggleTheme() {
    const order = ['neutro', 'terminal', 'graphite'];
    this.state.theme = order[(order.indexOf(this.state.theme) + 1) % order.length];
    toast('Tema ' + ({ neutro: 'Neutro: candele bianche e grigie', terminal: 'Terminal: candele verdi e rosse', graphite: 'Graphite' } as any)[this.state.theme], '', '', 1500);
    document.documentElement.dataset.theme = this.state.theme;
    applyPrefs(prefs.get(), FUT);
    this.charts.forEach(c => c.setTheme(this.state.theme)); this.save();
  }
  async shutdown() {
    if (!confirm('Spegnere Kairos? Si fermano anche la registrazione dei tick e gli alert.')) return;
    this.collect(); await api.saveState(this.state).catch(() => {});
    await fetch('/api/shutdown', { method: 'POST' }).catch(() => {});
    document.body.innerHTML = '<div style="height:100vh;display:grid;place-items:center;color:#8B95A4;font:13px Inter,Segoe UI,sans-serif;letter-spacing:.04em">KAIROS SPENTO · puoi chiudere questa finestra</div>';
    setTimeout(() => window.close(), 600);
  }
  toggleTz() { this.state.tz = this.state.tz === 'utc' ? 'local' : 'utc'; setTz(this.state.tz); this.charts.forEach(c => c.invalidate()); this.renderStatus(); this.save(); }

  async screenshot() {
    const url = this.active.screenshot();
    const name = `kairos-${this.active.sym?.name || 'chart'}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`;
    const native = (window as any).pywebview?.api;
    if (native?.save_screenshot) {
      try {
        const path: string = await native.save_screenshot(url, name);
        toast('Screenshot salvato', `${path} · clic per aprire la cartella`, 'ok', 4000, () => native.show_in_folder(path));
        return;
      } catch { /* ripiega sul download */ }
    }
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    toast('Screenshot salvato', 'Nella cartella Download.', 'ok', 2500);
  }

  // ---------------------------------------------------------------- alert
  async quickAlert(c: Chart, price: number) {
    if (!c.sym) return;
    const tick = c.sym.tick || 0.01, p = Math.round(price / tick) * tick;
    await api.addAlert({ s: c.sym.key, price: +p.toFixed(c.sym.digits), cond: 'cross', msg: '' });
    await this.reloadAlerts();
    toast('Alert creato', `${c.sym.name} attraversa ${fmtPrice(p, c.sym.digits)}`, 'ok', 2500);
  }
  async reloadAlerts(broadcast = true) { this.alerts = await api.alerts(); this.pushAlerts(); if (broadcast) this.post({ t: 'alerts' }); this.openPanels.find(p => p.id === 'alerts')?.refresh?.(); }
  pushAlerts() { for (const c of this.charts) { c.alerts = this.alerts.filter(a => a.s === c.sym?.key && (!a.type || a.type === 'price')); c.invalidate(); } }

  // ------------------------------------------------------------- stream
  bindStream() {
    stream.watchL.add(w => { Object.assign(this.watchPx, w); });
    stream.statusL.add(s => {
      this.status = s;
      for (const c of this.charts) if (c.sym?.book_from) c.basis = s.basis?.[`${c.sym.key}|${c.sym.book_from}`] || 0;
      this.renderStatus();
    });
    stream.connL.add(() => this.renderStatus());
    stream.alertL.add(a => {
      const s = this.sym(a.s);
      const txt = `${s?.name || a.s} ha toccato ${fmtPrice(a.price, s?.digits ?? 2)}${a.msg ? ' · ' + a.msg : ''}`;
      toast('🔔 Alert', txt, 'warn', 10000); if (prefs.get().soundAlerts) { tone(988, 160); setTimeout(() => tone(1318, 220), 180); }
      if ('Notification' in window && Notification.permission === 'granted') new Notification('Kairos alert', { body: txt });
      this.reloadAlerts();
    });
  }

  renderStatus() {
    if (!this.statusEl) return;
    const feeds = this.status.feeds || {}, now = new Date();
    const hh = (d: Date, utc: boolean) => [utc ? d.getUTCHours() : d.getHours(), utc ? d.getUTCMinutes() : d.getMinutes(), utc ? d.getUTCSeconds() : d.getSeconds()].map(x => String(x).padStart(2, '0')).join(':');
    const parts: HTMLElement[] = [el('span', {}, el('span', { class: 'dot ' + (stream.connected ? 'live' : 'error') }), stream.connected ? 'SERVER OK' : 'SERVER OFFLINE')];
    for (const [k, f] of Object.entries(feeds) as [string, any][]) {
      const rate = Object.entries(this.status.rates || {}).filter(([key]) => key.startsWith(k + ':')).reduce((a, [, v]) => a + (v as number), 0) / 2;
      parts.push(el('span', { title: f.message || '' }, el('span', { class: 'dot ' + f.state }), k.toUpperCase() + (f.provider ? ' · ' + String(f.provider).toUpperCase() : ''),
        f.state === 'live' && f.latency_ms !== null && f.latency_ms !== undefined ? ` ${Math.round(f.latency_ms)}ms` : '', f.state === 'live' ? ` · ${Math.round(rate)}/s` : ''));
    }
    parts.push(el('span', { class: 'sp' }));
    // piazze principali dell'oro (orari UTC indicativi)
    const h = now.getUTCHours() + now.getUTCMinutes() / 60, wd = now.getUTCDay(), weekday = wd >= 1 && wd <= 5;
    const mk = (name: string, a: number, b: number) => { const open = weekday && (a < b ? h >= a && h < b : h >= a || h < b); return el('span', { class: 'mk' + (open ? ' open' : '') }, (open ? '● ' : '○ ') + name); };
    parts.push(mk('SYDNEY', 22, 7), mk('TOKYO', 0, 9), mk('LONDON', 8, 17), mk('NEW YORK', 13, 22));
    parts.push(el('span', {}, 'UTC ' + hh(now, true)), el('span', { style: 'color:var(--text-2)' }, 'ROMA ' + hh(now, false)),
      el('span', { style: 'cursor:pointer', title: 'Fuso del grafico', onclick: () => this.toggleTz() }, 'GRAFICO ' + (this.state.tz === 'utc' ? 'UTC' : 'LOCALE')), el('span', {}, 'KAIROS ' + (this.status.version || '')));
    this.statusEl.replaceChildren(...parts);
  }

  /** Striscia quotazioni del simbolo attivo, aggiornata 4 volte al secondo. */
  renderQuote() {
    const c = this.active, s = c?.sym; if (!this.quoteEl) return;
    if (!s || !c.bars.length) { this.quoteEl.replaceChildren(el('div', { class: 'qcell name' }, el('span', { class: 'k' }, s?.venue || ''), el('span', { class: 'v' }, s?.name || '—'))); return; }
    const d = s.digits, f = (v: number) => fmtPrice(v, d), bars = c.bars, last = bars[bars.length - 1].c;
    // sessione dalle 22:00 UTC
    const H = 3600_000, dk = (t: number) => Math.floor((t + 2 * H) / 86400_000), cur = dk(bars[bars.length - 1].t);
    let i0 = bars.length - 1; while (i0 > 0 && dk(bars[i0 - 1].t) === cur) i0--;
    let hi = -Infinity, lo = Infinity, v = 0, dl = 0, hasD = false;
    for (let i = i0; i < bars.length; i++) { const b = bars[i]; hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); const vv = b.fv ?? b.v; v += vv || 0; const bv = b.fbv ?? b.bv; if (bv !== undefined) { hasD = true; dl += 2 * bv - (vv || 0); } }
    const open = bars[i0].o, chg = last - open, pct = (chg / open) * 100;
    const bid = isFinite(c.bid) ? c.bid : NaN, ask = isFinite(c.ask) ? c.ask : NaN;
    const flash = isFinite(this.qPrev) && last !== this.qPrev ? (last > this.qPrev ? ' qflash-up' : ' qflash-dn') : '';
    this.qPrev = last;
    const cell = (k: string, val: string, cls = '', vcls = '') => el('div', { class: 'qcell ' + cls }, el('span', { class: 'k' }, k), el('span', { class: 'v ' + vcls }, val));
    const feed = this.status.feeds?.[s.key.split(':')[0]];
    const provider = feed?.provider ? String(feed.provider).toUpperCase() + ' ' : '';
    const basis = s.book_from ? this.status.basis?.[`${s.key}|${s.book_from}`] : undefined;
    this.quoteEl.replaceChildren(
      cell(s.venue, s.name, 'name'),
      cell('Ultimo', f(last), 'big' + flash, chg >= 0 ? 'up' : 'down'),
      cell('Var sessione', `${chg >= 0 ? '+' : ''}${fmtNum(chg, d)}  ${pct >= 0 ? '+' : ''}${fmtNum(pct, 2)}%`, '', chg >= 0 ? 'up' : 'down'),
      cell('Bid', isFinite(bid) ? f(bid) : '—', '', 'up'), cell('Ask', isFinite(ask) ? f(ask) : '—', '', 'down'),
      cell('Spread', isFinite(bid) && isFinite(ask) ? `${fmtNum(ask - bid, d)}  ${Math.round((ask - bid) / (s.tick || 0.01))}t` : '—'),
      cell('Max sessione', f(hi)), cell('Min sessione', f(lo)), cell('Range', fmtNum(hi - lo, d)),
      cell(s.flow.length ? 'Volume flusso' : 'Volume', fmtVol(v)),
      hasD ? cell('Delta sessione', `${dl >= 0 ? '+' : ''}${fmtVol(dl)}`, '', dl >= 0 ? 'up' : 'down') : el('span'),
      basis !== undefined ? cell('Basis perp', fmtNum(basis, 3)) : el('span'),
      el('div', { class: 'flex1' }),
      (() => { const ev = nextEvent(); return ev ? el('div', { class: 'qcell', title: `${ev.title} · ${new Date(ev.t).toLocaleString(LOCALE)}${ev.forecast ? ' · atteso ' + ev.forecast : ''}`, style: 'cursor:pointer', onclick: () => this.openPanel('cal', true) },
        el('span', { class: 'k' }, 'Prossimo evento USD'), el('span', { class: 'v ' + (ev.t - Date.now() < 15 * 60_000 ? 'down' : '') }, `${ev.title.slice(0, 22)} · ${countdown(ev.t - Date.now())}`)) : el('span'); })(),
      cell('Feed', feed ? `${provider}${(feed.state || '').toUpperCase()}${feed.latency_ms != null && feed.state === 'live' ? ' ' + Math.round(feed.latency_ms) + 'MS' : ''}` : '—', '', feed?.state === 'live' ? 'up' : 'down'),
    );
  }

  // ------------------------------------------------------------- tastiera
  tfBuf = ''; tfPop: HTMLElement | null = null;
  bindKeys() {
    addEventListener('keydown', e => {
      const tgt = e.target as HTMLElement;
      if (tgt.matches('input, select, textarea') || document.querySelector('.modal-bg')) return;
      const k = e.key;
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'k') { e.preventDefault(); this.palette(); return; }
      if ((e.ctrlKey || e.metaKey) && k === ',') { e.preventDefault(); this.settings(); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && k.toLowerCase() === 'i') { e.preventDefault(); if (!this.detached && !this.sideOnly) this.openIntermarket(); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && k.toLowerCase() === 'f') { e.preventDefault(); if (!this.detached && !this.sideOnly) this.switchMode(!FUT); return; }
      if (this.tradeKey(e)) { e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'i') { e.preventDefault(); this.indicatorManager(); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && k.toLowerCase() === 's') { e.preventDefault(); this.screenshot(); return; }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); const d = this.active.drawings.pop(); if (d) { this.active.invalidate(); this.save(); } return; }
      if (e.altKey) {
        const m: Record<string, string> = { t: 'trend', h: 'hline', v: 'vline', r: 'rect', f: 'fib' };
        if (m[k.toLowerCase()]) { e.preventDefault(); this.setTool(m[k.toLowerCase()]); }
        return;
      }
      if (this.tfPop) {
        if (k === 'Enter') { const tf = parseTf(this.tfBuf); if (tf) this.active.setTf(tf); this.closeTfPop(); e.preventDefault(); return; }
        if (k === 'Escape') { this.closeTfPop(); return; }
        if (k === 'Backspace') { this.tfBuf = this.tfBuf.slice(0, -1); this.tfPop.textContent = this.tfBuf || '…'; e.preventDefault(); return; }
        if (/^[0-9smhdw]$/i.test(k)) { this.tfBuf += k.toLowerCase(); this.tfPop.textContent = this.tfBuf; e.preventDefault(); return; }
      }
      if (this.active?.key(e)) { e.preventDefault(); return; }
      if (k === 'Escape') { this.setTool(null); return; }
      if (k === '/') { e.preventDefault(); this.indicatorPicker(); return; }
      if (/^[0-9]$/.test(k) && !e.ctrlKey) {
        this.tfBuf = k;
        this.tfPop = document.body.appendChild(el('div', { class: 'menu num', style: 'left:50%;top:40%;transform:translate(-50%,-50%);font-size:28px;padding:16px 28px;min-width:0' }, k));
        clearTimeout((this as any)._tft); (this as any)._tft = setTimeout(() => this.closeTfPop(), 4000);
        e.preventDefault(); return;
      }
      if (/^[a-zA-Z]$/.test(k) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (FUT && !this.sideOnly) this.symDrop(k); else this.symbolSearch(k); }
    });
  }
  closeTfPop() { this.tfPop?.remove(); this.tfPop = null; this.tfBuf = ''; }
}

const THEMES_PALETTE = ['#3FA9F5', '#FF9F1C', '#B388FF', '#00E5D4', '#FF6FB5', '#C6F432', '#FF7A3D', '#D9DEE5'];
const panelQ = new URLSearchParams(location.search).get('panel');
if (panelQ && !panelQ.startsWith('side:')) {
  // finestra con un solo pannello dedicato (staccato dall'app, es. su un secondo monitor)
  document.body.classList.add('panel-mode');
  api.state().then((st: any) => {
    document.documentElement.dataset.theme = st?.theme || 'neutro'; setTz(st?.tz || 'local');
    const titles: Record<string, string> = { options: 'Volatilità e opzioni', cot: 'COT', derivs: 'Derivati', liq: 'Liquidazioni' };
    document.title = 'Kairos · ' + (titles[panelQ] || panelQ);
    if (panelQ === 'heatmap') {
      document.title = 'Kairos · Heatmap della liquidità';
      const host = el('div', { style: 'position:fixed;inset:0;display:flex' }); document.body.append(host);
      const k = localStorage.getItem('kairos.activeSym') || '';
      const n = k.split(':')[1]?.toUpperCase() || '';
      mountHeatmap(host, { sources: k.startsWith('fut:') ? [`fx:${n}`] : k.startsWith('bperp:') || k.startsWith('binance:') ? [`bf:${n}`] : k.startsWith('bspot:') ? [`bs:${n}`] : undefined });
      return;
    }
    if (panelQ === 'journal') { document.title = 'Kairos · Journal'; journalModal(); return; }
    if (panelQ === 'stats') { const k = new URLSearchParams(location.search).get('sym') || 'spot:XAUUSD'; api.symbol(k).then(si => { document.title = 'Kairos · Statistiche ' + si.name; statsModal({ ...si, flow: si.flow || [] }); }); return; }
    if (panelQ === 'options') volatilityWindow(() => null); else if (panelQ === 'cot') cotPanel(); else if (panelQ === 'derivs') derivPanel(); else if (panelQ === 'liq') liqPanel();
  }).catch(() => { document.body.textContent = 'Server Kairos non raggiungibile.'; });
} else if (!QS.get('mode') && !QS.get('detached') && !panelQ && (() => { try { return localStorage.getItem('kairos.mode') === 'futures'; } catch { return false; } })()) {
  // si riapre nella modalita' in cui si era usciti
  location.replace('/?mode=futures');
} else {
  const app = new App(); (window as any).kairos = app; app.init();
}
