/* Ricerca simboli: tutte le fonti, filtri per categoria, preferiti e recenti, tastiera. */
import { getJSON } from '../api';
import { el } from '../util';
import { closeModals, modal, toast } from './overlays';
import { catIcon, symIcon } from './symicon';
import { LOCALE } from '../i18n';

export interface CatItem { key: string; sym: string; name: string; cat: string; sub?: string; venue?: string; icon?: any; live?: boolean; needs?: string }
export interface CatRes { items: CatItem[]; counts: Record<string, number>; total: number; cats: { k: string; label: string }[] }

export interface SearchCtx {
  open(key: string): void;
  addWatch(key: string): void;
  detach(key: string): void;
  favs(): string[]; toggleFav(it: CatItem): void;
  recents(): CatItem[];
  title?: string;
  onPick?: (it: CatItem) => void;   // modalita' "scegli" (es. aggiungi alla watchlist)
  /** sorgente alternativa dei risultati (Kairos Futures: contratti delle connessioni attive) */
  source?: (q: string, cat: string) => Promise<CatRes>;
  placeholder?: string;
}

const CAT_LABEL: Record<string, string> = { future: 'Futures', fx: 'Forex', metal: 'Metalli', index: 'Indici', commodity: 'Materie prime', bond: 'Obbligazioni', crypto: 'Crypto', perp: 'Perpetual', stock: 'Azioni', etf: 'ETF', macro: 'Macro' };
const NEEDS: Record<string, string> = { oanda: 'Serve OANDA (conto demo gratuito): collegalo nel pannello Fonti dati.', alpaca: 'Serve Alpaca (conto paper gratuito): collegalo nel pannello Fonti dati.' };

