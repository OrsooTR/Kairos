/* Gestore rapido degli indicatori: accendi/spegni, togli, rimetti quelli rimossi, aggiungi cercando. */
import type { Chart } from '../chart/Chart';
import { INDICATORS } from '../chart/indicators';
import { el } from '../util';

export interface IndMgrCtx {
  chart: () => Chart;
  recent: () => { id: string; inputs: Record<string, any>; sub: boolean; t: number }[];
  usage: () => Record<string, number>;
  settings: (c: Chart, uid: string) => void;
  restore: (r: { id: string; inputs: Record<string, any> }) => void;
  all: () => void;
  editor: () => void;
  info?: (c: Chart, uid: string) => void;
  infoId?: (id: string) => void;
}

const SUGGESTED = ['vwap', 'volume', 'cvd', 'abszones', 'sessions', 'compvp', 'calendar', 'ema'];

let open: HTMLElement | null = null;
export const closeIndManager = () => { open?.remove(); open = null; };
export const indManagerOpen = () => !!open;

export function indManager(x: number, y: number, ctx: IndMgrCtx) {
  if (open) { closeIndManager(); return; }
  const box = el('div', { class: 'popover ind-mgr' });
  open = box;
  let q = '', sel = 0;
  const search = el('input', { class: 'inp', placeholder: 'Aggiungi: scrivi il nome (VWAP, RSI, ABS…)', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const body = el('div', { class: 'im-body' });

  const args = (def: any, inputs: Record<string, any>) => def.inputs.filter((i: any) => i.type === 'int' || i.type === 'float').slice(0, 3).map((i: any) => inputs[i.key]).join(' ');
  const draw = () => {
    const c = ctx.chart(), parts: HTMLElement[] = [];
    if (q) {
      const ql = q.toLowerCase();
      const res = INDICATORS.filter(d => (d.name + ' ' + (d.short || '') + ' ' + d.cat).toLowerCase().includes(ql)).slice(0, 9);
      sel = Math.min(sel, Math.max(0, res.length - 1));
      parts.push(el('div', { class: 'im-cat' }, `Risultati (${res.length})`));
      res.forEach((d, k) => parts.push(el('div', { class: 'im-row add' + (k === sel ? ' sel' : ''), onmousedown: (e: MouseEvent) => { e.preventDefault(); c.addIndicator(d.id); q = ''; search.value = ''; draw(); } },
        el('span', { class: 'im-plus' }, '+'), el('span', { class: 'im-name' }, d.name), el('span', { class: 'im-tag' }, d.pane === 'sub' ? 'riquadro' : 'grafico'),
        el('button', { class: 'im-btn info', title: 'Come funziona e come si usa', onmousedown: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); closeIndManager(); ctx.infoId?.(d.id); } }, 'i'))));
      if (!res.length) parts.push(el('div', { class: 'im-empty' }, 'Nessun indicatore con questo nome.'));
      body.replaceChildren(...parts);
      return;
    }
    // sul grafico
    const inds = c.inds;
    const anyVisible = inds.some(i => !i.hidden);
    parts.push(el('div', { class: 'im-cat' }, `Sul grafico (${inds.length})`,
      inds.length ? el('button', { class: 'im-link', onclick: () => { inds.forEach(i => { if (i.hidden === anyVisible) return; c.toggleIndicator(i.uid); }); draw(); } }, anyVisible ? 'Nascondi tutti' : 'Mostra tutti') : null));
    if (!inds.length) parts.push(el('div', { class: 'im-empty' }, 'Nessun indicatore. Aggiungine uno cercandolo qui sopra.'));
    for (const i of inds) {
      parts.push(el('div', { class: 'im-row' + (i.hidden ? ' off' : '') },
        el('button', { class: 'sw' + (i.hidden ? '' : ' on'), title: i.hidden ? 'Mostra' : 'Nascondi', onclick: () => { c.toggleIndicator(i.uid); draw(); } }, el('span')),
        el('span', { class: 'im-name', title: i.def.name, onclick: () => { c.toggleIndicator(i.uid); draw(); } }, i.def.short || i.def.name, el('span', { class: 'im-args' }, ' ' + args(i.def, i.inputs))),
        el('span', { class: 'im-tag' }, i.pane === 'main' ? 'grafico' : 'riquadro'),
        el('button', { class: 'im-btn info', title: 'Come funziona e come si usa', onclick: () => { closeIndManager(); ctx.info?.(c, i.uid); } }, 'i'),
        el('button', { class: 'im-btn', title: 'Impostazioni', onclick: () => { closeIndManager(); ctx.settings(c, i.uid); } }, '⚙'),
        el('button', { class: 'im-btn', title: 'Togli dal grafico', onclick: () => { c.removeIndicator(i.uid); draw(); } }, '✕')));
    }
    // rimossi di recente
    const onChart = new Set(inds.map(i => i.def.id));
    const recent = ctx.recent().filter(r => INDICATORS.some(d => d.id === r.id)).slice(0, 6);
    if (recent.length) {
      parts.push(el('div', { class: 'im-cat' }, 'Rimossi di recente'));
      for (const r of recent) {
        const d = INDICATORS.find(x => x.id === r.id)!;
        parts.push(el('div', { class: 'im-row' },
          el('span', { class: 'im-plus' }, '↺'), el('span', { class: 'im-name' }, d.short || d.name, el('span', { class: 'im-args' }, ' ' + args(d, r.inputs))),
          el('span', { class: 'im-tag' }, d.pane === 'sub' ? 'riquadro' : 'grafico'),
          el('button', { class: 'im-btn wide', onclick: () => { ctx.restore(r); draw(); } }, 'Rimetti')));
      }
    }
    // piu' usati / suggeriti, non ancora sul grafico
    const use = ctx.usage();
    const ids = [...new Set([...Object.keys(use).sort((a, b) => use[b] - use[a]), ...SUGGESTED])].filter(id => !onChart.has(id) && !recent.some(r => r.id === id) && INDICATORS.some(d => d.id === id)).slice(0, 8);
    if (ids.length) {
      parts.push(el('div', { class: 'im-cat' }, Object.keys(use).length ? 'Usati spesso' : 'Suggeriti'));
      parts.push(el('div', { class: 'im-chips' }, ...ids.map(id => { const d = INDICATORS.find(x => x.id === id)!; return el('button', { class: 'chip', title: d.name, onclick: () => { c.addIndicator(id); draw(); } }, '+ ' + (d.short || d.name)); })));
    }
    parts.push(el('div', { class: 'im-foot' },
      el('button', { class: 'im-link', onclick: () => { closeIndManager(); ctx.all(); } }, `Sfoglia tutti i ${INDICATORS.length} indicatori`),
      el('button', { class: 'im-link', onclick: () => { closeIndManager(); ctx.editor(); } }, 'Scrivi il tuo…')));
    body.replaceChildren(...parts);
  };

  search.addEventListener('input', () => { q = search.value.trim(); sel = 0; draw(); });
  search.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { if (q) { q = ''; search.value = ''; draw(); } else closeIndManager(); return; }
    if (!q) return;
    const rows = body.querySelectorAll<HTMLElement>('.im-row.add');
    if (e.key === 'ArrowDown') { sel = Math.min(rows.length - 1, sel + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { rows[sel]?.dispatchEvent(new MouseEvent('mousedown')); e.preventDefault(); }
  });
  box.append(search, body);
  document.body.append(box);
  draw();
  const r = box.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  box.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  search.focus();
  const off = (e: MouseEvent) => { if (open === box && !box.contains(e.target as Node)) { closeIndManager(); removeEventListener('mousedown', off, true); } };
  setTimeout(() => addEventListener('mousedown', off, true), 0);
  (box as any).redraw = draw;
}

/** Ridisegna il gestore se aperto (dopo modifiche fatte altrove). */
export const refreshIndManager = () => (open as any)?.redraw?.();
