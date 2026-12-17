/* Trading della modalita' mercati (OANDA o Interactive Brokers): ticket a esecuzione istantanea, posizioni, ordini
   e linee trascinabili sul grafico. I conti reali restano bloccati finche' non si sbloccano nelle impostazioni. */
import { api } from '../api';
import type { ExtLine, SymbolInfo } from '../types';
import { el, fmtNum, fmtPrice } from '../util';
import { toast } from './overlays';
import { prefs } from './prefs';
import type { Panel } from './panels';

export interface TradeSnap {
  connected: boolean; broker?: 'oanda' | 'ibkr'; env?: string; account?: string; currency?: string; error?: string; live_allowed?: boolean;
  balance?: number; nav?: number; upl?: number; margin_used?: number; margin_avail?: number;
  trades?: { id: string; sym: string; units: number; price: number; open_t: number; upl: number; sl: number | null; tp: number | null }[];
  orders?: { id: string; sym: string; type: string; units: number; price: number; sl: number | null; tp: number | null }[];
}

export interface TradeCtx {
  snap: () => TradeSnap;
  sym: () => SymbolInfo | null;
  quote: () => { bid: number; ask: number };
  ticket: () => { units: number; type: string };
  setTicket: (t: { units: number; type: string }) => void;
  openData: () => void;
}

/** Il simbolo del grafico si puo' tradare sul broker scelto? OANDA: lo spot (es. XAUUSD). IB: forex, oro/argento e azioni USA. */
let brokerNow: 'oanda' | 'ibkr' = 'oanda';
export const oandaSym = (s: SymbolInfo | null) => {
  if (!s) return null;
  const [src, name0 = ''] = s.key.split(':'), name = name0.toUpperCase();
  if (brokerNow === 'oanda') return src === 'spot' ? s.name : null;
  if (['spot', 'mkt', 'ctx'].includes(src) && /^[A-Z]{6}$/.test(name)) return name;
  if (src === 'us') return 'STK:' + name;
  return null;
};
const symMatch = (tsym: string, sym: string) => tsym === sym || 'STK:' + tsym === sym;

async function run(what: string, fn: () => Promise<any>) {
  try { await fn(); toast(what, '', 'ok', 2000); } catch (e: any) { toast('Operazione non riuscita', String(e.message || e).replace(/^\d+ /, '').replace(/^\{"detail":"|"\}$/g, ''), 'err', 7000); }
}

export const trade = {
  market: (sym: string, side: 'buy' | 'sell', units: number, sl?: number, tp?: number) =>
    run(`${side === 'buy' ? 'Acquisto' : 'Vendita'} a mercato inviato`, () => api.order({ sym, side, units, type: 'market', sl, tp })),
  pending: (sym: string, side: 'buy' | 'sell', units: number, type: 'limit' | 'stop', price: number, sl?: number, tp?: number) =>
    run(`Ordine ${side === 'buy' ? 'buy' : 'sell'} ${type} piazzato`, () => api.order({ sym, side, units, type, price, sl, tp })),
  setSl: (id: string, sym: string, sl: number | null) => run(sl === null ? 'Stop loss rimosso' : 'Stop loss aggiornato', () => api.modifyTrade(id, { sym, sl })),
  setTp: (id: string, sym: string, tp: number | null) => run(tp === null ? 'Take profit rimosso' : 'Take profit aggiornato', () => api.modifyTrade(id, { sym, tp })),
  close: (id: string) => run('Posizione chiusa', () => api.closeTrade(id)),
  move: (id: string, price: number) => run('Ordine spostato', () => api.replaceOrder(id, { price })),
  cancel: (id: string) => run('Ordine annullato', () => api.cancelOrder(id)),
};

