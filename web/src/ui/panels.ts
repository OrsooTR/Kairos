/* Pannelli laterali: watchlist, DOM, time & sales, alert, dati. */
import { api, stream } from '../api';
import type { Alert, BookSnap, SymbolInfo } from '../types';
import { el, fmtNum, fmtPrice, fmtTime, fmtVol, icon } from '../util';
import { picker, toast } from './overlays';
import { alpacaBox } from './alpaca';
import { symIcon } from './symicon';
import { LOCALE } from '../i18n';

export interface PanelCtx {
  symbols: () => SymbolInfo[];
  active: () => SymbolInfo | null;
  open: (key: string) => void;
  watch: () => string[];
  searchSym?: (onPick: (it: { key: string }) => void, title: string) => void;
  setWatch: (w: string[]) => void;
  alerts: () => Alert[];
  reloadAlerts: () => Promise<void>;
  lastPrice: (key: string) => number;
  status: () => any;
  basis: (sym: SymbolInfo) => number;
  bigMin: () => number;
  reloadSpot: () => Promise<void>;
}

export interface Panel { id: string; title: string; icon: string; mount(b: HTMLElement, h: HTMLElement): void; unmount(): void; refresh?(): void; }

const fmtFor = (s: SymbolInfo | null) => (p: number) => fmtPrice(p, s?.digits ?? 2);

// ------------------------------------------------------------------ watchlist
/** Gruppi della watchlist per categoria di asset. */
export const WL_GROUPS: [string, string][] = [
  ['fx', 'Forex'], ['cmd', 'Materie prime'], ['idx', 'Indici e macro'], ['cry', 'Crypto'], ['stk', 'Azioni ed ETF'],
  ['f-idx', 'Futures su indici'], ['f-met', 'Futures sui metalli'], ['f-en', 'Futures sull\'energia'], ['f-rate', 'Futures sui tassi'],
  ['f-fx', 'Futures sulle valute'], ['f-ag', 'Futures agricoli'], ['f-cry', 'Futures crypto'], ['other', 'Altro'],
];
const FUT_ROOT: Record<string, string> = {};
for (const [g, roots] of [
  ['f-idx', 'ES MES NQ MNQ YM MYM RTY M2K EMD NKD FDAX FESX'], ['f-met', 'GC MGC SI SIL HG MHG PL PA'], ['f-en', 'CL MCL QM NG QG RB HO BZ'],
  ['f-rate', 'ZN ZB ZF ZT UB TN SR3 GE'], ['f-fx', '6E 6J 6B 6A 6C 6S 6N M6E M6A E7 J7 DX'], ['f-ag', 'ZC ZS ZW ZM ZL KE LE HE GF'], ['f-cry', 'BTC MBT ETH MET'],
] as const) for (const r of roots.split(' ')) FUT_ROOT[r] = g;
export function wlGroup(s: SymbolInfo): string {
  if (s.cat === 'future') return FUT_ROOT[(s as any).root || ''] || 'other';
  if (/^X(AU|AG|PT|PD)/.test(s.name.toUpperCase())) return 'cmd';     // oro e argento anche dai perpetual crypto
  switch (s.cat) {
    case 'fx': return 'fx';
    case 'metal': case 'commodity': return 'cmd';
    case 'index': case 'macro': case 'bond': return 'idx';
    case 'crypto': case 'perp': return 'cry';
    case 'stock': case 'etf': return 'stk';
  }
  return 'other';
}
const wlClosed: Set<string> = (() => { try { return new Set(JSON.parse(localStorage.getItem('kairos.wl.closed') || '[]')); } catch { return new Set<string>(); } })();