export function symbolSearch(ctx: SearchCtx, prefill = '') {
  let cat = '', q = prefill, sel = 0, seq = 0, res: CatRes | null = null, rows: CatItem[] = [];
  const inp = el('input', { class: 'ss-inp', placeholder: ctx.placeholder || 'Cerca: XAUUSD, EURUSD, BTC, Apple, S&P 500, petrolio…', value: prefill, spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const chips = el('div', { class: 'ss-chips' });
  const list = el('div', { class: 'ss-list' });
  const foot = el('div', { class: 'ss-foot' });
  const box = el('div', { class: 'ss' }, el('div', { class: 'ss-top' }, el('span', { class: 'ss-ico', html: '<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="11" y1="11" x2="15" y2="15" stroke="currentColor" stroke-width="1.6"/></svg>' }), inp), chips, list, foot);

  const pick = (it: CatItem, how: 'open' | 'watch' | 'detach' = 'open') => {
    if (it.live === false && it.needs) { toast('Non ancora disponibile', NEEDS[it.needs] || '', 'warn', 6000); return; }
    if (ctx.onPick) { ctx.onPick(it); closeModals(); return; }
    if (how === 'watch') { ctx.addWatch(it.key); toast('Aggiunto alla watchlist', `${it.sym} · ${it.name}`, 'ok', 1800); return; }
    closeModals();
    if (how === 'detach') ctx.detach(it.key); else ctx.open(it.key);
  };

  const drawChips = () => {
    const counts = res?.counts || {}, total = Object.values(counts).reduce((a, b) => a + b, 0);
    chips.replaceChildren(el('button', { class: 'ss-chip' + (cat === '' ? ' on' : ''), onclick: () => { cat = ''; load(); inp.focus(); } }, 'Tutti', el('i', {}, String(total || ''))),
      ...(res?.cats || []).map(c => el('button', { class: 'ss-chip' + (cat === c.k ? ' on' : '') + (counts[c.k] ? '' : ' empty'), onclick: () => { cat = c.k; load(); inp.focus(); }, html: `${catIcon(c.k, 14)}<span>${c.label}</span><i>${counts[c.k] || 0}</i>` })));
  };

  const row = (it: CatItem, i: number) => {
    const fav = ctx.favs().includes(it.key);
    const r = el('div', { class: 'ss-row' + (i === sel ? ' sel' : '') + (it.live === false ? ' locked' : ''), onmousemove: () => { if (sel !== i) { sel = i; mark(); } }, onclick: () => pick(it) },
      el('span', { class: 'ss-icon', html: symIcon(it.icon, 28) }),
      el('div', { class: 'ss-main' }, el('div', { class: 'ss-sym' }, it.sym), el('div', { class: 'ss-name' }, it.name)),
      el('div', { class: 'ss-meta' }, el('span', { class: 'ss-tag' }, CAT_LABEL[it.cat] || it.cat), el('span', { class: 'ss-venue' }, [it.sub, it.venue].filter((x, k, a) => x && a.indexOf(x) === k).join(' · '))),
      it.live === false ? el('span', { class: 'ss-lock', title: NEEDS[it.needs || ''] || '' }, it.needs === 'oanda' ? 'OANDA' : 'Alpaca') : el('span', { class: 'ss-live', title: 'Tempo reale' }),
      el('div', { class: 'ss-acts' },
        el('button', { class: 'ss-act' + (fav ? ' on' : ''), title: fav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti', onclick: (e: MouseEvent) => { e.stopPropagation(); ctx.toggleFav(it); draw(); inp.focus(); } }, fav ? '★' : '☆'),
        el('button', { class: 'ss-act', title: 'Aggiungi alla watchlist (Ctrl+Invio)', onclick: (e: MouseEvent) => { e.stopPropagation(); pick(it, 'watch'); } }, '+'),
        el('button', { class: 'ss-act', title: 'Apri in una finestra separata (Maiusc+Invio)', onclick: (e: MouseEvent) => { e.stopPropagation(); pick(it, 'detach'); } }, '⧉')));
    return r;
  };
  const mark = () => list.querySelectorAll('.ss-row').forEach((r, i) => r.classList.toggle('sel', i === sel));

  const draw = () => {
    drawChips();
    list.replaceChildren();
    rows = [];
    if (!q && !cat) {
      const favKeys = ctx.favs(), byKey = new Map((res?.items || []).map(x => [x.key, x]));
      const rec = ctx.recents().filter(r => !favKeys.includes(r.key)).slice(0, 6);
      const favItems = favKeys.map(k => byKey.get(k) || ctx.recents().find(r => r.key === k)).filter(Boolean) as CatItem[];
      const sec = (t: string, items: CatItem[]) => { if (!items.length) return; list.append(el('div', { class: 'ss-sec' }, t)); items.forEach(it => { list.append(row(it, rows.length)); rows.push(it); }); };
      sec('Preferiti', favItems); sec('Recenti', rec);
      sec('In evidenza', (res?.items || []).filter(it => !favKeys.includes(it.key) && !rec.some(r => r.key === it.key)).slice(0, 40));
    } else {
      (res?.items || []).forEach(it => { list.append(row(it, rows.length)); rows.push(it); });
      if (!rows.length) list.append(el('div', { class: 'ss-empty' }, res ? `Nessun risultato per "${q}"${cat ? ' in ' + (CAT_LABEL[cat] || cat) : ''}.` : 'Cerco…'));
    }
    sel = Math.min(sel, Math.max(0, rows.length - 1)); mark();
    foot.replaceChildren(el('span', {}, res ? `${res.total.toLocaleString(LOCALE)} risultati` : ''), el('span', { class: 'flex1' }),
      el('span', { html: '<kbd>↑</kbd><kbd>↓</kbd> scegli · <kbd>Invio</kbd> apri · <kbd>Ctrl</kbd>+<kbd>Invio</kbd> watchlist · <kbd>Maiusc</kbd>+<kbd>Invio</kbd> nuova finestra · <kbd>Tab</kbd> categoria' }));
  };

  const load = async () => {
    const my = ++seq;
    try {
      const r = ctx.source ? await ctx.source(q, cat) : await getJSON<CatRes>(`/api/catalog?q=${encodeURIComponent(q)}&cat=${cat}&limit=${q || cat ? 120 : 60}`);
      if (my !== seq) return;
      res = r; sel = 0; draw();
    } catch { if (my === seq) { list.replaceChildren(el('div', { class: 'ss-empty' }, 'Catalogo non raggiungibile.')); } }
  };
  let tmr: any;
  inp.addEventListener('input', () => { q = inp.value; clearTimeout(tmr); tmr = setTimeout(load, 110); });
  inp.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(rows.length - 1, sel + 1); mark(); list.querySelectorAll('.ss-row')[sel]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); list.querySelectorAll('.ss-row')[sel]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter' && rows[sel]) { e.preventDefault(); pick(rows[sel], e.ctrlKey || e.metaKey ? 'watch' : e.shiftKey ? 'detach' : 'open'); }
    else if (e.key === 'Tab') {
      e.preventDefault(); const ks = ['', ...(res?.cats || []).map(c => c.k)]; const i = ks.indexOf(cat);
      cat = ks[(i + (e.shiftKey ? ks.length - 1 : 1)) % ks.length]; load();
    }
  });
  const bg = modal(ctx.title || 'Cerca simbolo', box, undefined, 860);
  bg.querySelector('.modal')!.classList.add('ss-modal');
  draw(); load();
  setTimeout(() => { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }, 30);
  return inp;
}