/** Linee sul grafico per posizioni, stop, target e ordini pendenti del simbolo. */
export function tradeLines(snap: TradeSnap, s: SymbolInfo | null, colors: { up: string; down: string; accent: string; warn: string }): ExtLine[] {
  brokerNow = snap.broker || 'oanda';
  const sym = oandaSym(s); if (!sym || !snap.connected) return [];
  const d = s!.digits, cur = snap.currency || '', out: ExtLine[] = [];
  for (const t of snap.trades || []) {
    if (!symMatch(t.sym, sym)) continue;
    const long = t.units > 0, pnl = (p: number) => (p - t.price) * t.units;
    out.push({ id: 'e' + t.id, price: t.price, color: colors.accent, text: `${long ? 'LONG' : 'SHORT'} ${Math.abs(t.units)} · ${t.upl >= 0 ? '+' : ''}${fmtNum(t.upl, 2)} ${cur}`,
      cancel: () => { if (confirm(`Chiudere la posizione ${long ? 'long' : 'short'} di ${Math.abs(t.units)} a mercato?`)) trade.close(t.id); } });
    if (t.sl !== null) out.push({ id: 's' + t.id, price: t.sl, color: colors.down, dashed: true, text: `SL ${fmtPrice(t.sl, d)} · ${fmtNum(pnl(t.sl), 2)}`, drag: p => trade.setSl(t.id, sym, +p.toFixed(d)), cancel: () => trade.setSl(t.id, sym, null) });
    if (t.tp !== null) out.push({ id: 't' + t.id, price: t.tp, color: colors.up, dashed: true, text: `TP ${fmtPrice(t.tp, d)} · +${fmtNum(pnl(t.tp), 2)}`, drag: p => trade.setTp(t.id, sym, +p.toFixed(d)), cancel: () => trade.setTp(t.id, sym, null) });
  }
  for (const o of snap.orders || []) {
    if (!symMatch(o.sym, sym)) continue;
    out.push({ id: 'o' + o.id, price: o.price, color: colors.warn, dashed: true, text: `${o.units > 0 ? 'BUY' : 'SELL'} ${o.type.toUpperCase()} ${Math.abs(o.units)}`, drag: p => trade.move(o.id, +p.toFixed(d)), cancel: () => trade.cancel(o.id) });
    if (o.sl) out.push({ id: 'os' + o.id, price: o.sl, color: colors.down, dashed: true, text: `SL ordine ${fmtPrice(o.sl, d)}` });
    if (o.tp) out.push({ id: 'ot' + o.id, price: o.tp, color: colors.up, dashed: true, text: `TP ordine ${fmtPrice(o.tp, d)}` });
  }
  return out;
}

/** Voci del menu del grafico per piazzare ordini al prezzo cliccato. */
export function tradeMenu(snap: TradeSnap, s: SymbolInfo | null, price: number, units: number, last: number): any[] {
  brokerNow = snap.broker || 'oanda';
  const sym = oandaSym(s); if (!sym || !snap.connected) return [];
  const d = s!.digits, p = +price.toFixed(d), lbl = fmtPrice(p, d), above = p > last;
  const items: any[] = [
    { label: `Buy ${above ? 'stop' : 'limit'} ${units} a ${lbl}`, run: () => trade.pending(sym, 'buy', units, above ? 'stop' : 'limit', p) },
    { label: `Sell ${above ? 'limit' : 'stop'} ${units} a ${lbl}`, run: () => trade.pending(sym, 'sell', units, above ? 'limit' : 'stop', p) },
  ];
  for (const t of (snap.trades || []).filter(x => symMatch(x.sym, sym))) {
    const long = t.units > 0, slOk = long ? p < last : p > last;
    items.push({ label: `${slOk ? 'Stop loss' : 'Take profit'} della posizione ${long ? 'long' : 'short'} a ${lbl}`, run: () => (slOk ? trade.setSl(t.id, sym, p) : trade.setTp(t.id, sym, p)) });
  }
  return [...items, '-'];
}

const PRESETS = (sym: string) => sym.startsWith('STK:') ? [1, 10, 50, 100] : /^X(AU|AG)/.test(sym) ? [1, 5, 10, 50] : [1000, 10000, 50000, 100000];

