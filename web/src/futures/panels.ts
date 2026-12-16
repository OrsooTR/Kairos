/* Pannelli di Kairos Futures: SuperDOM a scala di prezzi con click trading, ticket ordini completo,
   posizioni / ordini / eseguiti / conti, editor dei template ATM. */
import { stream } from '../api';
import type { ExtLine, SymbolInfo } from '../types';
import type { Panel } from '../ui/panels';
import { menu, modal, toast } from '../ui/overlays';
import { prefs } from '../ui/prefs';
import { el, fmtNum, fmtPrice, fmtTime, fmtVol } from '../util';
import { currentAccount, currentAtm, fsel, fstore, fut, KIND_LABEL, LIVE_KINDS, type AtmTpl, type FAccount, type FOrder } from './store';

export interface FutCtx {
  sym: () => SymbolInfo | null;
  quote: () => { bid: number; ask: number; last: number };
  open: (key: string) => void;
  connect: () => void;
}

const LIVE_ST = ['working', 'pending', 'partial'];
const TYPE_LABEL: Record<string, string> = { market: 'MKT', limit: 'LMT', stop: 'STP', stoplimit: 'STP LMT', mit: 'MIT', lit: 'LIT', trail: 'TRAIL' };
const STATUS_LABEL: Record<string, string> = { pending: 'in invio', working: 'attivo', partial: 'parziale', filled: 'eseguito', cancelled: 'annullato', rejected: 'rifiutato' };
const symOf = (key: string) => key.replace('fut:', '');
/** Quantita' in contratti: intere sotto il migliaio, abbreviate sopra. */
const fq = (q: number) => (q >= 1000 ? fmtVol(q) : String(Math.round(q * 100) / 100));
const money = (v: number) => `${v >= 0 ? '+' : ''}${fmtNum(v, 2)} $`;

/** Chiede conferma quando le preferenze lo richiedono (sempre sui conti reali se 'conferma sui conti reali' e' attivo). */
export function needConfirm(acc: FAccount | null, text: string): boolean {
  const p = prefs.get();
  const live = !!acc && LIVE_KINDS.includes(acc.kind);
  if (p.confirmOrders || (live && p.confirmLive) || !p.oneClick) return confirm((live ? '⚠ CONTO REALE\n\n' : '') + text + '\n\nConfermi?');
  return true;
}

/** Invio di un ordine dal SuperDOM, dal ticket, dal grafico o dalle scorciatoie. */
export async function sendOrder(sym: SymbolInfo | null, side: 1 | -1, type: string, opt: { price?: number; stop?: number; qty?: number; trail?: number; show?: number; tif?: string; oco?: string; noAtm?: boolean } = {}) {
  const acc = currentAccount();
  if (!sym || !sym.key.startsWith('fut:')) { toast('Nessun contratto', 'Apri un contratto futures nel grafico.', 'warn'); return null; }
  if (!acc) { toast('Nessun conto', 'Collega un feed con un conto o usa il conto simulato.', 'warn'); return null; }
  const qty = opt.qty ?? fsel.qty, atm = opt.noAtm ? null : currentAtm();
  const d = sym.digits;
  const what = `${side > 0 ? 'BUY' : 'SELL'} ${qty} ${sym.name} ${TYPE_LABEL[type] || type}${opt.stop != null ? ' stop ' + fmtPrice(opt.stop, d) : ''}${opt.price != null ? ' @ ' + fmtPrice(opt.price, d) : ''}${atm ? ' · ATM ' + atm.name : ''} · conto ${acc.name}`;
  if (!needConfirm(acc, what)) return null;
  return fut.order({ account: acc.id, key: sym.key, side, qty, type, price: opt.price, stop: opt.stop, trail: opt.trail, show: opt.show, tif: opt.tif || 'day', oco: opt.oco, atm: atm || undefined });
}

export async function flattenActive(sym: SymbolInfo | null) {
  const acc = currentAccount(); if (!acc || !sym) return;
  const pos = fstore.position(acc.id, sym.key);
  const orders = fstore.working(acc.id, sym.key).length;
  if (!pos?.qty && !orders) { toast('Niente da chiudere', `${sym.name}: nessuna posizione o ordine sul conto ${acc.name}`, '', 2000); return; }
  if (LIVE_KINDS.includes(acc.kind) && prefs.get().confirmLive && !confirm(`⚠ CONTO REALE\n\nChiudere ${sym.name} a mercato e annullare gli ordini?`)) return;
  await fut.flatten(acc.id, sym.key);
}