export function watchlist(ctx: PanelCtx): Panel {
  let body: HTMLElement, last: Record<string, any[]> = {}, off: any, prev: Record<string, number> = {};
  const subs = new Set<string>();
  // i simboli in watchlist restano "seguiti": i feed su richiesta li tengono collegati
  const syncSubs = () => {
    const want = new Set(ctx.watch());
    for (const k of want) if (!subs.has(k)) { stream.sub(k); subs.add(k); }
    for (const k of [...subs]) if (!want.has(k)) { stream.unsub(k); subs.delete(k); }
  };
  const draw = () => {
    if (!body) return;
    syncSubs();
    const syms = ctx.symbols(), act = ctx.active()?.key;
    const rows: HTMLElement[] = [el('div', { class: 'thead wl-grid' }, el('span', {}, 'Simbolo'), el('span', { class: 'r' }, 'Ultimo'), el('span', { class: 'r' }, 'Var %'))];
    // simboli raggruppati per categoria di asset, nell'ordine della lista dentro ogni gruppo
    const groups = new Map<string, string[]>();
    for (const key of ctx.watch()) {
      const s = syms.find(x => x.key === key); if (!s) continue;
      const g = wlGroup(s);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(key);
    }
    const order = WL_GROUPS.map(g => g[0]).filter(g => groups.has(g));
    for (const g of order) {
      const keys = groups.get(g)!, closed = wlClosed.has(g);
      const hdr = el('div', { class: 'wl-grp' + (closed ? ' closed' : ''), onclick: () => { closed ? wlClosed.delete(g) : wlClosed.add(g); try { localStorage.setItem('kairos.wl.closed', JSON.stringify([...wlClosed])); } catch { /* */ } draw(); } },
        el('span', { class: 'car' }, closed ? '▸' : '▾'), el('span', {}, WL_GROUPS.find(x => x[0] === g)![1]), el('span', { class: 'n' }, String(keys.length)));
      rows.push(hdr);
      if (closed) continue;
      for (const key of keys) {
        const s = syms.find(x => x.key === key)!;
        const w = last[key], f = fmtFor(s);
        const tick = w && prev[key] !== undefined && w[0] !== prev[key] ? (w[0] > prev[key] ? ' qflash-up' : ' qflash-dn') : '';
        if (w) prev[key] = w[0];
        const row = el('div', { class: 'wl-row' + (key === act ? ' cur' : ''), onclick: () => ctx.open(key), title: s.desc },
          el('div', {}, s.icon ? el('span', { class: 'wl-ico', html: symIcon(s.icon, 16) }) : null, el('span', { class: 'nm' }, s.name), el('span', { class: 'vn' }, s.venue)),
          el('div', { class: 'px num' + tick }, w ? f(w[0]) : '—'),
          el('div', { class: 'ch num ' + (w ? (w[1] >= 0 ? 'up' : 'down') : 'muted') }, w ? `${w[1] >= 0 ? '+' : ''}${fmtNum(w[1], 2)}` : ''));
        row.addEventListener('contextmenu', e => { e.preventDefault(); ctx.setWatch(ctx.watch().filter(k => k !== key)); draw(); });
        rows.push(row);
      }
    }
    if (!ctx.watch().length) rows.push(el('div', { class: 'form muted' }, 'Lista vuota: aggiungi simboli con +'));
    body.replaceChildren(...rows);
  };
  return {
    id: 'watch', title: 'Watchlist', icon: 'list',
    mount(b, h) {
      body = b;
      h.append(el('button', { class: 'tb-btn', title: 'Aggiungi simbolo', html: '+', onclick: () => ctx.searchSym
        ? ctx.searchSym(it => { if (!ctx.watch().includes(it.key)) ctx.setWatch([...ctx.watch(), it.key]); setTimeout(draw, 300); }, 'Aggiungi alla watchlist')
        : picker('Aggiungi alla watchlist…', ctx.symbols().map(s => ({ label: s.name, desc: s.desc, hint: s.venue, run: () => { if (!ctx.watch().includes(s.key)) ctx.setWatch([...ctx.watch(), s.key]); draw(); } }))) }));
      const f = (w: any) => { last = { ...last, ...w }; draw(); };
      stream.watchL.add(f); off = () => stream.watchL.delete(f);
      draw();
    },
    unmount() { off?.(); for (const k of subs) stream.unsub(k); subs.clear(); },
    refresh: draw,
  };
}

