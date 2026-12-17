/* Pannello Heatmap della liquidita': barra con sorgenti e finestre temporali, statistiche dal vivo, vista 2D stile
   Bookmap, paesaggio 3D, elenco degli eventi e impostazioni. Si monta in qualsiasi contenitore (dock, finestra
   flottante o finestra separata). */
import { el } from '../util';
import { EV_ICE, EV_LIQ, EV_PULL, EV_WALL, HeatData, type HMeta } from './data';
import { PALETTES, fmtQ } from './render';
import { DEFAULT_OPTS, HM_OPTS_VERSION, HeatView, type HeatEvent, type HeatOpts, type HeatStats } from './view';
import { Heat3D } from './view3d';
import { LOCALE } from '../i18n';

const VENUE: Record<string, string> = { bf: 'Binance Futures', bs: 'Binance Spot', by: 'Bybit' };
const EV_NAME: Record<number, string> = { [EV_ICE]: 'Iceberg', [EV_LIQ]: 'Liquidazione', [EV_PULL]: 'Muro ritirato', [EV_WALL]: 'Muro nuovo' };

function loadOpts(): HeatOpts {
  try {
    const o = JSON.parse(localStorage.getItem('kairos.hm.opts') || '{}');
    // impostazioni salvate con lo stile vecchio: riparto dai nuovi predefiniti, tengo solo lo spostamento spot dell'oro
    if (o.v !== HM_OPTS_VERSION) return { ...DEFAULT_OPTS, spotPx: o.spotPx } as HeatOpts;
    return { ...DEFAULT_OPTS, ...o };
  } catch { return { ...DEFAULT_OPTS }; }
}
const saveOpts = (o: HeatOpts) => { try { localStorage.setItem('kairos.hm.opts', JSON.stringify(o)); } catch { /* */ } };

export interface HeatPanelOpts { sources?: string[]; symKey?: string }

