/* Menu del simbolo in alto a sinistra: watchlist compatta con ultimo prezzo e variazione, ricerca dei contratti e
   aggiunta/rimozione dalla lista. Sostituisce il pannello watchlist sempre aperto. */
import { el } from '../util';
import { watchlist, type PanelCtx } from './panels';

export interface SymDropOpts {
  ctx: PanelCtx;
  /** ricerca in linea (contratti futures); se manca, la ricerca apre il dialogo completo */
  search?: (q: string) => Promise<{ key: string; sym: string; name: string; venue?: string }[]>;
  openDialog: (prefill: string) => void;
}

export function openSymDrop(anchor: HTMLElement, o: SymDropOpts) {
  if (document.querySelector('.syd')) { document.querySelector('.syd')!.remove(); return; }
  const { ctx } = o;
  const inp = el('input', { class: 'syd-in', placeholder: o.search ? 'Cerca un contratto: NQ, ES, GC, CL, 6E…' : 'Cerca un simbolo…', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const res = el('div', { class: 'syd-res hidden' });
  const head = el('div', { class: 'syd-wh' });
  const body = el('div', { class: 'syd-wl' });
  const pop = el('div', { class: 'syd' }, el('div', { class: 'syd-top' }, inp), res,
    el('div', { class: 'syd-sec' }, el('span', {}, 'Watchlist'), head), body,
    el('div', { class: 'syd-f' }, 'Clic per aprire · clic destro per togliere dalla lista · lettere sulla tastiera per cercare'));
  const panel = watchlist({ ...ctx, open: k => { close(); ctx.open(k); } });
  const close = () => { panel.unmount(); pop.remove(); removeEventListener('mousedown', off, true); removeEventListener('keydown', key, true); };
  const off = (e: MouseEvent) => { if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close(); };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); e.stopPropagation(); } };

  let sel = 0, items: { key: string; sym: string; name: string; venue?: string }[] = [], tmr: any, seq = 0;
  const drawRes = () => {
    res.classList.toggle('hidden', !inp.value.trim());
    const w = new Set(ctx.watch());
    res.replaceChildren(...(items.length ? items.slice(0, 12).map((it, i) => {
      const inW = w.has(it.key);
      return el('div', { class: 'syd-r' + (i === sel ? ' sel' : ''), onclick: () => { close(); ctx.open(it.key); } },
        el('span', { class: 'nm' }, it.sym), el('span', { class: 'ds' }, it.name), el('span', { class: 'vn' }, it.venue || ''),
        el('button', { class: 'syd-add' + (inW ? ' on' : ''), title: inW ? 'Togli dalla watchlist' : 'Aggiungi alla watchlist', onclick: (e: MouseEvent) => {
          e.stopPropagation();
          ctx.setWatch(inW ? ctx.watch().filter(k => k !== it.key) : [...ctx.watch(), it.key]);
          setTimeout(() => { drawRes(); panel.refresh?.(); }, 250);
        } }, inW ? '✓' : '+'));
    }) : [el('div', { class: 'syd-empty' }, inp.value.trim() ? 'Nessun risultato' : '')]));
  };
  inp.oninput = () => {
    if (!o.search) { const v = inp.value; close(); o.openDialog(v); return; }
    clearTimeout(tmr); sel = 0;
    const q = inp.value.trim(), my = ++seq;
    if (!q) { items = []; drawRes(); return; }
    tmr = setTimeout(async () => { const r = await o.search!(q).catch(() => []); if (my === seq) { items = r; drawRes(); } }, 120);
  };
  inp.onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, Math.max(0, Math.min(items.length, 12) - 1)); drawRes(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); drawRes(); e.preventDefault(); }
    else if (e.key === 'Enter' && items[sel]) { const k = items[sel].key; close(); ctx.open(k); }
  };

  document.body.append(pop);
  panel.mount(body, head);
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.max(6, r.left) + 'px'; pop.style.top = r.bottom + 4 + 'px';
  setTimeout(() => { addEventListener('mousedown', off, true); addEventListener('keydown', key, true); inp.focus(); });
  return { setQuery: (q: string) => { inp.value = q; inp.oninput?.(new Event('input')); } };
}