// ------------------------------------------------------------------------ DOM
export function domPanel(ctx: PanelCtx): Panel {
  let body: HTMLElement, head: HTMLElement, off: any, snap: BookSnap | null = null, sym: SymbolInfo | null = null, timer: any, lastT = 0;
  const bind = () => {
    off?.(); off = null; snap = null; lastT = 0; sym = ctx.active();
    const key = sym ? (sym.book ? sym.key : sym.book_from) : null;
    head.querySelector('.src')!.textContent = key ? key.split(':')[0].toUpperCase() + ' ' + key.split(':')[1] + (sym && !sym.book ? ' +BASIS' : '') : '';
    if (!key) { body.replaceChildren(el('div', { class: 'form muted' }, 'Nessun book per questo simbolo. Il book reale dell\'oro arriva dai perpetual XAUUSDT di Binance e Bybit.')); return; }
    body.replaceChildren(el('div', { class: 'form muted' }, 'In attesa del book…'));
    off = stream.onBook(key, b => { snap = b; });
  };
  const draw = () => {
    if (!snap || !body || snap.t === lastT) return;
    lastT = snap.t;
    const shift = sym && !sym.book ? ctx.basis(sym) : 0, f = fmtFor(sym);
    const n = Math.max(6, Math.floor((body.clientHeight - 40) / 17 / 2));
    const asksAsc = snap.asks.slice(0, n), bids = snap.bids.slice(0, n);
    const cumA: number[] = []; asksAsc.reduce((s, x, i) => (cumA[i] = s + x[1]), 0);
    const cumB: number[] = []; bids.reduce((s, x, i) => (cumB[i] = s + x[1]), 0);
    const max = Math.max(1e-9, ...asksAsc.map(a => a[1]), ...bids.map(b => b[1]));
    const sizes = [...asksAsc, ...bids].map(x => x[1]).sort((a, b) => a - b), bigQ = sizes[Math.floor(sizes.length * 0.9)] || Infinity;
    const rows: HTMLElement[] = [el('div', { class: 'thead dom-grid' }, el('span', {}, 'Cum'), el('span', {}, 'Bid'), el('span', {}, 'Prezzo'), el('span', {}, 'Ask'), el('span', {}, 'Cum'))];
    const mk = (p: number, q: number, cum: number, side: 'b' | 'a') => el('div', { class: 'dom-row' + (q >= bigQ ? ' big' : '') },
      el('div', { class: 'bc' }, side === 'b' ? fmtVol(cum) : ''),
      el('div', { class: 'b' }, side === 'b' ? el('div', { class: 'bar', style: `width:${(q / max) * 100}%` }) : null, side === 'b' ? fmtVol(q) : ''),
      el('div', { class: 'p' }, f(p + shift)),
      el('div', { class: 'a' }, side === 'a' ? el('div', { class: 'bar', style: `width:${(q / max) * 100}%` }) : null, side === 'a' ? fmtVol(q) : ''),
      el('div', { class: 'ac' }, side === 'a' ? fmtVol(cum) : ''));
    for (let i = asksAsc.length - 1; i >= 0; i--) rows.push(mk(asksAsc[i][0], asksAsc[i][1], cumA[i], 'a'));
    if (asksAsc.length && bids.length) {
      const sp = asksAsc[0][0] - bids[0][0];
      const imb = (cumB[cumB.length - 1] - cumA[cumA.length - 1]) / Math.max(1e-9, cumB[cumB.length - 1] + cumA[cumA.length - 1]);
      rows.push(el('div', { class: 'dom-row spread' }, el('div', { class: 'bc' }, 'SPR'), el('div', { class: 'b' }, fmtNum(sp, sym?.digits ?? 2)), el('div', { class: 'p' }, f((asksAsc[0][0] + bids[0][0]) / 2 + shift)),
        el('div', { class: 'a ' + (imb >= 0 ? 'up' : 'down'), title: 'Squilibrio del book: (bid - ask) / totale' }, `${imb >= 0 ? '+' : ''}${fmtNum(imb * 100, 0)}%`), el('div', { class: 'ac' }, 'IMB')));
    }
    bids.forEach((b, i) => rows.push(mk(b[0], b[1], cumB[i], 'b')));
    body.replaceChildren(...rows);
  };
  return {
    id: 'dom', title: 'Depth of market', icon: 'book',
    mount(b, h) { body = b; body.classList.add('dom'); head = h; h.append(el('span', { class: 'src' })); bind(); timer = setInterval(draw, 120); },
    unmount() { off?.(); clearInterval(timer); },
    refresh() { bind(); },
  };
}