export function mountHeatmap(host: HTMLElement, po: HeatPanelOpts = {}) {
  const opts = loadOpts();
  const data = new HeatData();
  host.classList.add('hm');
  let tab: 'heat' | '3d' | 'ev' = 'heat';

  const chips = el('div', { class: 'hm-chips' });
  const winBtns = el('div', { class: 'hm-seg' });
  const liveBtn = el('button', { class: 'hm-live', title: 'Segui il tempo reale (doppio clic sulla heatmap)' }, 'Live');
  const tabs = el('div', { class: 'hm-seg tabs' });
  const setBtn = el('button', { class: 'hm-ic', title: 'Impostazioni della heatmap' }, 'Impostazioni');
  const bar = el('div', { class: 'hm-bar' }, chips, el('span', { class: 'flex1' }), winBtns, liveBtn, tabs, setBtn);
  const statsEl = el('div', { class: 'hm-stats' });
  const viewHost = el('div', { class: 'hm-host' });
  const host3d = el('div', { class: 'hm-host hidden' });
  const evHost = el('div', { class: 'hm-evs hidden' });
  const setEl = el('div', { class: 'hm-set hidden' });
  const body = el('div', { class: 'hm-body' }, viewHost, host3d, evHost, setEl);
  host.replaceChildren(bar, statsEl, body);

  const view = new HeatView(viewHost, data, opts);
  let v3: Heat3D | null = null;
  data.onChange = () => { view.invalidate(); };
  data.onMeta = () => drawChips();

  // ------------------------------------------------------------ sorgenti
  let keys: string[] = po.sources?.length ? po.sources : (() => { try { return JSON.parse(localStorage.getItem('kairos.hm.src') || 'null'); } catch { return null; } })() || ['bf:XAUUSDT', 'by:XAUUSDT'];
  const openSources = async (ks: string[]) => {
    keys = ks; try { localStorage.setItem('kairos.hm.src', JSON.stringify(ks)); } catch { /* */ }
    view.pMid = NaN; view.follow = true; view.autoP = true;
    await data.open(ks);
    view.invalidate();
    refreshBasis();
  };
  const drawChips = () => {
    chips.replaceChildren(...data.srcs.map(s => {
      const m = s.meta, ok = m.synced && m.state === 'live';
      return el('button', { class: 'hm-chip' + (s.on ? ' on' : ''), title: `${m.venue} ${m.sym} · ${m.levels} livelli nel book · ${m.message || m.state}${m.always ? ' · registrata sempre' : ''}\nClic: includi/escludi dalla somma`, onclick: () => { s.on = !s.on; drawChips(); view.invalidate(); v3?.invalidate(); } },
        el('span', { class: 'dot ' + (ok ? 'ok' : m.state === 'error' ? 'err' : 'wait') }), el('b', {}, m.sym), el('span', { class: 'v' }, VENUE[m.src.split(':')[0]] || m.venue),
        m.always ? el('span', { class: 'rec', title: 'Registrata anche a pannello chiuso' }, 'REC') : null);
    }), el('button', { class: 'hm-chip add', title: 'Cambia mercato o aggiungi una venue', onclick: (e: MouseEvent) => pickSource(e.currentTarget as HTMLElement) }, '＋ Mercato'));
  };
  const pickSource = async (anchor: HTMLElement) => {
    document.querySelectorAll('.hm-pop').forEach(x => x.remove());
    const inp = el('input', { class: 'inp', placeholder: 'Cerca: BTC, ETH, SOL, XAU…', autocomplete: 'off' }) as HTMLInputElement;
    const list = el('div', { class: 'hm-pop-list' });
    const pop = el('div', { class: 'hm-pop' }, inp, list);
    const r = anchor.getBoundingClientRect(), hr = host.getBoundingClientRect();
    pop.style.left = Math.min(r.left - hr.left, hr.width - 340) + 'px'; pop.style.top = r.bottom - hr.top + 4 + 'px';
    host.append(pop);
    const close = (e: MouseEvent) => { if (!pop.contains(e.target as Node)) { pop.remove(); removeEventListener('mousedown', close, true); } };
    setTimeout(() => addEventListener('mousedown', close, true));
    const load = async () => {
      const res = await fetch(`/api/heatmap/sources?q=${encodeURIComponent(inp.value)}`).then(r => r.json()).catch(() => ({ list: [] }));
      const preset = [{ t: 'Oro · Binance + Bybit insieme', ks: ['bf:XAUUSDT', 'by:XAUUSDT'] }, { t: 'Bitcoin · Binance + Bybit insieme', ks: ['bf:BTCUSDT', 'by:BTCUSDT'] }, { t: 'Ethereum · Binance + Bybit insieme', ks: ['bf:ETHUSDT', 'by:ETHUSDT'] }];
      list.replaceChildren(
        el('div', { class: 'hm-pop-h' }, 'Book aggregati'),
        ...preset.map(p => el('div', { class: 'hm-pop-row', onclick: () => { pop.remove(); openSources(p.ks); } }, el('span', {}, p.t), el('span', { class: 'muted' }, 'apri'))),
        el('div', { class: 'hm-pop-h' }, 'Singole venue'),
        ...res.list.map((x: any) => {
          const has = keys.includes(x.src);
          return el('div', { class: 'hm-pop-row' },
            el('span', {}, el('b', {}, x.sym), ' ', el('span', { class: 'muted' }, VENUE[x.src.split(':')[0]])),
            el('span', { class: 'flex1' }),
            el('button', { class: 'btn sm', onclick: () => { pop.remove(); openSources([x.src]); } }, 'Apri'),
            el('button', { class: 'btn sm', title: 'Somma questa venue a quelle aperte (stesso simbolo)', onclick: () => { pop.remove(); if (!has) openSources([...keys, x.src]); } }, has ? '✓' : '＋'));
        }));
    };
    let tmr: any; inp.oninput = () => { clearTimeout(tmr); tmr = setTimeout(load, 150); };
    load(); inp.focus();
  };

  // ------------------------------------------------------------ finestre temporali e schede
  const WINS: [string, number][] = [['1m', 60e3], ['5m', 300e3], ['15m', 900e3], ['1h', 3600e3], ['4h', 4 * 3600e3], ['12h', 12 * 3600e3], ['1D', 86400e3]];
  const drawWins = () => {
    const L = view.layout(), cur = view.tpp * L.heatW;
    winBtns.replaceChildren(...WINS.map(([l, ms]) => el('button', { class: Math.abs(Math.log(cur / ms)) < 0.25 ? 'on' : '', onclick: () => { view.setWindow(ms); drawWins(); } }, l)));
    liveBtn.classList.toggle('on', view.follow);
  };
  view.onView = () => { drawWins(); };
  liveBtn.onclick = () => { view.reset(); drawWins(); };
  const setTab = (t: typeof tab) => {
    tab = t;
    viewHost.classList.toggle('hidden', t !== 'heat');
    host3d.classList.toggle('hidden', t !== '3d');
    evHost.classList.toggle('hidden', t !== 'ev');
    if (t === '3d' && !v3) { v3 = new Heat3D(host3d, data); v3.palette = opts.palette; }
    if (t === '3d') build3d();
    if (t === 'ev') drawEvents();
    tabs.replaceChildren(...([['heat', 'Heatmap'], ['3d', '3D'], ['ev', 'Eventi']] as const).map(([k, l]) => el('button', { class: k === tab ? 'on' : '', onclick: () => setTab(k) }, l)));
    if (t === 'heat') view.invalidate();
  };
  const build3d = () => {
    if (!v3) return;
    const L = view.layout();
    v3.palette = opts.palette; v3.gamma = Math.max(0.7, opts.gamma);
    v3.build(view.tOf(0, L), view.tOf(L.heatW, L), view.pOf(L.mainH, L), view.pOf(0, L), view.digits);
  };
  // la vista 2D calcola anche quando e' nascosta? no: ridisegna solo se visibile; il 3D si aggiorna ogni secondo
  const t3 = setInterval(() => { if (tab === '3d') { if (view.follow) view.tEnd = Date.now() + 40 * view.tpp; build3d(); } }, 1000);

  // ------------------------------------------------------------ statistiche
  // riga di stato compatta: solo i numeri che servono mentre si legge il book
  const cell = (k: string, v: string | Node, cls = '', title = '') => el('span', { class: 'hm-st ' + cls, title }, el('span', { class: 'k' }, k), el('span', { class: 'v' }, v));
  let lastStats = 0;
  view.onStats = (s: HeatStats, ev: HeatEvent[]) => {
    if (Date.now() - lastStats < 400) return; lastStats = Date.now();
    const d = view.digits, sh = opts.shift, pf = (p: number) => (p + sh).toFixed(d);
    const imbPct = Math.round(s.imb * 100);
    statsEl.replaceChildren(
      cell('Bid', pf(s.bid), 'up'), cell('Ask', pf(s.ask), 'down'), cell('Spread', s.spread.toFixed(d)),
      cell('Imb ±0,25%', `${imbPct > 0 ? '+' : ''}${imbPct}%`, imbPct >= 0 ? 'up' : 'down', `Book entro ±0,25%: ${fmtQ(s.depB)} bid / ${fmtQ(s.depA)} ask`),
      cell('Δ vista', (s.cvd >= 0 ? '+' : '') + fmtQ(s.cvd), s.cvd >= 0 ? 'up' : 'down', `Acquisti ${fmtQ(s.buy)} · vendite ${fmtQ(s.sell)} nella finestra visibile`),
      cell('Muro bid', s.maxBidWall ? `${fmtQ(s.maxBidWall[1])} @ ${pf(s.maxBidWall[0])}` : '—'),
      cell('Muro ask', s.maxAskWall ? `${fmtQ(s.maxAskWall[1])} @ ${pf(s.maxAskWall[0])}` : '—'),
      s.ice ? cell('Iceberg', String(s.ice), 'ice', 'Livelli dove si è scambiato molto più di quanto il book mostrasse') : '',
      s.pulls ? cell('Ritirati', String(s.pulls), '', 'Ordini grandi tolti senza essere eseguiti') : '',
    );
    if (tab === 'ev') drawEvents(ev);
  };

  // ------------------------------------------------------------ eventi
  const drawEvents = (ev = view.events) => {
    const d = view.digits, rows = [...ev].reverse().slice(0, 300);
    evHost.replaceChildren(el('div', { class: 'hm-ev-h' }, el('span', {}, `Eventi nella finestra visibile (${ev.length})`), el('span', { class: 'flex1' }), el('span', { class: 'muted' }, 'clic per vederlo sulla heatmap')),
      el('div', { class: 'hm-ev-row head' }, el('span', {}, 'Ora'), el('span', {}, 'Evento'), el('span', {}, 'Lato'), el('span', { class: 'r' }, 'Prezzo'), el('span', { class: 'r' }, 'Quantità')),
      ...rows.map(e => {
        const dt = new Date(e.t), side = e.k === EV_LIQ ? (e.s < 0 ? 'long liquidato' : 'short liquidato') : e.s > 0 ? 'bid' : 'ask';
        return el('div', { class: 'hm-ev-row k' + e.k, onclick: () => { setTab('heat'); view.jump(e.t, e.p); } },
          el('span', { class: 'num muted' }, dt.toLocaleTimeString(LOCALE)), el('span', { class: 'ek' }, EV_NAME[e.k] || '—'), el('span', { class: (e.k === EV_LIQ ? e.s > 0 : e.s > 0) ? 'up' : 'down' }, side),
          el('span', { class: 'num r' }, (e.p + opts.shift).toFixed(d)), el('span', { class: 'num r' }, fmtQ(e.q)));
      }));
  };

  // ------------------------------------------------------------ impostazioni
  const changed = () => { saveOpts(opts); view.invalidate(); if (v3) { v3.palette = opts.palette; v3.gamma = opts.gamma; build3d(); } };
  const rng = (label: string, key: keyof HeatOpts, min: number, max: number, step: number, fmt = (v: number) => String(v), hint = '') => {
    const out = el('span', { class: 'num' }, fmt(opts[key] as number));
    const r = el('input', { type: 'range', min, max, step, value: String(opts[key]) }) as HTMLInputElement;
    r.oninput = () => { (opts as any)[key] = +r.value; out.textContent = fmt(+r.value); changed(); };
    return el('label', { class: 'hm-row', title: hint }, el('span', {}, label), r, out);
  };
  const chk = (label: string, key: keyof HeatOpts, hint = '') => {
    const c = el('input', { type: 'checkbox' }) as HTMLInputElement; c.checked = !!opts[key];
    c.onchange = () => { (opts as any)[key] = c.checked; changed(); };
    return el('label', { class: 'hm-chk', title: hint }, c, el('span', {}, label));
  };
  let basisT: any;
  const refreshBasis = async () => {
    clearInterval(basisT);
    const sym = data.srcs[0]?.meta.sym || '';
    if (!(opts as any).spotPx || !sym.startsWith('XAU')) { if (opts.shift) { opts.shift = 0; changed(); } return; }
    const upd = async () => {
      try {
        const st = await fetch('/api/status').then(r => r.json());
        const vals = Object.entries(st.basis || {}).filter(([k]) => /XAUUSD\|(binance|bybit):XAUUSDT/.test(k)).map(([, v]) => v as number).filter(v => isFinite(v));
        opts.shift = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0; view.invalidate();
      } catch { /* */ }
    };
    upd(); basisT = setInterval(upd, 5000);
  };
  const spotChk = el('input', { type: 'checkbox' }) as HTMLInputElement; spotChk.checked = !!(opts as any).spotPx;
  spotChk.onchange = () => { (opts as any).spotPx = spotChk.checked; saveOpts(opts); refreshBasis(); };
  const buildSettings = () => {
    setEl.replaceChildren();
    const pal = el('select', { class: 'inp' }, ...Object.entries(PALETTES).map(([k, p]) => el('option', { value: k, selected: k === opts.palette ? '' : undefined }, p.name))) as HTMLSelectElement;
    pal.onchange = () => { opts.palette = pal.value; changed(); };
    const cells = el('select', { class: 'inp' }, ...[1, 2, 3, 4].map(v => el('option', { value: String(v), selected: v === opts.cellW ? '' : undefined }, `${v} px`))) as HTMLSelectElement;
    cells.onchange = () => { opts.cellW = +cells.value; changed(); };
    setEl.append(
      el('div', { class: 'hm-set-h' }, 'Heatmap'),
    chk('Solo i livelli importanti', 'levelsOnly', 'Mostra solo gli ordini grandi rispetto alla liquidità tipica del momento e nasconde il resto del book'),
    rng('Soglia dei livelli', 'levelMult', 1.5, 10, 0.5, v => v.toFixed(1) + '×', 'Un livello si vede se supera questo multiplo della liquidità mediana del book in quell\'istante'),
      el('label', { class: 'hm-row' }, el('span', {}, 'Colori'), pal),
      rng('Contrasto', 'gamma', 0.25, 1.5, 0.01, v => v.toFixed(2), 'Più basso = si vedono anche gli ordini piccoli'),
      rng('Saturazione', 'cut', 90, 100, 0.1, v => v.toFixed(1) + '°', 'Percentile delle celle che diventa il colore massimo'),
      rng('Soglia minima', 'floor', 0, 20, 0.5, v => v + '%', 'Nasconde la liquidità sotto questa percentuale del massimo'),
      chk('Saturazione automatica', 'auto'), chk('Sfumata (smussa le celle)', 'smooth'),
      el('label', { class: 'hm-row' }, el('span', {}, 'Dettaglio celle'), cells),
      el('button', { class: 'btn sm', style: 'margin-top:6px', onclick: () => { Object.assign(opts, { ...DEFAULT_OPTS, spotPx: (opts as any).spotPx, shift: opts.shift }); saveOpts(opts); changed(); buildSettings(); } }, 'Ripristina i predefiniti'),
      el('div', { class: 'hm-set-h' }, 'Bolle dei volumi'),
      chk('Mostra le bolle dei volumi', 'bubbles'), (() => {
        const sel = el('select', { class: 'inp' }, el('option', { value: 'flat', selected: opts.bubbleStyle !== '3d' ? '' : undefined }, 'Piatte'), el('option', { value: '3d', selected: opts.bubbleStyle === '3d' ? '' : undefined }, 'Sfere 3D')) as HTMLSelectElement;
        sel.onchange = () => { opts.bubbleStyle = sel.value as any; changed(); };
        return el('label', { class: 'hm-row' }, el('span', {}, 'Stile'), sel);
      })(), rng('Filtro (percentile)', 'bubbleMin', 0, 99, 1, v => v + '°', 'Mostra solo le bolle sopra questo percentile di volume'),
      rng('Dimensione', 'bubbleScale', 0.4, 2.5, 0.05, v => v.toFixed(2) + '×'), chk('Volume sulle bolle grandi', 'bubbleLabels'),
      el('div', { class: 'hm-set-h' }, 'Sul grafico'),
      chk('Best bid e best ask', 'bbo'), chk('Iceberg', 'ice'), chk('Liquidazioni', 'liq'), chk('Muri ritirati (spoofing)', 'spoof'), chk('Muri nuovi e muri attuali', 'walls'),
      el('div', { class: 'hm-set-h' }, 'Colonne e riquadri'),
      chk('Book attuale (DOM)', 'dom'), chk('Book cumulato', 'cumDom'), chk('Profilo dei volumi', 'profile'),
      chk('Volume aggressivo e CVD', 'subVol'), chk('Imbalance del book', 'subImb'), chk('Liquidità ritirata', 'subPull'),
      el('div', { class: 'hm-set-h' }, 'Prezzi'),
      el('label', { class: 'hm-chk', title: 'Sposta le etichette dei prezzi della basis tra perpetual e oro spot' }, spotChk, el('span', {}, 'Oro: mostra i prezzi XAUUSD spot (basis)')),
      el('div', { class: 'hm-set-f muted' }, 'Rotella: zoom del tempo · Maiusc+rotella o rotella sui prezzi: zoom del prezzo · Trascina: sposta · Doppio clic: torna al live'),
    );
  };
  buildSettings();
  setBtn.onclick = () => { setEl.classList.toggle('hidden'); setBtn.classList.toggle('on', !setEl.classList.contains('hidden')); };

  setTab('heat'); drawWins();
  openSources(keys);
  return {
    data, view,
    setSources: (ks: string[]) => openSources(ks),
    destroy: () => { clearInterval(t3); clearInterval(basisT); data.close(); view.destroy(); v3?.destroy(); host.innerHTML = ''; host.classList.remove('hm'); },
  };
}
export type HeatPanel = ReturnType<typeof mountHeatmap>;
export type { HMeta };
