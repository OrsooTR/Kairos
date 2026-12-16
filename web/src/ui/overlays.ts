import { el } from '../util';

export function toast(title: string, body = '', kind: '' | 'ok' | 'warn' | 'err' = '', ms = 4500, onclick?: () => void) {
  let box = document.querySelector('.toasts') as HTMLElement;
  if (!box) box = document.body.appendChild(el('div', { class: 'toasts' }));
  const t = box.appendChild(el('div', { class: `toast ${kind}`, style: onclick ? 'cursor:pointer' : undefined, onclick: onclick ? () => { onclick(); t.remove(); } : undefined }, el('b', {}, title), body));
  setTimeout(() => t.remove(), ms);
}

export function closeModals() { document.querySelectorAll('.modal-bg:not(.solo)').forEach(m => m.remove()); }

export function modal(title: string | HTMLElement, body: HTMLElement, foot?: HTMLElement, width?: number) {
  closeModals();
  const m = el('div', { class: 'modal', style: width ? `width:${width}px` : undefined },
    typeof title === 'string' ? el('div', { class: 'modal-h' }, title) : title, el('div', { class: 'modal-b' }, body), foot || null);
  // in una finestra staccata la finestra e' l'unico contenuto: non si chiude con Esc o clic sullo sfondo
  const solo = document.body.classList.contains('panel-mode') && !document.querySelector('.modal-bg');
  const bg = el('div', { class: 'modal-bg' + (solo ? ' solo' : ''), onmousedown: (e: MouseEvent) => { if (e.target === bg && !bg.classList.contains('solo')) bg.remove(); } }, m);
  bg.addEventListener('keydown', e => { if (e.key === 'Escape' && !bg.classList.contains('solo')) { e.stopPropagation(); bg.remove(); } });
  document.body.appendChild(bg);
  return bg;
}

/** Intestazione di finestra con il pulsante per staccarla in una finestra propria (altro monitor). */
export function detachHead(title: string, query: string, w = 1200, h = 820): HTMLElement {
  const detached = document.body.classList.contains('panel-mode');
  const head = el('div', { class: 'modal-h pk-h' }, el('span', {}, title), el('span', { class: 'flex1' }),
    detached ? null : el('button', { class: 'btn sm', title: 'Apri in una finestra separata (es. su un altro monitor)', onclick: () => {
      const native = (window as any).pywebview?.api;
      if (native?.open_window) native.open_window(query, 'Kairos · ' + title); else window.open('/?' + query, '_blank', `width=${w},height=${h}`);
      closeModals();
    } }, '⧉ Stacca'),
    detached ? null : el('button', { class: 'x', title: 'Chiudi', onclick: () => closeModals() }, '✕'));
  return head;
}

export interface PickItem { label: string; desc?: string; hint?: string; cat?: string; run: () => void; html?: string; }

/** Lista filtrabile da tastiera: usata per simboli, indicatori e command palette. */
export function picker(placeholder: string, items: PickItem[], opts: { grouped?: boolean; width?: number } = {}) {
  const input = el('input', { placeholder, autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const list = el('div');
  let sel = 0, shown: PickItem[] = [];
  const score = (it: PickItem, q: string) => {
    if (!q) return 1;
    const h = (it.label + ' ' + (it.desc || '') + ' ' + (it.cat || '')).toLowerCase();
    let s = 0;
    for (const w of q.toLowerCase().split(/\s+/).filter(Boolean)) {
      const k = h.indexOf(w);
      if (k >= 0) { s += k === 0 ? 3 : 1; continue; }
      // corrispondenza per sottosequenza (es. "xusdt" trova XAUUSDT)
      let j = 0; for (const ch of h) if (ch === w[j]) j++;
      if (j < w.length) return 0;
      s += 0.5;
    }
    if (it.label.toLowerCase().startsWith(q.toLowerCase())) s += 5;
    return s;
  };
  const draw = () => {
    const q = input.value.trim();
    shown = items.map((it, i) => ({ it, i, s: score(it, q) })).filter(x => x.s > 0).sort((a, b) => (q ? b.s - a.s || a.i - b.i : 0)).map(x => x.it).slice(0, 200);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.innerHTML = '';
    let cat = '';
    shown.forEach((it, i) => {
      if (opts.grouped && !q && it.cat && it.cat !== cat) { cat = it.cat; list.append(el('div', { class: 'list-cat' }, cat)); }
      const row = el('div', { class: 'list-item' + (i === sel ? ' sel' : ''), onmousedown: (e: MouseEvent) => { e.preventDefault(); pick(i); } },
        el('div', {}, el('div', { html: it.html || '' }, it.html ? '' : it.label), it.desc ? el('div', { class: 'd' }, it.desc) : null), it.hint ? el('span', { class: 'k' }, it.hint) : null);
      row.addEventListener('mousemove', () => { if (sel !== i) { sel = i; list.querySelectorAll('.list-item').forEach((r, k) => r.classList.toggle('sel', k === sel)); } });
      list.append(row);
    });
    if (!shown.length) list.append(el('div', { class: 'list-item muted' }, 'Nessun risultato'));
  };
  const pick = (i: number) => { const it = shown[i]; if (!it) return; bg.remove(); it.run(); };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { sel = Math.min(shown.length - 1, sel + 1); draw(); scrollSel(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); scrollSel(); e.preventDefault(); }
    else if (e.key === 'Enter') { pick(sel); e.preventDefault(); }
  });
  const scrollSel = () => (list.querySelector('.sel') as HTMLElement)?.scrollIntoView({ block: 'nearest' });
  const head = el('div', { class: 'modal-h' }, el('span', { class: 'muted', html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>' }), input);
  const bg = modal(head, list, undefined, opts.width);
  draw();
  input.focus();
  setTimeout(() => input.focus(), 0);
  return input;
}

export function menu(x: number, y: number, items: ({ label: string; hint?: string; run: () => void } | '-')[]) {
  document.querySelectorAll('.menu').forEach(m => m.remove());
  const m = el('div', { class: 'menu' });
  for (const it of items) {
    if (it === '-') { m.append(el('div', { class: 'msep' })); continue; }
    m.append(el('div', { class: 'mi', onclick: () => { m.remove(); it.run(); } }, it.label, it.hint ? el('span', { class: 'k' }, it.hint) : null));
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  const off = (e: MouseEvent) => { if (!m.contains(e.target as Node)) { m.remove(); removeEventListener('mousedown', off, true); } };
  setTimeout(() => addEventListener('mousedown', off, true), 0);
}