// ======================================================================= SuperDOM
export function superDom(ctx: FutCtx): Panel {
  let body: HTMLElement, cv: HTMLCanvasElement, g: CanvasRenderingContext2D, head: HTMLElement, bar: HTMLElement, posEl: HTMLElement;
  let sym: SymbolInfo | null = null, offB: any = null, offT: any = null, offS: any = null, timer: any, ro: ResizeObserver | null = null;
  let bids = new Map<number, number>(), asks = new Map<number, number>(), bestBid = NaN, bestAsk = NaN, last = NaN, lastQ = 0, lastSide = 0, lastT = 0;
  const vol = new Map<number, [number, number]>();      // prezzo -> [volume in acquisto, in vendita] della sessione
  const recent = new Map<number, [number, number, number]>();   // prezzo -> [acquisti, vendite, tempo] degli ultimi secondi
  let center = NaN, rh = 18, w = 0, h = 0, dpr = 1, dirty = true;
  let drag: { o: FOrder; y0: number; p0: number; y: number } | null = null;
  const COLS = [{ k: 'buy', w: 0.105 }, { k: 'sv', w: 0.085 }, { k: 'bid', w: 0.135 }, { k: 'price', w: 0.175 }, { k: 'ask', w: 0.135 }, { k: 'bv', w: 0.085 }, { k: 'sell', w: 0.105 }, { k: 'vol', w: 0.175 }];
  const tick = () => sym?.tick || 0.25;
  const rp = (p: number) => Math.round(p / tick()) * tick();
  const key = (p: number) => +rp(p).toFixed(8);

  const bind = () => {
    offB?.(); offT?.(); offS?.(); offB = offT = offS = null;
    bids.clear(); asks.clear(); vol.clear(); recent.clear(); bestBid = bestAsk = last = NaN; center = NaN;
    sym = ctx.sym();
    head.querySelector('.src')!.textContent = sym?.key.startsWith('fut:') ? sym.name : '';
    if (!sym || !sym.key.startsWith('fut:')) { dirty = true; return; }
    const k = sym.key;
    fut.book(k).then(b => { if (sym?.key !== k) return; bids = new Map(b.bids.map(([p, q]) => [key(p), q])); asks = new Map(b.asks.map(([p, q]) => [key(p), q])); dirty = true; }).catch(() => {});
    offB = stream.onBook(k, b => {
      bids = new Map(b.bids.map(([p, q]) => [key(p), q])); asks = new Map(b.asks.map(([p, q]) => [key(p), q]));
      bestBid = b.bids[0]?.[0] ?? NaN; bestAsk = b.asks[0]?.[0] ?? NaN; dirty = true;
    });
    offT = stream.onTrade(k, (t, p, q, s) => {
      const kp = key(p), v = vol.get(kp) || [0, 0];
      if (s > 0) v[0] += q; else v[1] += q;
      vol.set(kp, v);
      const r = recent.get(kp) || [0, 0, 0];
      if (Date.now() - r[2] > 4000) { r[0] = 0; r[1] = 0; }
      if (s > 0) r[0] += q; else r[1] += q; r[2] = Date.now();
      recent.set(kp, r);
      last = p; lastQ = q; lastSide = s; lastT = t; dirty = true;
    });
    offS = stream.onQuote(k, (_t, b, a) => { bestBid = b; bestAsk = a; dirty = true; });
    dirty = true;
  };

  const resize = () => {
    if (!cv) return;
    const r = cv.parentElement!.getBoundingClientRect();
    dpr = devicePixelRatio || 1; w = Math.max(200, Math.floor(r.width)); h = Math.max(120, Math.floor(r.height));
    cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px';
    rh = prefs.get().domRows ? Math.max(12, Math.floor(h / prefs.get().domRows)) : (prefs.get().density === 'compact' ? 16 : prefs.get().density === 'comfy' ? 21 : 18);
    dirty = true;
  };
  const colX = () => { let x = 0; return COLS.map(c => { const cw = Math.round(c.w * w); const o = { k: c.k, x, w: cw }; x += cw; return o; }); };
  const rows = () => Math.floor((h - 20) / rh);
  const priceAtY = (y: number) => { const n = rows(), mid = Math.floor(n / 2); const i = Math.floor((y - 20) / rh); return key(center + (mid - i) * tick()); };
  const yOf = (p: number) => { const n = rows(), mid = Math.floor(n / 2); return 20 + (mid - Math.round((p - center) / tick())) * rh; };

  const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const draw = () => {
    if (!g || !dirty) return; dirty = false;
    const n = rows();
    const ref = isFinite(last) ? last : isFinite(bestBid) ? bestBid : NaN;
    if (!isFinite(center) && isFinite(ref)) center = key(ref);
    if (prefs.get().domAutoCenter && isFinite(ref) && isFinite(center) && !drag) {
      const off = Math.round((ref - center) / tick()); if (Math.abs(off) > n / 2 - 3) center = key(ref);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const up = css('--up') || '#1FD286', down = css('--down') || '#FF3D57', text = css('--text') || '#ddd', t2 = css('--text-2') || '#999', t3 = css('--text-3') || '#555', border = css('--border') || '#222', accent = css('--accent') || '#f90', bg = css('--bg-panel') || '#000', canvas = css('--bg-canvas') || '#000';
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    const cols = colX(), cx = Object.fromEntries(cols.map(c => [c.k, c]));
    g.fillStyle = canvas; g.fillRect(0, 0, w, 19);
    g.font = `500 9.5px Inter, sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'center'; g.fillStyle = t3;
    for (const [k, lbl] of [['buy', 'Buy'], ['sv', 'S×'], ['bid', 'Bid'], ['price', 'Prezzo'], ['ask', 'Ask'], ['bv', 'B×'], ['sell', 'Sell'], ['vol', 'Volume']] as const) g.fillText(lbl, cx[k].x + cx[k].w / 2, 10);
    g.fillStyle = border; g.fillRect(0, 19, w, 1);
    if (!sym || !sym.key.startsWith('fut:')) { g.fillStyle = t2; g.font = '12px Inter, sans-serif'; g.fillText('Apri un contratto futures nel grafico', w / 2, h / 2); return; }
    if (!isFinite(center)) { g.fillStyle = t2; g.font = '12px Inter, sans-serif'; g.fillText('In attesa di prezzi dal feed…', w / 2, h / 2); return; }
    const d = sym.digits, mid = Math.floor(n / 2);
    let maxQ = 1, maxV = 1;
    bids.forEach(q => { maxQ = Math.max(maxQ, q); }); asks.forEach(q => { maxQ = Math.max(maxQ, q); });
    vol.forEach(v => { maxV = Math.max(maxV, v[0] + v[1]); });
    const sizes = [...bids.values(), ...asks.values()].sort((a, b) => a - b), bigQ = sizes[Math.floor(sizes.length * 0.92)] || Infinity;
    const acc = currentAccount(), pos = acc ? fstore.position(acc.id, sym.key) : null;
    const orders = acc ? fstore.working(acc.id, sym.key) : [];
    const ordAt = new Map<number, FOrder[]>();
    for (const o of orders) { const p = o.type === 'limit' || o.type === 'lit' ? o.price : o.stop ?? o.price; if (p == null) continue; const k = key(p); ordAt.set(k, [...(ordAt.get(k) || []), o]); }
    g.font = `11px "${prefs.get().monoFont}", Consolas, monospace`;
    let poc = NaN, pocV = 0; vol.forEach((v, p) => { if (v[0] + v[1] > pocV) { pocV = v[0] + v[1]; poc = p; } });
    for (let i = 0; i < n; i++) {
      const p = key(center + (mid - i) * tick()), y = 20 + i * rh, yc = y + rh / 2;
      const isBid = p <= bestBid, isAsk = p >= bestAsk;
      // fondo delle righe
      g.fillStyle = canvas; g.fillRect(0, y, w, rh);
      g.fillStyle = hexA(t3, Math.abs(p / tick()) % 10 === 0 ? 0.22 : 0.07); g.fillRect(0, y + rh - 1, w, 1);
      g.fillStyle = hexA(text, 0.025); g.fillRect(cx.price.x, y, cx.price.w, rh);
      const bq = bids.get(p), aq = asks.get(p);
      if (bq) { const c = cx.bid; g.fillStyle = hexA(up, 0.08 + 0.4 * Math.min(1, bq / maxQ)); g.fillRect(c.x, y + 1, c.w * Math.min(1, bq / maxQ), rh - 2); g.fillStyle = bq >= bigQ ? text : t2; g.textAlign = 'right'; g.fillText(fq(bq), c.x + c.w - 5, yc); }
      if (aq) { const c = cx.ask; const ww = c.w * Math.min(1, aq / maxQ); g.fillStyle = hexA(down, 0.08 + 0.4 * Math.min(1, aq / maxQ)); g.fillRect(c.x + c.w - ww, y + 1, ww, rh - 2); g.fillStyle = aq >= bigQ ? text : t2; g.textAlign = 'left'; g.fillText(fq(aq), c.x + 5, yc); }
      // operazioni recenti a quel prezzo (lampeggio)
      const r = recent.get(p);
      if (r && Date.now() - r[2] < 4000) {
        g.font = `600 9.5px "${prefs.get().monoFont}", monospace`;
        // ultimi secondi: vendite aggressive eseguite sul bid (S×) e acquisti sull'ask (B×)
        if (r[1]) { g.fillStyle = hexA(down, 0.18); g.fillRect(cx.sv.x + 1, y + 1, cx.sv.w - 2, rh - 2); g.fillStyle = down; g.textAlign = 'center'; g.fillText(fq(r[1]), cx.sv.x + cx.sv.w / 2, yc); }
        if (r[0]) { g.fillStyle = hexA(up, 0.18); g.fillRect(cx.bv.x + 1, y + 1, cx.bv.w - 2, rh - 2); g.fillStyle = up; g.textAlign = 'center'; g.fillText(fq(r[0]), cx.bv.x + cx.bv.w / 2, yc); }
        g.font = `11px "${prefs.get().monoFont}", Consolas, monospace`;
      }
      // prezzo
      const c = cx.price, isLast = isFinite(last) && Math.abs(p - key(last)) < tick() / 2;
      if (isLast) { g.fillStyle = hexA(lastSide > 0 ? up : down, 0.22); g.fillRect(c.x, y, c.w, rh); g.fillStyle = lastSide > 0 ? up : down; g.fillRect(c.x, y, 2, rh); }
      else if (p === key(bestBid)) { g.fillStyle = hexA(up, 0.12); g.fillRect(c.x, y, c.w, rh); }
      else if (p === key(bestAsk)) { g.fillStyle = hexA(down, 0.12); g.fillRect(c.x, y, c.w, rh); }
      if (pos?.qty && Math.abs(p - key(pos.avg)) < tick() / 2) { g.strokeStyle = accent; g.lineWidth = 1; g.strokeRect(c.x + 0.5, y + 0.5, c.w - 1, rh - 1); }
      g.fillStyle = isLast ? text : isBid ? hexA(up, 0.9) : isAsk ? hexA(down, 0.9) : t2; g.textAlign = 'center';
      g.font = `${isLast ? '700 ' : ''}11px "${prefs.get().monoFont}", Consolas, monospace`;
      g.fillText(fmtPrice(p, d), c.x + c.w / 2, yc);
      g.font = `11px "${prefs.get().monoFont}", Consolas, monospace`;
      // ordini
      for (const o of ordAt.get(p) || []) {
        const col = o.side > 0 ? cx.buy : cx.sell;
        const lbl = `${o.qty - o.filled}${o.tag === 'SL' ? ' SL' : o.tag?.startsWith('TP') ? ' ' + o.tag : ' ' + (TYPE_LABEL[o.type] || '')}`;
        g.fillStyle = o.tag === 'SL' ? hexA(down, 0.85) : o.tag?.startsWith('TP') ? hexA(up, 0.85) : o.side > 0 ? hexA(up, 0.55) : hexA(down, 0.55);
        g.fillRect(col.x + 2, y + 2, col.w - 4, rh - 4);
        g.fillStyle = '#000'; g.font = `700 10px Inter, sans-serif`; g.textAlign = 'center'; g.fillText(lbl, col.x + col.w / 2, yc);
        g.font = `11px "${prefs.get().monoFont}", Consolas, monospace`;
      }
      // profilo dei volumi della sessione
      const v = vol.get(p);
      if (v) {
        const cv2 = cx.vol, tot = v[0] + v[1], ww = (cv2.w - 26) * (tot / maxV);
        g.fillStyle = p === poc ? hexA(accent, 0.55) : hexA(t2, 0.28); g.fillRect(cv2.x + 2, y + 2, ww, rh - 4);
        const bw = ww * (v[0] / tot); g.fillStyle = hexA(up, 0.35); g.fillRect(cv2.x + 2, y + rh - 4, bw, 2); g.fillStyle = hexA(down, 0.35); g.fillRect(cv2.x + 2 + bw, y + rh - 4, ww - bw, 2);
        g.fillStyle = t3; g.textAlign = 'right'; g.font = `9.5px "${prefs.get().monoFont}", monospace`; g.fillText(fq(tot), cv2.x + cv2.w - 3, yc);
        g.font = `11px "${prefs.get().monoFont}", Consolas, monospace`;
      }
    }
    // separatori di colonna
    g.fillStyle = border; for (const c of cols.slice(1)) g.fillRect(c.x, 20, 1, h - 20);
    if (drag) {
      const yy = Math.max(20, Math.min(h - rh, drag.y - rh / 2));
      g.strokeStyle = accent; g.setLineDash([4, 3]); g.strokeRect(0.5, yy + 0.5, w - 1, rh - 1); g.setLineDash([]);
    }
    // posizione
    renderPos(pos ? { qty: pos.qty, avg: pos.avg, upl: pos.upl, rpl: pos.rpl } : null);
  };
  const renderPos = (pos: { qty: number; avg: number; upl: number; rpl: number } | null) => {
    if (!posEl || !sym) return;
    const d = sym.digits, ticks = pos?.qty && isFinite(last) ? Math.round(((last - pos.avg) * Math.sign(pos.qty)) / tick()) : 0;
    const txt = pos?.qty ? `${pos.qty > 0 ? 'LONG' : 'SHORT'} ${Math.abs(pos.qty)} @ ${fmtPrice(pos.avg, d)} · ${money(pos.upl)} · ${ticks >= 0 ? '+' : ''}${ticks}t` : 'FLAT';
    if (posEl.textContent !== txt + (pos?.rpl ? ` · chiuso ${money(pos.rpl)}` : '')) {
      posEl.textContent = txt + (pos?.rpl ? ` · chiuso ${money(pos.rpl)}` : '');
      posEl.className = 'sd-pos ' + (pos?.qty ? (pos.upl >= 0 ? 'up' : 'down') : 'muted');
    }
  };

  const hit = (e: MouseEvent) => {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const col = colX().find(c => x >= c.x && x < c.x + c.w)?.k || '';
    return { x, y, col, p: priceAtY(y) };
  };
  const orderAt = (p: number, col: string) => {
    const acc = currentAccount(); if (!acc || !sym) return null;
    return fstore.working(acc.id, sym.key).find(o => {
      const op = o.type === 'limit' || o.type === 'lit' ? o.price : o.stop ?? o.price;
      return op != null && key(op) === p && ((col === 'buy' && o.side > 0) || (col === 'sell' && o.side < 0));
    }) || null;
  };
  const clickOrder = (side: 1 | -1, p: number, e: MouseEvent) => {
    const above = p > (isFinite(last) ? last : (bestBid + bestAsk) / 2);
    // acquisto sotto il mercato = limite, sopra = stop; vendita al contrario. Ctrl = stop limite, Alt = MIT/LIT.
    if (e.altKey) { sendOrder(sym, side, 'mit', { stop: p }); return; }
    if (e.ctrlKey) { sendOrder(sym, side, 'stoplimit', { stop: p, price: p }); return; }
    const limit = side > 0 ? !above : above;
    if (limit) sendOrder(sym, side, 'limit', { price: p }); else sendOrder(sym, side, 'stop', { stop: p });
  };

  const bindCanvas = () => {
    cv.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const hh = hit(e);
      if (hh.col === 'buy' || hh.col === 'sell') {
        const o = orderAt(hh.p, hh.col);
        if (o) { drag = { o, y0: hh.y, p0: hh.p, y: hh.y }; cv.setPointerCapture(e.pointerId); dirty = true; return; }
      }
    });
    cv.addEventListener('pointermove', e => { if (drag) { drag.y = hit(e).y; dirty = true; } else { const hh = hit(e); cv.style.cursor = ['buy', 'sell', 'bid', 'ask'].includes(hh.col) ? 'pointer' : 'default'; } });
    cv.addEventListener('pointerup', async e => {
      const hh = hit(e);
      if (drag) {
        const o = drag.o, np = hh.p, moved = np !== drag.p0; drag = null; dirty = true;
        if (moved) {
          const isLim = o.type === 'limit' || o.type === 'lit';
          await fut.modify(o.id, isLim ? { price: np } : o.type === 'stoplimit' ? { stop: np, price: np } : { stop: np });
        }
        return;
      }
      if (e.button !== 0) return;
      if (hh.col === 'buy' || hh.col === 'bid') clickOrder(1, hh.p, e);
      else if (hh.col === 'sell' || hh.col === 'ask') clickOrder(-1, hh.p, e);
    });
    cv.addEventListener('contextmenu', e => {
      e.preventDefault();
      const hh = hit(e), acc = currentAccount(); if (!sym || !acc) return;
      const here = fstore.working(acc.id, sym.key).filter(o => { const op = o.type === 'limit' || o.type === 'lit' ? o.price : o.stop ?? o.price; return op != null && key(op) === hh.p; });
      const d = sym.digits, lbl = fmtPrice(hh.p, d);
      menu(e.clientX, e.clientY, [
        ...here.map(o => ({ label: `Annulla ${o.side > 0 ? 'BUY' : 'SELL'} ${TYPE_LABEL[o.type]} ${o.qty - o.filled}${o.tag ? ' ' + o.tag : ''}`, run: () => fut.cancel(o.id) })),
        ...(here.length ? ['-' as const] : []),
        { label: `Buy limit ${fsel.qty} @ ${lbl}`, run: () => sendOrder(sym, 1, 'limit', { price: hh.p }) },
        { label: `Sell limit ${fsel.qty} @ ${lbl}`, run: () => sendOrder(sym, -1, 'limit', { price: hh.p }) },
        { label: `Buy stop ${fsel.qty} @ ${lbl}`, run: () => sendOrder(sym, 1, 'stop', { stop: hh.p }) },
        { label: `Sell stop ${fsel.qty} @ ${lbl}`, run: () => sendOrder(sym, -1, 'stop', { stop: hh.p }) },
        { label: `Buy MIT ${fsel.qty} @ ${lbl}`, hint: 'Alt+clic', run: () => sendOrder(sym, 1, 'mit', { stop: hh.p }) },
        { label: `Sell MIT ${fsel.qty} @ ${lbl}`, hint: 'Alt+clic', run: () => sendOrder(sym, -1, 'mit', { stop: hh.p }) },
        '-',
        { label: 'Azzera il profilo dei volumi', run: () => { vol.clear(); dirty = true; } },
        { label: 'Centra sul prezzo', hint: 'C', run: () => { center = NaN; dirty = true; } },
      ]);
    });
    cv.addEventListener('wheel', e => { e.preventDefault(); if (!isFinite(center)) return; center = key(center + Math.sign(-e.deltaY) * tick() * (e.shiftKey ? 10 : 3)); dirty = true; }, { passive: false });
    cv.addEventListener('dblclick', e => { if (hit(e).col === 'price') { center = NaN; dirty = true; } });
  };

  const qtyInp = el('input', { class: 'inp num sd-qty', type: 'number', min: '1', step: '1' }) as HTMLInputElement;
  const atmSel = el('select', { class: 'inp sd-atm', title: 'Template ATM: stop e target piazzati in automatico all\'esecuzione' }) as HTMLSelectElement;
  const accSel = el('select', { class: 'inp sd-acc', title: 'Conto su cui vanno gli ordini' }) as HTMLSelectElement;
  const fillSelectors = () => {
    const s = fstore.snap, acc = currentAccount();
    accSel.replaceChildren(...s.accounts.map(a => el('option', { value: a.id }, `${a.name} · ${KIND_LABEL[a.kind] || a.kind}`)));
    if (acc) accSel.value = acc.id;
    accSel.classList.toggle('live', !!acc && LIVE_KINDS.includes(acc.kind));
    atmSel.replaceChildren(el('option', { value: '' }, 'Nessun ATM'), ...s.atm.map(a => el('option', { value: a.name }, a.name)), el('option', { value: '__edit' }, 'Modifica template…'));
    atmSel.value = currentAtm()?.name || '';
    if (document.activeElement !== qtyInp) qtyInp.value = String(fsel.qty);
  };
  qtyInp.onchange = () => { fsel.qty = Number(qtyInp.value) || 1; };
  accSel.onchange = () => { fsel.account = accSel.value; dirty = true; };
  atmSel.onchange = () => { if (atmSel.value === '__edit') { atmSel.value = fsel.atm; atmEditor(); } else fsel.atm = atmSel.value; };

  const btn = (cls: string, html: string, title: string, fn: () => void) => el('button', { class: 'btn ' + cls, html, title, onclick: fn });
  return {
    id: 'superdom', title: 'SuperDOM', icon: 'book',
    mount(b, hdr) {
      body = b; head = hdr; hdr.append(el('span', { class: 'src' }));
      b.classList.add('sd');
      posEl = el('div', { class: 'sd-pos muted' }, 'FLAT');
      bar = el('div', { class: 'sd-bar' },
        el('div', { class: 'sd-line' }, accSel, atmSel),
        el('div', { class: 'sd-line' },
          el('span', { class: 'sd-q' }, el('button', { class: 'sd-step', title: 'Meno 1', onclick: () => { fsel.qty = Math.max(1, fsel.qty - 1); } }, '−'), qtyInp, el('button', { class: 'sd-step', title: 'Più 1', onclick: () => { fsel.qty = fsel.qty + 1; } }, '+'),
            ...[1, 2, 5, 10].map(n => el('button', { class: 'chip', onclick: () => { fsel.qty = n; } }, String(n)))),
          btn('buy sd-mkt', '<b>BUY MKT</b>', 'Acquisto a mercato', () => sendOrder(sym, 1, 'market')),
          btn('sell sd-mkt', '<b>SELL MKT</b>', 'Vendita a mercato', () => sendOrder(sym, -1, 'market'))),
        el('div', { class: 'sd-line' },
          btn('sm', 'Flatten', 'Chiudi la posizione e annulla gli ordini del contratto', () => flattenActive(sym)),
          btn('sm', 'Reverse', 'Inverti la posizione a mercato', async () => { const a = currentAccount(); if (a && sym && needConfirm(a, `Invertire la posizione su ${sym.name}`)) await fut.reverse(a.id, sym.key); }),
          btn('sm', 'Annulla', 'Annulla tutti gli ordini del contratto', async () => { const a = currentAccount(); if (a && sym) await fut.cancelAll(a.id, sym.key); }),
          btn('sm', 'Centra', 'Centra la scala sull\'ultimo prezzo (doppio clic sui prezzi)', () => { center = NaN; dirty = true; })),
        posEl);
      const wrap = el('div', { class: 'sd-canvas' });
      cv = el('canvas') as HTMLCanvasElement; wrap.append(cv); g = cv.getContext('2d')!;
      wrap.title = 'Clic su Buy o Bid: limit sotto il prezzo, stop sopra. Su Sell o Ask al contrario.\nCtrl+clic: stop limit · Alt+clic: MIT · trascina un ordine per spostarlo · rotella: scorri · doppio clic sui prezzi: centra · tasto destro: menu';
      b.append(bar, wrap);
      ro = new ResizeObserver(resize); ro.observe(wrap);
      bindCanvas(); fillSelectors(); bind(); resize();
      const offStore = fstore.on(() => { fillSelectors(); dirty = true; });
      const offPrefs = prefs.on(() => { resize(); });
      timer = setInterval(() => { if (Date.now() - lastT < 4500) dirty = true; draw(); }, 66);
      (this as any)._off = () => { offStore(); offPrefs(); };
    },
    unmount() { offB?.(); offT?.(); offS?.(); clearInterval(timer); ro?.disconnect(); (this as any)._off?.(); },
    refresh() { if (ctx.sym()?.key !== sym?.key) bind(); },
  };
}

function hexA(c: string, a: number): string {
  c = c.trim();
  if (c.startsWith('#')) {
    const hx = c.slice(1), f = hx.length === 3 ? hx.split('').map(x => x + x).join('') : hx.slice(0, 6), n = parseInt(f, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return c;
  const v = m[1].split(',').map(x => parseFloat(x));
  return `rgba(${v[0]},${v[1]},${v[2]},${a})`;
}

// ======================================================================= Ticket ordini
export function orderTicket(ctx: FutCtx): Panel {
  let body: HTMLElement, timer: any, off: any;
  const type = el('select', { class: 'inp' }, ...['market', 'limit', 'stop', 'stoplimit', 'mit', 'lit', 'trail', 'iceberg'].map(t =>
    el('option', { value: t }, ({ market: 'Mercato', limit: 'Limite', stop: 'Stop (a mercato)', stoplimit: 'Stop limite', mit: 'MIT (market if touched)', lit: 'LIT (limit if touched)', trail: 'Trailing stop', iceberg: 'Iceberg (limite a quantità visibile)' } as any)[t]))) as HTMLSelectElement;
  const tif = el('select', { class: 'inp' }, ...[['day', 'Giornata (DAY)'], ['gtc', 'Fino a revoca (GTC)'], ['ioc', 'Immediato o annulla (IOC)'], ['fok', 'Tutto o niente (FOK)']].map(([v, l]) => el('option', { value: v }, l))) as HTMLSelectElement;
  const qty = el('input', { class: 'inp num', type: 'number', min: '1', step: '1' }) as HTMLInputElement;
  const price = el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Prezzo limite' }) as HTMLInputElement;
  const stop = el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Prezzo di attivazione' }) as HTMLInputElement;
  const trail = el('input', { class: 'inp num', type: 'number', step: '1', min: '1', placeholder: 'Distanza in tick' }) as HTMLInputElement;
  const show = el('input', { class: 'inp num', type: 'number', step: '1', min: '1', placeholder: 'Quantità visibile' }) as HTMLInputElement;
  const oco = el('input', { type: 'checkbox' }) as HTMLInputElement;
  const buy = el('button', { class: 'btn buy' }), sell = el('button', { class: 'btn sell' });
  const info = el('div', { class: 'muted tk-info' });
  let ocoGroup = '';
  const fields: Record<string, HTMLElement> = {
    price: el('label', { class: 'field' }, el('span', {}, 'Limite'), price), stop: el('label', { class: 'field' }, el('span', {}, 'Attivazione'), stop),
    trail: el('label', { class: 'field' }, el('span', {}, 'Trailing (tick)'), trail), show: el('label', { class: 'field' }, el('span', {}, 'Visibile'), show),
  };
  const vis = () => {
    const t = type.value;
    fields.price.style.display = ['limit', 'stoplimit', 'lit', 'iceberg'].includes(t) ? '' : 'none';
    fields.stop.style.display = ['stop', 'stoplimit', 'mit', 'lit'].includes(t) ? '' : 'none';
    fields.trail.style.display = t === 'trail' ? '' : 'none';
    fields.show.style.display = t === 'iceberg' ? '' : 'none';
  };
  type.onchange = vis;
  qty.onchange = () => { fsel.qty = Number(qty.value) || 1; };
  const fill = (side: 1 | -1) => {
    const s = ctx.sym(), q = ctx.quote(); if (!s) return;
    const ref = side > 0 ? q.bid : q.ask;
    if (!price.value && isFinite(ref)) price.value = String(ref);
    if (!stop.value && isFinite(q.last)) stop.value = String(q.last + side * 4 * (s.tick || 0.25));
  };
  const send = async (side: 1 | -1) => {
    const s = ctx.sym(); if (!s) return;
    const t = type.value, tk = s.tick || 0.25;
    const opt: any = { qty: Math.max(1, Number(qty.value) || 1), tif: tif.value };
    if (['limit', 'stoplimit', 'lit', 'iceberg'].includes(t)) { if (!price.value) { fill(side); toast('Manca il prezzo limite', 'Ho messo il prezzo migliore: controlla e reinvia.', 'warn'); return; } opt.price = Number(price.value); }
    if (['stop', 'stoplimit', 'mit', 'lit'].includes(t)) { if (!stop.value) { fill(side); toast('Manca il prezzo di attivazione', 'Controlla e reinvia.', 'warn'); return; } opt.stop = Number(stop.value); }
    if (t === 'trail') opt.trail = Math.max(1, Number(trail.value) || 8) * tk;
    if (t === 'iceberg') opt.show = Math.max(1, Number(show.value) || 1);
    if (oco.checked) { ocoGroup ||= 'oco' + Date.now().toString(36); opt.oco = ocoGroup; }
    const r = await sendOrder(s, side, t === 'iceberg' ? 'limit' : t, opt);
    if (r && 'ms' in r) info.textContent = `Ordine ${r.status === 'rejected' ? 'rifiutato' : 'accettato'} in ${r.ms} ms · ${STATUS_LABEL[r.status] || r.status}`;
    if (!oco.checked) ocoGroup = '';
  };
  buy.onclick = () => send(1); sell.onclick = () => send(-1);
  const draw = () => {
    if (!body) return;
    const s = ctx.sym(), q = ctx.quote(), d = s?.digits ?? 2, acc = currentAccount(), atm = currentAtm();
    buy.innerHTML = `<b>BUY</b><span class="num">${isFinite(q.ask) ? fmtPrice(q.ask, d) : ''}</span>`;
    sell.innerHTML = `<b>SELL</b><span class="num">${isFinite(q.bid) ? fmtPrice(q.bid, d) : ''}</span>`;
    const blocked = !!acc && LIVE_KINDS.includes(acc.kind) && !fstore.snap.allow_live;
    (buy as HTMLButtonElement).disabled = (sell as HTMLButtonElement).disabled = !s?.key.startsWith('fut:') || !acc || blocked;
    const hdr = body.querySelector('.tk-hdr');
    if (hdr) hdr.replaceChildren(
      el('span', { class: 'tk-sym' }, s?.name || '—'), el('span', { class: 'muted' }, s ? ` tick ${s.tick} = ${fmtNum((s as any).tick_value, 2)} $` : ''),
      el('span', { class: 'flex1' }),
      acc ? el('span', { class: 'tk-acc' + (LIVE_KINDS.includes(acc.kind) ? ' live' : '') }, `${acc.name} · ${KIND_LABEL[acc.kind] || acc.kind}`) : el('span', { class: 'muted' }, 'nessun conto'));
    const atmEl = body.querySelector('.tk-atm');
    if (atmEl) atmEl.textContent = atm ? `ATM ${atm.name}: stop ${atm.stop}t · target ${atm.targets.map(t => `${t.ticks}t (${t.pct}%)`).join(', ')}${atm.be?.trigger ? ` · BE a +${atm.be.trigger}t` : ''}${atm.trail?.distance ? ` · trailing ${atm.trail.distance}t` : ''}` : 'Nessun ATM: solo l\'ordine d\'ingresso';
    const blk = body.querySelector('.tk-block') as HTMLElement;
    if (blk) blk.style.display = blocked ? '' : 'none';
  };
  return {
    id: 'fticket', title: 'Ordine futures', icon: 'trade',
    mount(b) {
      body = b; qty.value = String(fsel.qty);
      b.append(el('div', { class: 'form ticket tk' },
        el('div', { class: 'tk-hdr' }),
        el('div', { class: 'tk-block fc-note', style: 'display:none' }, 'Conto reale/funded: gli ordini sono bloccati. Si sbloccano in Impostazioni → Trading → "Ordini sui conti reali".'),
        el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, 'Tipo'), type), el('label', { class: 'field' }, el('span', {}, 'Quantità'), qty)),
        el('div', { class: 'row2' }, fields.stop, fields.price), el('div', { class: 'row2' }, fields.trail, fields.show),
        el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, 'Validità'), tif), el('label', { class: 'fc-check', title: 'Gli ordini inviati con questa opzione formano un gruppo: quando uno viene eseguito gli altri si annullano' }, oco, ' OCO con il prossimo')),
        el('div', { class: 'row2' }, sell, buy),
        el('div', { class: 'tk-atm muted' }), info,
        el('div', { class: 'muted', style: 'font-size:10.5px' }, 'Gli ordini non supportati dalla piattaforma (MIT, LIT, trailing, iceberg, OCO, bracket ATM) li gestisce Kairos in tempo reale sui prezzi del feed.')));
      vis(); draw();
      timer = setInterval(() => { if (!body.contains(document.activeElement) || document.activeElement === qty) draw(); }, 250);
      off = fstore.on(() => { if (document.activeElement !== qty) qty.value = String(fsel.qty); draw(); });
    },
    unmount() { clearInterval(timer); off?.(); },
    refresh() { price.value = stop.value = ''; draw(); },
  };
}

// ======================================================================= Posizioni, ordini, eseguiti, conti
const hdr = (cls: string, ...cols: string[]) => el('div', { class: 'fp-row fp-h ' + cls }, ...cols.map(c => el('span', {}, c)));
export function positionsPanel(ctx: FutCtx): Panel {
  let body: HTMLElement, tab = 'pos', off: any, timer: any;
  const tabs = el('div', { class: 'fp-tabs' });
  const list = el('div', { class: 'fp-list' });
  const sym = (key: string) => symOf(key);
  const draw = () => {
    if (!body) return;
    const s = fstore.snap, accName = (id: string) => s.accounts.find(a => a.id === id)?.name || id.split(':')[1] || id;
    const pos = s.positions.filter(p => p.qty);
    const ords = s.orders.filter(o => LIVE_ST.includes(o.status));
    tabs.replaceChildren(...([['pos', `Posizioni ${pos.length}`], ['ord', `Ordini ${ords.length}`], ['fill', 'Eseguiti'], ['hist', 'Storico ordini'], ['acc', `Conti ${s.accounts.length}`]] as const).map(([k, l]) =>
      el('button', { class: 'tb-btn' + (tab === k ? ' on' : ''), onclick: () => { tab = k; draw(); } }, l)));
    const rows: HTMLElement[] = [];
    if (tab === 'pos') {
      rows.push(hdr('', 'Conto', 'Contratto', 'Qtà', 'Medio', 'P&L aperto', 'P&L chiuso', ''));
      for (const p of s.positions.filter(p => p.qty || p.rpl)) rows.push(el('div', { class: 'fp-row', onclick: () => ctx.open(p.key) },
        el('span', {}, accName(p.account)), el('b', {}, sym(p.key)), el('span', { class: p.qty > 0 ? 'up' : p.qty < 0 ? 'down' : 'muted' }, p.qty > 0 ? `+${p.qty}` : String(p.qty)),
        el('span', { class: 'num' }, p.qty ? String(p.avg) : '—'), el('span', { class: 'num ' + (p.upl >= 0 ? 'up' : 'down') }, p.qty ? money(p.upl) : '—'), el('span', { class: 'num ' + (p.rpl >= 0 ? 'up' : 'down') }, money(p.rpl)),
        p.qty ? el('span', { class: 'fp-acts' },
          el('button', { class: 'btn sm', onclick: (e: MouseEvent) => { e.stopPropagation(); const a = fstore.account(p.account); if (needConfirm(a, `Chiudere ${sym(p.key)} (${p.qty}) a mercato`)) fut.flatten(p.account, p.key); } }, 'Chiudi'),
          el('button', { class: 'btn sm', onclick: (e: MouseEvent) => { e.stopPropagation(); const a = fstore.account(p.account); if (needConfirm(a, `Invertire ${sym(p.key)}`)) fut.reverse(p.account, p.key); } }, 'Inverti')) : el('span')));
      if (rows.length === 1) rows.push(el('div', { class: 'form muted' }, 'Nessuna posizione.'));
    } else if (tab === 'ord' || tab === 'hist') {
      const lst = tab === 'ord' ? ords : s.orders.filter(o => !LIVE_ST.includes(o.status)).slice(0, 150);
      rows.push(hdr('fp-o', 'Ora', 'Conto', 'Contratto', 'Lato', 'Tipo', 'Qtà', 'Prezzo', 'Stato', ''));
      for (const o of lst) rows.push(el('div', { class: 'fp-row fp-o', title: o.reason || '', onclick: () => ctx.open(o.key) },
        el('span', { class: 'muted num' }, fmtTime(o.t, true)), el('span', {}, accName(o.account)), el('b', {}, sym(o.key)),
        el('span', { class: o.side > 0 ? 'up' : 'down' }, o.side > 0 ? 'BUY' : 'SELL'),
        el('span', {}, (TYPE_LABEL[o.type] || o.type) + (o.tag && o.tag !== 'child' ? ' · ' + o.tag : '') + (o.synthetic ? ' · K' : '')),
        el('span', { class: 'num' }, `${o.filled ? o.filled + '/' : ''}${o.qty}`),
        el('span', { class: 'num' }, [o.stop != null ? 'stp ' + o.stop : '', o.price != null ? 'lmt ' + o.price : '', o.avg ? 'med ' + fmtNum(o.avg, 2) : ''].filter(Boolean).join(' ') || 'MKT'),
        el('span', { class: o.status === 'rejected' ? 'down' : o.status === 'filled' ? 'up' : '' }, (STATUS_LABEL[o.status] || o.status) + (o.t_ack && o.t ? ` · ${Math.max(0, Math.round(o.t_ack - o.t))} ms` : '')),
        LIVE_ST.includes(o.status) ? el('button', { class: 'btn sm', onclick: (e: MouseEvent) => { e.stopPropagation(); fut.cancel(o.id); } }, 'Annulla') : el('span', { class: 'muted', style: 'font-size:10px' }, o.reason?.slice(0, 40) || '')));
      if (rows.length === 1) rows.push(el('div', { class: 'form muted' }, tab === 'ord' ? 'Nessun ordine attivo.' : 'Nessun ordine.'));
      if (tab === 'ord' && ords.length) rows.push(el('div', { class: 'form' }, el('button', { class: 'btn sm', onclick: () => fut.cancelAll() }, 'Annulla tutti gli ordini di tutti i conti')));
    } else if (tab === 'fill') {
      rows.push(hdr('fp-f', 'Ora', 'Conto', 'Contratto', 'Lato', 'Qtà', 'Prezzo', 'P&L', 'Comm.'));
      for (const f of [...s.fills].reverse().slice(0, 200)) rows.push(el('div', { class: 'fp-row fp-f' },
        el('span', { class: 'muted num' }, fmtTime(f.t, true)), el('span', {}, accName(f.account)), el('b', {}, sym(f.key)), el('span', { class: f.side > 0 ? 'up' : 'down' }, f.side > 0 ? 'BUY' : 'SELL'),
        el('span', { class: 'num' }, String(f.qty)), el('span', { class: 'num' }, String(f.price)), el('span', { class: 'num ' + ((f.pnl || 0) >= 0 ? 'up' : 'down') }, f.pnl != null ? money(f.pnl) : ''),
        el('span', { class: 'num muted' }, f.commission ? fmtNum(f.commission, 2) : '')));
      if (rows.length === 1) rows.push(el('div', { class: 'form muted' }, 'Nessuna esecuzione in questa sessione.'));
    } else {
      rows.push(hdr('fp-a', 'Conto', 'Tipo', 'Saldo', 'P&L aperto', 'P&L giorno', 'Connessione', ''));
      for (const a of s.accounts) {
        const conn = s.conns.find(c => c.id === a.conn);
        const kind = el('select', { class: 'inp sm', title: 'Tipo di conto: i conti FUNDED e REALE hanno gli ordini bloccati finché non attivi l\'interruttore nelle impostazioni' },
          ...Object.entries(KIND_LABEL).map(([k, l]) => el('option', { value: k }, l))) as HTMLSelectElement;
        kind.value = a.kind; kind.disabled = a.conn === 'sim';
        kind.onchange = () => fut.settings({ account_kind: { [a.id]: kind.value } });
        rows.push(el('div', { class: 'fp-row fp-a' + (currentAccount()?.id === a.id ? ' cur' : '') },
          el('b', {}, a.name), kind, el('span', { class: 'num' }, fmtNum(a.balance, 2)), el('span', { class: 'num ' + (a.upl >= 0 ? 'up' : 'down') }, money(a.upl)),
          el('span', { class: 'num ' + (a.rpl >= 0 ? 'up' : 'down') }, money(a.rpl)), el('span', { class: 'muted' }, a.conn === 'sim' ? 'Kairos (simulato)' : conn?.label || a.conn),
          el('button', { class: 'btn sm', onclick: () => { fsel.account = a.id; } }, currentAccount()?.id === a.id ? 'In uso' : 'Usa')));
      }
      if (s.accounts.length) rows.push(el('div', { class: 'form' }, el('button', { class: 'btn sm', onclick: () => { if (confirm('Azzerare il conto simulato di Kairos (saldo e posizioni)?')) fut.settings({ sim_reset: true }); } }, 'Azzera il conto simulato')));
      else rows.push(el('div', { class: 'form' }, el('div', { class: 'muted' }, 'Nessun conto: collega un feed futures.'), el('button', { class: 'btn primary', onclick: ctx.connect }, 'Collega un feed')));
    }
    list.replaceChildren(...rows);
  };
  return {
    id: 'fpos', title: 'Posizioni e ordini', icon: 'stats',
    mount(b) { body = b; b.classList.add('fp'); b.append(tabs, list); draw(); off = fstore.on(() => { if (!body.contains(document.activeElement) || document.activeElement?.tagName === 'BUTTON') draw(); }); timer = setInterval(() => { if (tab === 'pos') draw(); }, 1000); },
    unmount() { off?.(); clearInterval(timer); },
    refresh: draw,
  };
}

// ======================================================================= Editor dei template ATM
export function atmEditor() {
  const list: AtmTpl[] = JSON.parse(JSON.stringify(fstore.snap.atm || []));
  let cur = Math.max(0, list.findIndex(a => a.name === fsel.atm));
  const box = el('div', { class: 'atm-ed' });
  const num = (v: number | undefined, on: (n: number) => void, ph = '') => { const i = el('input', { class: 'inp num', type: 'number', step: '1', min: '0', placeholder: ph, value: v != null && v !== 0 ? String(v) : '' }) as HTMLInputElement; i.oninput = () => on(Number(i.value) || 0); return i; };
  const draw = () => {
    const t = list[cur];
    const side = el('div', { class: 'atm-list' }, ...list.map((a, i) => el('button', { class: 'tb-btn' + (i === cur ? ' on' : ''), onclick: () => { cur = i; draw(); } }, a.name)),
      el('button', { class: 'btn sm', onclick: () => { list.push({ name: 'Nuovo ATM', stop: 10, targets: [{ ticks: 20, pct: 100 }], be: {}, trail: {} }); cur = list.length - 1; draw(); } }, '+ Nuovo'));
    if (!t) { box.replaceChildren(side, el('div', { class: 'form muted' }, 'Nessun template.')); return; }
    const name = el('input', { class: 'inp', value: t.name }) as HTMLInputElement; name.oninput = () => { t.name = name.value; };
    const tgts = el('div', { class: 'atm-tgts' }, ...t.targets.map((x, i) => el('div', { class: 'row2 atm-tgt' },
      el('label', { class: 'field' }, el('span', {}, `Target ${i + 1} (tick)`), num(x.ticks, n => { x.ticks = n; })),
      el('label', { class: 'field' }, el('span', {}, 'Quota %'), num(x.pct, n => { x.pct = n; })),
      el('button', { class: 'btn sm', title: 'Togli', onclick: () => { t.targets.splice(i, 1); draw(); } }, '✕'))));
    t.be ??= {}; t.trail ??= {};
    box.replaceChildren(side, el('div', { class: 'form' },
      el('label', { class: 'field' }, el('span', {}, 'Nome'), name),
      el('label', { class: 'field' }, el('span', {}, 'Stop loss (tick dal prezzo d\'ingresso, 0 = nessuno)'), num(t.stop, n => { t.stop = n; })),
      tgts, t.targets.length < 6 ? el('button', { class: 'btn sm', onclick: () => { t.targets.push({ ticks: (t.targets.at(-1)?.ticks || 10) * 2, pct: 0 }); draw(); } }, '+ Target') : el('span'),
      el('div', { class: 'cap' }, 'Breakeven'),
      el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, 'Quando il guadagno arriva a (tick)'), num(t.be.trigger, n => { t.be!.trigger = n; })),
        el('label', { class: 'field' }, el('span', {}, 'Sposta lo stop a ingresso + (tick)'), num(t.be.offset, n => { t.be!.offset = n; }))),
      el('div', { class: 'cap' }, 'Trailing dello stop'),
      el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, 'Parte a guadagno di (tick)'), num(t.trail.trigger, n => { t.trail!.trigger = n; })),
        el('label', { class: 'field' }, el('span', {}, 'Distanza dal prezzo (tick, 0 = spento)'), num(t.trail.distance, n => { t.trail!.distance = n; }))),
      el('label', { class: 'field' }, el('span', {}, 'Passo minimo di spostamento (tick)'), num(t.trail.step, n => { t.trail!.step = n; }, '1')),
      el('div', { class: 'muted', style: 'font-size:10.5px' }, 'Le quote dei target si dividono la quantità eseguita; l\'ultimo target prende il resto. Quando un target viene eseguito lo stop si riduce della stessa quantità.'),
      el('button', { class: 'btn sm', style: 'justify-self:start', onclick: () => { if (confirm(`Eliminare il template ${t.name}?`)) { list.splice(cur, 1); cur = 0; draw(); } } }, 'Elimina template')));
  };
  draw();
  const save = el('button', { class: 'btn primary', onclick: async () => {
    const names = new Set<string>();
    for (const a of list) { if (!a.name.trim() || names.has(a.name)) { toast('Nomi dei template', 'Ogni template deve avere un nome diverso.', 'warn'); return; } names.add(a.name); }
    const r = await fut.saveAtm(list);
    if (r) { toast('Template ATM salvati', '', 'ok', 2000); if (list[cur]) fsel.atm = list[cur].name; document.querySelector('.modal-bg')?.remove(); }
  } }, 'Salva');
  modal('Template ATM (stop, target, breakeven, trailing)', box, el('div', { class: 'modal-f' }, el('button', { class: 'btn', onclick: () => document.querySelector('.modal-bg')?.remove() }, 'Annulla'), save), 720);
}

// ======================================================================= Linee sul grafico
export function futuresLines(s: SymbolInfo | null, colors: { up: string; down: string; accent: string; warn: string }): ExtLine[] {
  if (!s || !s.key.startsWith('fut:')) return [];
  const acc = currentAccount(); if (!acc) return [];
  const out: ExtLine[] = [], d = s.digits, snap = fstore.snap;
  const pos = fstore.position(acc.id, s.key);
  const pv = (s as any).point_value || 1;
  if (pos?.qty) {
    out.push({ id: 'fpos', price: pos.avg, color: colors.accent, text: `${pos.qty > 0 ? 'LONG' : 'SHORT'} ${Math.abs(pos.qty)} · ${money(pos.upl)}`,
      cancel: () => { if (needConfirm(acc, `Chiudere ${s.name} (${pos.qty}) a mercato`)) fut.flatten(acc.id, s.key); } });
  }
  for (const o of snap.orders) {
    if (o.key !== s.key || o.account !== acc.id || !LIVE_ST.includes(o.status)) continue;
    const isLim = o.type === 'limit' || o.type === 'lit';
    const p = isLim ? o.price : o.stop ?? o.price; if (p == null) continue;
    const rem = o.qty - o.filled;
    const pnl = pos?.qty && (o.tag === 'SL' || o.tag?.startsWith('TP')) ? (p - pos.avg) * Math.sign(pos.qty) * Math.min(rem, Math.abs(pos.qty)) * pv : null;
    const col = o.tag === 'SL' ? colors.down : o.tag?.startsWith('TP') ? colors.up : colors.warn;
    out.push({ id: 'fo' + o.id, price: p, color: col, dashed: true,
      text: `${o.tag && o.tag !== 'child' ? o.tag + ' ' : ''}${o.side > 0 ? 'BUY' : 'SELL'} ${TYPE_LABEL[o.type] || o.type} ${rem}${o.type === 'stoplimit' ? ' lmt ' + fmtPrice(o.price!, d) : ''}${pnl != null ? ' · ' + money(pnl) : ''}`,
      drag: np => { const q = +np.toFixed(d); fut.modify(o.id, isLim ? { price: q } : o.type === 'stoplimit' ? { stop: q, price: q + (o.price! - o.stop!) } : { stop: q }); },
      cancel: () => fut.cancel(o.id) });
  }
  return out;
}

/** Voci del menu del grafico per i futures (ordini al prezzo cliccato). */
export function futuresMenu(s: SymbolInfo | null, price: number, last: number): any[] {
  if (!s || !s.key.startsWith('fut:') || !currentAccount()) return [];
  const tk = s.tick || 0.25, p = Math.round(price / tk) * tk, lbl = fmtPrice(p, s.digits), above = p > last, q = fsel.qty;
  return [
    { label: `Buy ${above ? 'stop' : 'limit'} ${q} @ ${lbl}`, run: () => sendOrder(s, 1, above ? 'stop' : 'limit', above ? { stop: p } : { price: p }) },
    { label: `Sell ${above ? 'limit' : 'stop'} ${q} @ ${lbl}`, run: () => sendOrder(s, -1, above ? 'limit' : 'stop', above ? { price: p } : { stop: p }) },
    { label: `Buy MIT ${q} @ ${lbl}`, run: () => sendOrder(s, 1, 'mit', { stop: p }) },
    { label: `Sell MIT ${q} @ ${lbl}`, run: () => sendOrder(s, -1, 'mit', { stop: p }) },
    { label: `Buy a mercato ${q}`, run: () => sendOrder(s, 1, 'market') },
    { label: `Sell a mercato ${q}`, run: () => sendOrder(s, -1, 'market') },
    { label: 'Chiudi posizione e ordini del contratto', run: () => flattenActive(s) },
    '-',
  ];
}
