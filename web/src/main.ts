import './styles.css';
import { api, stream } from './api';
import { Chart } from './chart/Chart';
import { TOOLS } from './chart/drawings';
import { CATEGORIES, INDICATORS } from './chart/indicators';
import type { Alert, AppState, ChartState, ChartType, SymbolInfo } from './types';
import { alertsPanel, dataPanel, domPanel, tapePanel, watchlist, type Panel, type PanelCtx } from './ui/panels';
import { closeModals, menu, modal, picker, toast } from './ui/overlays';
import { beep, debounce, el, fmtNum, fmtPrice, fmtVol, icon, parseTf, QUICK_TFS, setTz, tfLabel, TFS, uid } from './util';

const TYPES: { id: ChartType; name: string }[] = [
  { id: 'candles', name: 'Candele' }, { id: 'hollow', name: 'Candele vuote' }, { id: 'bars', name: 'Barre OHLC' },
  { id: 'heikin', name: 'Heikin Ashi' }, { id: 'line', name: 'Linea' }, { id: 'area', name: 'Area' }, { id: 'footprint', name: 'Footprint (bid × ask)' },
];

const DEFAULT_INDS = (sym: SymbolInfo | undefined) => [
  { uid: uid(), id: 'vwap', inputs: {}, pane: 'main' },
  { uid: uid(), id: 'sessions', inputs: {}, pane: 'main' },
  { uid: uid(), id: 'volume', inputs: {}, pane: '' },
  ...(sym?.trades ? [{ uid: uid(), id: 'cvd', inputs: {}, pane: '' }] : []),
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
  slots: Record<'top' | 'bottom', { el: HTMLElement; head: HTMLElement; body: HTMLElement; panel: Panel | null }> = {} as any;
  ws!: HTMLElement; side!: HTMLElement; sideTabs!: HTMLElement; quoteEl!: HTMLElement; qPrev = NaN;
  topSym!: HTMLElement; tfGroup!: HTMLElement; typeBtn!: HTMLElement; toolBtns = new Map<string, HTMLElement>();
  statusEl!: HTMLElement; magnetBtn!: HTMLElement;
  save = debounce(() => { this.collect(); api.saveState(this.state).catch(() => {}); }, 700);

  async init() {
    const root = document.getElementById('app')!;
    try { this.symbols = await api.symbols(); } catch { root.innerHTML = '<div style="padding:40px">Server Kairos non raggiungibile. Avvialo con Kairos.bat.</div>'; return; }
    const saved = await api.state().catch(() => ({}));
    this.alerts = await api.alerts().catch(() => []);
    this.state = this.defaults(saved);
    document.documentElement.dataset.theme = this.state.theme;
    setTz(this.state.tz);
    this.build(root);
    this.layoutCharts();
    this.bindStream();
    this.bindKeys();
    for (const k of ['top', 'bottom'] as const) { const id = this.state.side[k]; if (id) this.openPanel(id, true); }
    this.syncSide();
    setInterval(() => this.renderQuote(), 250);
    setInterval(() => this.renderStatus(), 1000);
  }

  defaults(saved: any): AppState {
    const pref = ['spot:XAUUSD', 'binance:XAUUSDT', 'bybit:XAUUSDT', 'demo:XAUUSD'];
    const first = pref.map(k => this.symbols.find(s => s.key === k)).find(Boolean) || this.symbols[0];
    const st: AppState = {
      theme: 'terminal', grid: 1, active: 0, drawings: {}, watch: this.symbols.map(s => s.key),
      side: { top: 'watch', bottom: 'dom' }, tz: 'local', magnet: true, bigTradeMin: 0,
      charts: [{ sym: first?.key || '', tf: 300, type: 'candles', inds: DEFAULT_INDS(first) }],
      ...saved,
    };
    // migrazione dalla 0.1: tema nero e dock a due pannelli
    if (st.v !== 2) { st.theme = 'terminal'; st.side = { top: 'watch', bottom: 'dom' }; st.v = 2; }
    if (!st.side || 'tab' in (st.side as any)) st.side = { top: 'watch', bottom: 'dom' };
    if (st.theme !== 'terminal' && st.theme !== 'graphite') st.theme = 'terminal';
    for (const s of this.symbols) if (!st.watch.includes(s.key) && !saved?.watch) st.watch.push(s.key);
    if (!st.charts?.length) st.charts = [{ sym: first?.key || '', tf: 300, type: 'candles', inds: DEFAULT_INDS(first) }];
    return st;
  }

  sym(key: string) { return this.symbols.find(s => s.key === key) || null; }

  // ---------------------------------------------------------------- DOM
  build(root: HTMLElement) {
    // barra superiore
    this.topSym = el('button', { class: 'tb-btn sym-btn', title: 'Cambia simbolo (digita lettere)', onclick: () => this.symbolSearch() });
    this.tfGroup = el('div', { class: 'tf-group' });
    this.typeBtn = el('button', { class: 'tb-btn', title: 'Tipo di grafico', onclick: (e: MouseEvent) => this.typeMenu(e) });
    const top = el('div', { class: 'topbar' },
      el('div', { class: 'brand', html: `<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="3" fill="var(--accent)"/><path d="M8 22l6-8 4 5 6-9" stroke="#000" stroke-width="3.2" fill="none" stroke-linecap="square" stroke-linejoin="miter"/></svg>KAIROS` }),
      this.topSym, el('div', { class: 'tb-sep' }), this.tfGroup,
      el('button', { class: 'tb-btn', title: 'Altri timeframe', html: '▾', onclick: (e: MouseEvent) => this.tfMenu(e) }),
      el('div', { class: 'tb-sep' }), this.typeBtn,
      el('button', { class: 'tb-btn', title: 'Indicatori (/)', html: `${icon('ind')}Indicatori`, onclick: () => this.indicatorPicker() }),
      el('div', { class: 'tb-sep' }),
      ...([1, 2, 4] as const).map(n => el('button', { class: 'tb-btn grid-btn', 'data-n': n, title: `Griglia ${n} grafic${n === 1 ? 'o' : 'i'}`, html: icon('grid' + n), onclick: () => { this.state.grid = n; this.layoutCharts(); this.save(); } })),
      el('button', { class: 'tb-btn', title: 'Screenshot (Ctrl+Shift+S)', html: icon('camera'), onclick: () => this.screenshot() }),
      el('div', { class: 'flex1' }),
      el('button', { class: 'tb-btn cmd-btn', title: 'Comandi (Ctrl+K)', html: `${icon('search')}<span>Comando, simbolo, indicatore…</span><kbd>CTRL K</kbd>`, onclick: () => this.palette() }),
      el('div', { class: 'tb-sep' }),
      el('button', { class: 'tb-btn', title: 'Tema: Terminal (nero) / Graphite', html: icon('moon'), onclick: () => this.toggleTheme() }),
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
    const mkSlot = (k: 'top' | 'bottom') => { const head = el('div', { class: 'panel-h' }), body = el('div', { class: 'panel-b' }); const sl = el('div', { class: 'slot ' + k }, head, body); this.slots[k] = { el: sl, head, body, panel: null }; return sl; };
    this.side = el('div', { class: 'side' }, el('div', { class: 'side-body' }, mkSlot('top'), mkSlot('bottom')), this.sideTabs);
    const ctx: PanelCtx = {
      symbols: () => this.symbols, active: () => this.active?.sym || null, open: k => this.openSymbol(k),
      watch: () => this.state.watch, setWatch: w => { this.state.watch = w; this.save(); },
      alerts: () => this.alerts, reloadAlerts: () => this.reloadAlerts(),
      lastPrice: k => this.watchPx[k]?.[0] ?? NaN, status: () => this.status,
      basis: s => (s.book_from ? this.status.basis?.[`${s.key}|${s.book_from}`] || 0 : 0), bigMin: () => this.state.bigTradeMin,
      reloadSpot: async () => { this.symbols = await api.symbols(); this.charts.forEach(c => { if (c.sym?.key.startsWith('spot:')) { const ns = this.sym(c.sym.key); if (ns) c.setSymbol(ns); } }); },
    };
    this.panels = [watchlist(ctx), domPanel(ctx), tapePanel(ctx), alertsPanel(ctx), dataPanel(ctx)];
    for (const p of this.panels) this.sideTabs.append(el('button', { class: 'tool', 'data-id': p.id, title: p.title, html: icon(p.icon), onclick: () => this.openPanel(p.id) }));
    // barra di stato
    this.statusEl = el('div', { class: 'statusbar' });
    root.append(top, this.quoteEl, tb, this.ws, this.side, this.statusEl);
    this.renderStatus();
  }

  slotOf(id: string): 'top' | 'bottom' { return id === 'dom' || id === 'tape' ? 'bottom' : 'top'; }
  get openPanels(): Panel[] { return (['top', 'bottom'] as const).map(k => this.slots[k].panel).filter(Boolean) as Panel[]; }

  /** Apre il pannello nel suo slot; se è già aperto lo chiude. */
  openPanel(id: string, force = false) {
    const k = this.slotOf(id), sl = this.slots[k];
    const closing = !force && sl.panel?.id === id;
    sl.panel?.unmount(); sl.panel = null;
    if (!closing) {
      const p = this.panels.find(x => x.id === id)!;
      sl.head.replaceChildren(el('span', {}, p.title), el('span', { class: 'sp' }));
      sl.body.replaceChildren(); sl.body.className = 'panel-b';
      p.mount(sl.body, sl.head);
      sl.head.append(el('button', { class: 'x', title: 'Chiudi', onclick: () => this.openPanel(id) }, '✕'));
      sl.panel = p;
    }
    this.state.side[k] = sl.panel?.id || null;
    this.syncSide(); this.save();
  }
  syncSide() {
    const ids = this.openPanels.map(p => p.id);
    this.sideTabs.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', ids.includes((b as HTMLElement).dataset.id!)));
    for (const k of ['top', 'bottom'] as const) this.slots[k].el.classList.toggle('hidden', !this.slots[k].panel);
    this.side.classList.toggle('collapsed', !ids.length);
    this.charts.forEach(c => c.resize());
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
        onAlertMove: async (id, price) => { await api.updAlert(id, { price }); await this.reloadAlerts(); },
        onIndSettings: (ch, u) => this.indSettings(ch, u),
        onToolDone: () => this.markTool(null),
        drawingsFor: key => (this.state.drawings[key] ??= []),
        getMagnet: () => this.state.magnet,
      });
      c.setTheme(this.state.theme);
      // simboli non piu' disponibili (es. MT5 delle versioni precedenti) -> oro spot
      const symInfo = this.sym(st.sym) || this.sym('spot:XAUUSD') || this.symbols[0] || null;
      if (symInfo) st.sym = symInfo.key;
      c.restore(st, symInfo);
      this.charts.push(c);
    }
    this.setActive(this.charts[Math.min(this.state.active, n - 1)] || this.charts[0]);
    this.pushAlerts();
    this.save();
  }

  setActive(c: Chart) {
    if (this.active === c && c.active) return;
    this.charts.forEach(x => { x.active = x === c; x.el.classList.toggle('active-frame', x === c && this.charts.length > 1); });
    this.active = c; this.state.active = this.charts.indexOf(c);
    if (this.tool) c.setTool(this.tool);
    this.syncTop(); this.openPanels.forEach(p => p.refresh?.());
  }

  syncTop() {
    const c = this.active, s = c?.sym;
    this.topSym.innerHTML = s ? `${s.name} <span class="venue">${s.venue}</span>` : 'Scegli simbolo';
    this.tfGroup.replaceChildren(...QUICK_TFS.map(tf => el('button', { class: 'tb-btn' + (c.tf === tf ? ' on' : ''), onclick: () => c.setTf(tf) }, tfLabel(tf))));
    if (!QUICK_TFS.includes(c.tf)) this.tfGroup.append(el('button', { class: 'tb-btn on' }, tfLabel(c.tf)));
    const t = TYPES.find(x => x.id === c.type)!;
    this.typeBtn.innerHTML = `${icon('candles')}${t.name}`;
    this.renderQuote();
  }

  collect() { this.state.charts = this.state.charts.map((st, i) => (this.charts[i] ? this.charts[i].getState() : st)); }

  openSymbol(key: string, c = this.active) {
    const s = this.sym(key); if (!s || !c) return;
    c.setSymbol(s); this.syncTop(); this.openPanels.forEach(p => p.refresh?.()); this.pushAlerts(); this.save();
  }

  // ------------------------------------------------------------- comandi
  symbolSearch(prefill = '') {
    const inp = picker('Cerca simbolo: XAUUSD, XAUUSDT…', [...this.symbols].sort((a, b) => Number(b.live) - Number(a.live)).map(s => ({
      label: s.name, desc: s.desc, hint: s.venue, html: `<b>${s.name}</b> <span class="muted">${s.venue}</span>`, run: () => this.openSymbol(s.key),
    })), { width: 520 });
    if (prefill) { inp.value = prefill; inp.dispatchEvent(new Event('input')); }
  }

  indicatorPicker() {
    const items = [...INDICATORS].sort((a, b) => CATEGORIES.indexOf(a.cat) - CATEGORIES.indexOf(b.cat)).map(d => ({
      label: d.name, desc: d.desc, cat: d.cat, hint: d.pane === 'sub' ? 'riquadro' : 'grafico',
      run: () => { this.active.addIndicator(d.id); if (d.needsBook) toast('Heatmap attivata', 'Il book viene registrato da adesso: la mappa si riempie col passare del tempo.'); },
    }));
    picker(`Cerca tra ${INDICATORS.length} indicatori…`, items, { grouped: true, width: 600 });
  }

  palette() {
    const c = this.active, items: any[] = [];
    for (const s of this.symbols) items.push({ label: `Apri ${s.name} ${s.venue}`, desc: s.desc, cat: 'Simboli', run: () => this.openSymbol(s.key) });
    for (const tf of TFS) items.push({ label: `Timeframe ${tfLabel(tf)}`, cat: 'Timeframe', run: () => c.setTf(tf) });
    for (const t of TYPES) items.push({ label: `Grafico: ${t.name}`, cat: 'Tipo di grafico', run: () => c.setType(t.id) });
    for (const d of INDICATORS) items.push({ label: `Aggiungi ${d.name}`, cat: 'Indicatori', run: () => c.addIndicator(d.id) });
    for (const t of TOOLS) items.push({ label: `Disegna: ${t.name}`, cat: 'Strumenti', hint: t.key, run: () => this.setTool(t.id) });
    for (const p of this.panels) items.push({ label: `Pannello: ${p.title}`, cat: 'Pannelli', run: () => this.openPanel(p.id) });
    items.push(
      { label: 'Tema Terminal (nero) / Graphite', cat: 'Vista', run: () => this.toggleTheme() },
      { label: 'Griglia 1 grafico', cat: 'Vista', run: () => { this.state.grid = 1; this.layoutCharts(); } },
      { label: 'Griglia 2 grafici', cat: 'Vista', run: () => { this.state.grid = 2; this.layoutCharts(); } },
      { label: 'Griglia 4 grafici', cat: 'Vista', run: () => { this.state.grid = 4; this.layoutCharts(); } },
      { label: 'Reimposta vista', hint: 'Fine', cat: 'Vista', run: () => c.resetView() },
      { label: 'Scala logaritmica on/off', cat: 'Vista', run: () => c.toggleLog() },
      { label: `Orari in ${this.state.tz === 'utc' ? 'ora locale' : 'UTC'}`, cat: 'Vista', run: () => this.toggleTz() },
      { label: 'Screenshot del grafico', hint: 'Ctrl+Shift+S', cat: 'Vista', run: () => this.screenshot() },
      { label: 'Dimensione riga footprint…', cat: 'Order flow', run: () => this.rowSizePrompt() },
      { label: 'Soglia big trades nel nastro…', cat: 'Order flow', run: () => { const v = prompt('Quantità minima per evidenziare un trade (0 = automatico):', String(this.state.bigTradeMin)); if (v !== null) { this.state.bigTradeMin = parseFloat(v) || 0; this.save(); } } },
      { label: 'Scorciatoie da tastiera', cat: 'Aiuto', run: () => this.shortcuts() },
      { label: 'Spegni Kairos', cat: 'Applicazione', run: () => this.shutdown() },
    );
    picker('Cosa vuoi fare?', items, { grouped: true, width: 620 });
  }

  tfMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu(r.left, r.bottom + 4, [...TFS.map(tf => ({ label: tfLabel(tf), run: () => this.active.setTf(tf) })), '-',
      { label: 'Personalizzato…', hint: 'digita es. 7m', run: () => { const v = prompt('Timeframe (es. 7m, 2h, 45s, 3d):'); const tf = v ? parseTf(v) : null; if (tf) this.active.setTf(tf); } }]);
  }
  typeMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu(r.left, r.bottom + 4, TYPES.map(t => ({ label: t.name, run: () => { this.active.setType(t.id); this.syncTop(); if (t.id === 'footprint' && !this.active.sym?.trades) toast('Footprint non disponibile', 'Questo simbolo non ha trade: usa XAUUSD con flusso perpetual o XAUUSDT.', 'warn'); } })));
  }

  chartMenu(d: { x: number; y: number; price: number; pane: number }) {
    const c = this.active, dig = c.sym?.digits ?? 2;
    const onPrice: any[] = d.pane === 0 ? [
      { label: `Alert a ${fmtPrice(d.price, dig)}`, hint: 'Alt+clic', run: () => this.quickAlert(c, d.price) },
      { label: `Linea orizzontale a ${fmtPrice(d.price, dig)}`, run: () => { c.drawings.push({ id: uid(), type: 'hline', pts: [{ t: Date.now(), p: d.price }], color: c.theme.accent, width: 1.5 }); c.invalidate(); this.save(); } },
      '-'] : [];
    menu(d.x, d.y, [
      ...onPrice,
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
    const ind = c.inds.find(i => i.uid === u); if (!ind) return;
    const form = el('div', { class: 'form' });
    if (ind.def.desc) form.append(el('div', { class: 'muted' }, ind.def.desc));
    for (const inp of ind.def.inputs) {
      const v = ind.inputs[inp.key];
      let field: HTMLElement;
      const apply = (val: any) => c.updateIndicator(u, { [inp.key]: val });
      if (inp.type === 'bool') field = el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: v, onchange: (e: any) => apply(e.target.checked) }), inp.label);
      else if (inp.type === 'select') field = el('label', { class: 'field' }, el('span', {}, inp.label), el('select', { class: 'inp', onchange: (e: any) => apply(e.target.value) }, ...inp.options!.map(o => el('option', { value: o, selected: o === v }, o))));
      else if (inp.type === 'color') field = el('label', { class: 'field' }, el('span', {}, inp.label), el('input', { class: 'color-inp', type: 'color', value: /^#/.test(v) ? v : '#5B8CFF', oninput: (e: any) => apply(e.target.value) }));
      else field = el('label', { class: 'field' }, el('span', {}, inp.label), el('input', { class: 'inp num', type: 'number', value: v, step: inp.step ?? (inp.type === 'int' ? 1 : 'any'), min: inp.min, max: inp.max, onchange: (e: any) => { const n = parseFloat(e.target.value); if (isFinite(n)) apply(inp.type === 'int' ? Math.round(n) : n); } }));
      form.append(field);
    }
    if (!ind.def.inputs.length) form.append(el('div', { class: 'muted' }, 'Nessun parametro.'));
    modal(ind.def.name, form, el('div', { class: 'modal-f' },
      el('button', { class: 'btn', onclick: () => { c.removeIndicator(u); closeModals(); } }, 'Rimuovi'),
      el('button', { class: 'btn primary', onclick: () => closeModals() }, 'Fatto')), 420);
  }

  rowSizePrompt() {
    const c = this.active, v = prompt('Dimensione riga del footprint in punti di prezzo (0 = automatica):', String(c.rowSize || 0));
    if (v !== null) { c.rowSize = Math.max(0, parseFloat(v) || 0); c.fpCache.clear(); c.invalidate(); this.save(); }
  }

  shortcuts() {
    const rows: [string, string][] = [
      ['Ctrl+K', 'Cerca comandi'], ['lettere', 'Cerca simbolo'], ['numeri + Invio', 'Cambia timeframe (15 = 15m, 1h, 4h, 1d)'], ['/', 'Indicatori'],
      ['Rotella', 'Zoom; sull\'asse prezzi: scala verticale'], ['Shift + trascina', 'Righello rapido'], ['Alt + clic', 'Alert al prezzo'],
      ['Alt+T / H / V / R / F', 'Trend, orizzontale, verticale, rettangolo, Fibonacci'], ['Canc', 'Elimina disegno selezionato'], ['Esc', 'Annulla strumento / deseleziona'],
      ['Frecce', 'Scorri e zoom'], ['Fine', 'Torna all\'ultima barra'], ['Doppio clic sull\'asse', 'Scala automatica'], ['Ctrl+Shift+S', 'Screenshot'], ['Ctrl+Z', 'Annulla ultimo disegno'],
    ];
    modal('Scorciatoie da tastiera', el('div', { class: 'form' }, ...rows.map(([k, d]) => el('div', { style: 'display:flex;gap:12px' }, el('kbd', { style: 'min-width:140px;text-align:center' }, k), d))), undefined, 520);
  }

  toggleTheme() {
    this.state.theme = this.state.theme === 'terminal' ? 'graphite' : 'terminal';
    document.documentElement.dataset.theme = this.state.theme;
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
  async reloadAlerts() { this.alerts = await api.alerts(); this.pushAlerts(); this.openPanels.find(p => p.id === 'alerts')?.refresh?.(); }
  pushAlerts() { for (const c of this.charts) { c.alerts = this.alerts.filter(a => a.s === c.sym?.key); c.invalidate(); } }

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
      toast('🔔 Alert', txt, 'warn', 10000); beep(988, 160); setTimeout(() => beep(1318, 220), 180);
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
      if (/^[a-zA-Z]$/.test(k) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); this.symbolSearch(k); }
    });
  }
  closeTfPop() { this.tfPop?.remove(); this.tfPop = null; this.tfBuf = ''; }
}

const app = new App(); (window as any).kairos = app; app.init();