// ------------------------------------------------------------------- tape
export function tapePanel(ctx: PanelCtx): Panel {
  let body: HTMLElement, head: HTMLElement, off: any, sym: SymbolInfo | null = null, rows: [number, number, number, number][] = [], dirty = false, timer: any;
  const sizes: number[] = [];
  const bind = () => {
    off?.(); off = null; rows = []; sym = ctx.active();
    head.querySelector('.src')!.textContent = sym ? `${sym.name}${sym.flow.length ? ' FLOW' : ''}` : '';
    if (!sym?.trades) { body.replaceChildren(el('div', { class: 'form muted' }, 'Questo simbolo ha solo quote. Apri XAUUSD spot (flusso dei perpetual) o XAUUSDT.')); return; }
    body.replaceChildren(el('div', { class: 'thead tape-grid' }, el('span', {}, 'Ora'), el('span', {}, 'Prezzo'), el('span', { style: 'text-align:right' }, 'Qtà'), el('span', { style: 'text-align:right' }, 'Lato')));
    off = stream.onTrade(sym.key, (t, p, q, s) => { rows.unshift([t, p, q, s]); sizes.push(q); if (sizes.length > 4000) sizes.splice(0, 1000); if (rows.length > 300) rows.length = 300; dirty = true; });
  };
  const draw = () => {
    if (!dirty || !body) return; dirty = false;
    let big = ctx.bigMin();
    if (!big && sizes.length > 50) { const s = [...sizes].sort((a, b) => a - b); big = s[Math.floor(s.length * 0.98)]; }
    const f = fmtFor(sym);
    body.replaceChildren(el('div', { class: 'thead tape-grid' }, el('span', {}, 'Ora'), el('span', {}, 'Prezzo'), el('span', { style: 'text-align:right' }, 'Qtà'), el('span', { style: 'text-align:right' }, 'Lato')),
      ...rows.slice(0, 150).map(([t, p, q, s]) => el('div', { class: `tape-row num ${s > 0 ? 'buy' : 'sell'}${big && q >= big ? ' big' : ''}` },
        el('span', { class: 'muted' }, fmtTime(t, true)), el('span', {}, f(p)), el('span', { style: 'text-align:right' }, fmtVol(q)), el('span', { class: 's' }, s > 0 ? 'BUY' : 'SELL'))));
  };
  return {
    id: 'tape', title: 'Time & sales', icon: 'tape',
    mount(b, h) { body = b; head = h; h.append(el('span', { class: 'src' })); bind(); timer = setInterval(draw, 120); },
    unmount() { off?.(); clearInterval(timer); },
    refresh() { bind(); },
  };
}

// ------------------------------------------------------------------- alert
export function alertsPanel(ctx: PanelCtx): Panel {
  let body: HTMLElement;
  const draw = () => {
    if (!body) return;
    const sym = ctx.active(), syms = ctx.symbols();
    const price = el('input', { class: 'inp num', type: 'number', step: 'any', value: sym ? String(ctx.lastPrice(sym.key) || '') : '' }) as HTMLInputElement;
    const cond = el('select', { class: 'inp' }, el('option', { value: 'cross' }, 'Attraversa'), el('option', { value: 'above' }, 'Sale sopra'), el('option', { value: 'below' }, 'Scende sotto')) as HTMLSelectElement;
    const msg = el('input', { class: 'inp', placeholder: 'Messaggio (facoltativo)' }) as HTMLInputElement;
    const rep = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const form = el('div', { class: 'form' },
      el('div', { class: 'muted2' }, sym ? `Nuovo alert su ${sym.name} ${sym.venue}` : 'Apri un simbolo'),
      el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, 'Prezzo'), price), el('label', { class: 'field' }, el('span', {}, 'Condizione'), cond)),
      msg, el('label', { class: 'chk' }, rep, 'Ripeti ogni volta'),
      el('button', { class: 'btn primary', onclick: async () => {
        if (!sym || !isFinite(parseFloat(price.value))) return;
        await api.addAlert({ s: sym.key, price: parseFloat(price.value), cond: cond.value, msg: msg.value, repeat: rep.checked });
        await ctx.reloadAlerts(); draw(); toast('Alert creato', `${sym.name} ${cond.selectedOptions[0].text.toLowerCase()} ${price.value}`, 'ok');
      } }, 'Crea alert'),
      el('div', { class: 'muted', style: 'font-size:11.5px' }, 'Scorciatoia: Alt + clic sul grafico. Gli alert girano sul server e scattano anche con la finestra chiusa; per Telegram compila bot_token e chat_id in config.json.'),
      'Notification' in window && Notification.permission !== 'granted' ? el('button', { class: 'btn sm', onclick: () => Notification.requestPermission().then(draw) }, 'Attiva notifiche di Windows') : null);
    const list = ctx.alerts().slice().sort((a, b) => Number(b.active) - Number(a.active) || b.created - a.created).map(a => {
      const s = syms.find(x => x.key === a.s);
      return el('div', { class: 'al-row' },
        el('div', {}, el('div', {}, el('b', {}, s?.name || a.s), ' ', el('span', { class: 'muted' }, s?.venue || ''), ' ', a.cond === 'above' ? '≥' : a.cond === 'below' ? '≤' : '⇄', ' ',
          a.type === 'ind' ? el('span', {}, `${a.label || a.ind?.id || 'indicatore'}${a.target === 'value' ? ' vs ' + a.value : ''} · ${a.tf ? (a.tf >= 3600 ? a.tf / 3600 + 'h' : a.tf / 60 + 'm') : ''}`)
            : a.type === 'line' ? el('span', {}, 'trendline ', el('span', { class: 'num' }, fmtPrice(a.price, s?.digits ?? 2)))
            : el('span', { class: 'num' }, fmtPrice(a.price, s?.digits ?? 2))),
          el('div', { class: 'meta' }, a.active ? 'attivo' : a.fired ? `scattato ${new Date(a.fired).toLocaleString(LOCALE)}` : 'disattivato', a.msg ? ' · ' + a.msg : '')),
        el('div', { style: 'display:flex;gap:4px;align-items:center' },
          el('button', { class: 'btn sm', onclick: async () => { await api.updAlert(a.id, { active: !a.active }); await ctx.reloadAlerts(); draw(); } }, a.active ? 'Pausa' : 'Riattiva'),
          el('button', { class: 'btn sm', title: 'Elimina', onclick: async () => { await api.delAlert(a.id); await ctx.reloadAlerts(); draw(); } }, '✕')));
    });
    body.replaceChildren(form, ...list);
  };
  return { id: 'alerts', title: 'Alert', icon: 'bell', mount(b) { body = b; draw(); }, unmount() { /* */ }, refresh: draw };
}