export function tradingPanel(ctx: TradeCtx): Panel {
  let body: HTMLElement, timer: any, lastSym = '';
  const units = el('input', { class: 'inp num', type: 'number', min: '1', step: '1' }) as HTMLInputElement;
  const type = el('select', { class: 'inp' }, el('option', { value: 'market' }, 'A mercato'), el('option', { value: 'limit' }, 'Limit'), el('option', { value: 'stop' }, 'Stop')) as HTMLSelectElement;
  const price = el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Prezzo' }) as HTMLInputElement;
  const sl = el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Stop loss' }) as HTMLInputElement;
  const tp = el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Take profit' }) as HTMLInputElement;
  const dist = el('select', { class: 'inp', title: 'Stop e target come prezzo o come distanza dall\'ingresso' }, el('option', { value: 'price' }, 'SL/TP a prezzo'), el('option', { value: 'dist' }, 'SL/TP a distanza')) as HTMLSelectElement;
  const buyB = el('button', { class: 'btn buy' }), sellB = el('button', { class: 'btn sell' });
  const spreadEl = el('div', { class: 'tk-spread num muted' });
  const presets = el('div', { class: 'tk-presets' });
  const saveTicket = () => ctx.setTicket({ units: Math.max(1, Number(units.value) || 1), type: type.value });
  units.onchange = saveTicket; type.onchange = () => { saveTicket(); draw(); };
  dist.onchange = () => { sl.placeholder = dist.value === 'dist' ? 'Stop (distanza)' : 'Stop loss'; tp.placeholder = dist.value === 'dist' ? 'Target (distanza)' : 'Take profit'; };
  const send = (side: 'buy' | 'sell') => {
    const snap = ctx.snap(), sym = oandaSym(ctx.sym()); if (!sym) return;
    const q = ctx.quote(), u = Math.max(1, Number(units.value) || 1);
    const ref = type.value === 'market' ? (side === 'buy' ? q.ask : q.bid) : Number(price.value);
    let slv = Number(sl.value) || undefined, tpv = Number(tp.value) || undefined;
    if (dist.value === 'dist' && isFinite(ref)) {
      const sg = side === 'buy' ? 1 : -1;
      if (slv) slv = ref - sg * slv;
      if (tpv) tpv = ref + sg * tpv;
    }
    const p = prefs.get();
    const what = `${side.toUpperCase()} ${u} ${sym.replace('STK:', '')} ${type.value === 'market' ? 'a mercato' : type.value + ' ' + price.value}${slv ? ' · SL ' + slv.toFixed(5).replace(/0+$/, '') : ''}${tpv ? ' · TP ' + tpv.toFixed(5).replace(/0+$/, '') : ''}`;
    if ((p.confirmOrders || !p.oneClick || (snap.env === 'live' && p.confirmLive)) && !confirm((snap.env === 'live' ? '⚠ CONTO REALE\n\n' : '') + what + '\n\nConfermi?')) return;
    if (type.value === 'market') trade.market(sym, side, u, slv, tpv);
    else { const pr = Number(price.value); if (!pr) { toast('Manca il prezzo', 'Indica il prezzo dell\'ordine limit o stop.', 'warn'); return; } trade.pending(sym, side, u, type.value as any, pr, slv, tpv); }
    sl.value = tp.value = '';
  };
  buyB.onclick = () => send('buy'); sellB.onclick = () => send('sell');
  let built = false;
  const quoteBtns = () => {
    const q = ctx.quote(), d = ctx.sym()?.digits ?? 2;
    buyB.innerHTML = `<b>BUY</b><span class="num">${isFinite(q.ask) ? fmtPrice(q.ask, d) : ''}</span>`;
    sellB.innerHTML = `<b>SELL</b><span class="num">${isFinite(q.bid) ? fmtPrice(q.bid, d) : ''}</span>`;
    spreadEl.textContent = isFinite(q.ask) && isFinite(q.bid) ? `spread ${fmtNum(q.ask - q.bid, d)}` : '';
  };
  const draw = () => {
    if (!body) return;
    const snap = ctx.snap(), s = ctx.sym(), d = s?.digits ?? 2;
    brokerNow = snap.broker || 'oanda';
    const sym = oandaSym(s), bname = brokerNow === 'ibkr' ? 'Interactive Brokers' : 'OANDA';
    if (!snap.connected) {
      built = false;
      body.replaceChildren(el('div', { class: 'form' }, el('div', { class: 'muted' }, brokerNow === 'ibkr' ? (snap.error || 'Interactive Brokers non collegato: apri TWS o IB Gateway e collegalo in Impostazioni → Feed e broker.') : 'Per fare trading dal grafico collega un conto OANDA (il demo è gratuito) oppure scegli Interactive Brokers in Impostazioni → Feed e broker.'),
        el('button', { class: 'btn primary', onclick: ctx.openData }, brokerNow === 'ibkr' ? 'Apri le impostazioni del broker' : 'Collega OANDA')));
      return;
    }
    if (!built) { const t = ctx.ticket(); units.value = String(t.units); type.value = t.type; built = true; }
    if (sym && sym !== lastSym) {
      lastSym = sym;
      presets.replaceChildren(...PRESETS(sym).map(n => el('button', { class: 'chip', onclick: () => { units.value = String(n); saveTicket(); } }, n >= 1000 ? `${n / 1000}k` : String(n))));
    }
    price.style.display = type.value === 'market' ? 'none' : '';
    quoteBtns();
    const blocked = snap.env === 'live' && !snap.live_allowed;
    (buyB as HTMLButtonElement).disabled = (sellB as HTMLButtonElement).disabled = !sym || blocked;
    const cur = snap.currency || '';
    const mine = (snap.trades || []).filter(t => sym && symMatch(t.sym, sym));
    const trades = (snap.trades || []).map(t => el('div', { class: 'al-row' },
      el('div', {}, el('div', {}, el('b', { class: t.units > 0 ? 'up' : 'down' }, t.units > 0 ? 'LONG ' : 'SHORT '), `${Math.abs(t.units)} ${t.sym} @ `, el('span', { class: 'num' }, fmtPrice(t.price, d))),
        el('div', { class: 'meta num' }, `SL ${t.sl ? fmtPrice(t.sl, d) : '—'} · TP ${t.tp ? fmtPrice(t.tp, d) : '—'} · `, el('span', { class: t.upl >= 0 ? 'up' : 'down' }, `${t.upl >= 0 ? '+' : ''}${fmtNum(t.upl, 2)} ${cur}`))),
      el('button', { class: 'btn sm', onclick: () => { if (confirm('Chiudere la posizione a mercato?')) trade.close(t.id); } }, 'Chiudi')));
    const orders = (snap.orders || []).map(o => el('div', { class: 'al-row' },
      el('div', {}, el('div', {}, el('b', {}, `${o.units > 0 ? 'BUY' : 'SELL'} ${o.type.toUpperCase()} `), `${Math.abs(o.units)} ${o.sym} @ `, el('span', { class: 'num' }, fmtPrice(o.price, d))),
        el('div', { class: 'meta num' }, `SL ${o.sl ? fmtPrice(o.sl, d) : '—'} · TP ${o.tp ? fmtPrice(o.tp, d) : '—'}`)),
      el('button', { class: 'btn sm', onclick: () => trade.cancel(o.id) }, 'Annulla')));
    body.replaceChildren(
      el('div', { class: 'acct' + (snap.env === 'live' ? ' live' : '') },
        el('div', {}, el('span', { class: 'k' }, `${bname} · ${snap.env === 'live' ? 'CONTO REALE' : 'DEMO / PAPER'}`), el('span', { class: 'v num' }, snap.account || '')),
        el('div', {}, el('span', { class: 'k' }, 'Saldo'), el('span', { class: 'v num' }, `${fmtNum(snap.balance, 2)} ${cur}`)),
        el('div', {}, el('span', { class: 'k' }, 'Equity'), el('span', { class: 'v num' }, `${fmtNum(snap.nav, 2)}`)),
        el('div', {}, el('span', { class: 'k' }, 'P/L aperto'), el('span', { class: 'v num ' + ((snap.upl || 0) >= 0 ? 'up' : 'down') }, `${(snap.upl || 0) >= 0 ? '+' : ''}${fmtNum(snap.upl, 2)}`))),
      snap.error ? el('div', { class: 'form', style: 'color:var(--down)' }, snap.error) : el('span'),
      blocked ? el('div', { class: 'form muted' }, 'Conto reale collegato: per sicurezza Kairos opera solo su demo e paper. Si sblocca in Impostazioni → Trading → "Ordini sui conti reali".') : el('span'),
      !sym ? el('div', { class: 'form muted' }, brokerNow === 'ibkr' ? 'Apri il grafico di una coppia forex, di oro/argento spot o di un\'azione USA.' : 'Apri il grafico di XAUUSD (o di un cambio) spot per fare trading.') :
        el('div', { class: 'form ticket' },
          el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, `Quantità (${/^X(AU|AG)/.test(sym) ? 'once' : sym.startsWith('STK:') ? 'azioni' : 'unità'})`), units), el('label', { class: 'field' }, el('span', {}, 'Tipo'), type)),
          presets, price, dist, el('div', { class: 'row2' }, sl, tp),
          el('div', { class: 'row2' }, sellB, buyB), spreadEl,
          mine.length ? el('button', { class: 'btn sm', onclick: () => { if (confirm((mine.length > 1 ? `Chiudere ${mine.length} posizioni su ${sym.replace('STK:', '')} a mercato?` : `Chiudere la posizione su ${sym.replace('STK:', '')} a mercato?`))) mine.forEach(t => trade.close(t.id)); } }, `Chiudi tutto su ${sym.replace('STK:', '')}`) : el('span'),
          el('div', { class: 'muted', style: 'font-size:10.5px' }, 'Esecuzione con un clic (si cambia in Impostazioni → Trading). Sul grafico: tasto destro per ordini limit/stop al prezzo; trascina stop, target e ordini; ✕ per annullare.')),
      el('div', { class: 'list-cat' }, `Posizioni aperte (${trades.length})`), ...(trades.length ? trades : [el('div', { class: 'form muted' }, 'Nessuna')]),
      el('div', { class: 'list-cat' }, `Ordini pendenti (${orders.length})`), ...(orders.length ? orders : [el('div', { class: 'form muted' }, 'Nessuno')]),
    );
  };
  return {
    id: 'trade', title: 'Trading', icon: 'trade',
    mount(b) { body = b; built = false; lastSym = ''; draw(); timer = setInterval(() => { if (!body.contains(document.activeElement)) draw(); else quoteBtns(); }, 400); },
    unmount() { clearInterval(timer); },
    refresh: draw,
  };
}