// ------------------------------------------------------------------- dati
const FEED_NAMES: Record<string, string> = { spot: 'XAUUSD spot', binance: 'Binance XAUUSDT perpetual', bybit: 'Bybit XAUUSDT perpetual', demo: 'Demo simulato' };
const STATE_IT: Record<string, string> = { live: 'connesso', connecting: 'connessione…', error: 'errore', off: 'non attivo', idle: 'pronto', closed: 'chiuso' };

export function dataPanel(ctx: PanelCtx): Panel {
  let body: HTMLElement, timer: any, busy = false;
  const token = el('input', { class: 'inp', type: 'password', placeholder: 'Incolla qui il token API di OANDA', autocomplete: 'off' }) as HTMLInputElement;
  const env = el('select', { class: 'inp' }, el('option', { value: 'practice' }, 'Conto demo (practice)'), el('option', { value: 'live' }, 'Conto reale (live)')) as HTMLSelectElement;
  const days = el('input', { class: 'inp', type: 'number', min: '1', max: '3650', value: '90' }) as HTMLInputElement;
  const oandaBox = el('div'), dlBox = el('div');
  const alpBox = el('div', { class: 'feed-card' }, el('div', { class: 't' }, 'Alpaca · opzioni GLD con IV e greche (gratis)'), alpacaBox());
  const connect = async () => {
    if (!token.value.trim() || busy) return;
    busy = true; draw();
    try {
      const r = await api.oanda(token.value.trim(), env.value);
      token.value = '';
      toast('OANDA collegato', `Conto ${r.account} (${r.env === 'live' ? 'reale' : 'demo'}): XAUUSD ora arriva in streaming tick per tick.`, 'ok', 7000);
      await ctx.reloadSpot();
    } catch (e: any) {
      toast('OANDA non collegato', String(e.message || e).replace(/^\d+ /, '').slice(0, 200), 'err', 9000);
    } finally { busy = false; draw(); }
  };
  const draw = () => {
    if (!body) return;
    const st = ctx.status() || {}, feeds = st.feeds || {}, spot = feeds.spot || {};
    const cards = Object.entries(feeds).map(([k, f]: [string, any]) => el('div', { class: 'feed-card ' + f.state },
      el('div', { class: 't' }, el('span', { class: `dot ${f.state}` }), FEED_NAMES[k] || k, f.provider ? el('span', { class: 'muted', style: 'margin-left:6px;font-size:10px;letter-spacing:.08em' }, String(f.provider).toUpperCase()) : null,
        el('span', { class: 'flex1' }), el('span', { class: 'muted', style: 'font-weight:400;font-size:10.5px' }, STATE_IT[f.state] || f.state)),
      f.latency_ms !== null && f.latency_ms !== undefined ? el('div', { class: 'm' }, `ritardo medio ${fmtNum(f.latency_ms, 0)} ms`) : null,
      f.message ? el('div', { class: 'm' }, f.message) : null));
    const oa = spot.oanda || {};
    oandaBox.replaceChildren(...(oa.configured ? [
      el('div', { class: 'm' }, `Collegato · conto ${oa.account || '—'} · ${oa.env === 'live' ? 'reale' : 'demo'}`),
      el('button', { class: 'btn sm', onclick: async () => { await api.oandaOff(); await ctx.reloadSpot(); toast('OANDA scollegato', 'XAUUSD torna su Swissquote + Dukascopy.'); } }, 'Scollega'),
    ] : [
      el('div', { class: 'm', style: 'font-family:var(--sans);line-height:1.45' },
        '1. Apri un conto demo gratuito su oanda.com (bastano email e nome, nessun deposito).', el('br'),
        '2. Nel tuo profilo OANDA: Gestione accesso API → Genera token.', el('br'),
        '3. Incolla il token qui e premi Collega.'),
      el('div', { class: 'row2' }, env, el('span')), token,
      el('button', { class: 'btn primary', onclick: connect, disabled: busy }, busy ? 'Verifica…' : 'Collega OANDA'),
    ]));
    const job = spot.job, cov = spot.coverage?.XAUUSD;
    dlBox.replaceChildren(...[
      job?.running ? el('div', {}, el('div', { class: 'm' }, `Download ${job.done}/${job.total} ore · ${fmtVol(job.ticks)} tick`), el('div', { class: 'progress' }, el('div', { style: `width:${(job.done / Math.max(1, job.total)) * 100}%` }))) : null,
      cov ? el('div', { class: 'm' }, cov.days ? `In archivio: ${cov.days} giorni (${cov.first} → ${cov.last}), ${fmtNum(cov.bytes / 1048576, 1)} MB` : 'Nessun tick Dukascopy in archivio') : null,
    ].filter(Boolean) as HTMLElement[]);
    const basis = Object.entries(st.basis || {}).map(([k, v]) => el('div', { class: 'm num' }, `${k.replace('|', ' ← ')}: ${fmtNum(v as number, 3)}`));
    body.replaceChildren(
      el('div', { class: 'feed-card' + (oa.configured ? ' live' : '') }, el('div', { class: 't' }, 'OANDA · tick XAUUSD in tempo reale (gratis)'), oandaBox),
      alpBox,
      ...cards,
      basis.length ? el('div', { class: 'feed-card' }, el('div', { class: 't' }, 'Basis spot ← perpetual'), ...basis, el('div', { class: 'm' }, 'Il flusso ordini dei perpetual viene spostato di questa differenza sul grafico spot.')) : el('span'),
      el('div', { class: 'feed-card' }, el('div', { class: 't' }, 'Storico tick Dukascopy'),
        el('div', { class: 'm' }, 'Gratuito, senza account. Gli ultimi 10 giorni si scaricano da soli; qui puoi prenderne di più per backtest e timeframe in secondi.'),
        el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, 'Giorni indietro'), days),
          el('label', { class: 'field' }, el('span', {}, ' '), el('button', { class: 'btn', onclick: async () => { const r: any = await api.dukascopy('XAUUSD', parseInt(days.value) || 30); toast('Download avviato', r.hours ? `${r.hours} ore di tick da scaricare.` : 'Hai già tutto lo storico richiesto.'); } }, 'Scarica'))),
        dlBox),
      el('div', { class: 'form muted', style: 'font-size:10.5px' }, 'Tutti i tick ricevuti vengono registrati in data/ticks: lo storico locale cresce da solo.'));
  };
  return { id: 'data', title: 'Feed e dati', icon: 'db', mount(b) { body = b; draw(); timer = setInterval(() => { if (document.activeElement !== token && document.activeElement !== days && document.activeElement !== env) draw(); }, 2000); }, unmount() { clearInterval(timer); }, refresh: draw };
}

export { icon };
