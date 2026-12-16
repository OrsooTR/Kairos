/* Docking dei pannelli: zone a sinistra, a destra e sotto i grafici, finestre flottanti dentro l'app e finestre
   separate. Si trascina un pannello dalla sua intestazione: un fantasma semitrasparente mostra dove finira'.
   Trascinato fuori dalla finestra diventa una finestra separata; una finestra separata trascinata sopra Kairos
   rientra nel punto indicato dal fantasma. */
import { el } from '../util';
import type { Panel } from './panels';

export type Region = 'left' | 'right' | 'bottom';
export interface DockItem { id: string; r: number }
export interface DockFloat { id: string; x: number; y: number; w: number; h: number }
export interface DockState {
  left: { w: number; items: DockItem[] };
  right: { w: number; items: DockItem[] };
  bottom: { h: number; items: DockItem[] };
  float: DockFloat[];
}
export const emptyDock = (): DockState => ({ left: { w: 300, items: [] }, right: { w: 320, items: [] }, bottom: { h: 280, items: [] }, float: [] });

type Target =
  | { kind: 'region'; region: Region; index: number; rect: DOMRect | { left: number; top: number; width: number; height: number } }
  | { kind: 'float'; x: number; y: number; w: number; h: number }
  | { kind: 'outside' }
  | null;

interface Frame { id: string; el: HTMLElement; head: HTMLElement; title: HTMLElement; body: HTMLElement; panel: Panel; mounted: boolean }

export interface DockHooks {
  panels: () => Panel[];
  save: () => void;
  layout: () => void;                     // i grafici si ridimensionano
  detach: (id: string, sx: number, sy: number) => void;
  sizeOf?: (id: string) => { w: number; h: number };
  solo?: boolean;                         // finestra con un solo pannello: niente trascinamento interno
}

const EDGE = 64;

export class Dock {
  state: DockState;
  root: HTMLElement; main: HTMLElement; center: HTMLElement; floats: HTMLElement; ghost: HTMLElement; chip: HTMLElement;
  regions: Record<Region, HTMLElement>;
  frames = new Map<string, Frame>();
  hooks: DockHooks;
  onChange: () => void = () => {};
  private dragging: { id: string; startX: number; startY: number; moved: boolean; fromFloat: DockFloat | null; offX: number; offY: number } | null = null;
  private target: Target = null;
  private z = 10;

  constructor(state: DockState, center: HTMLElement, hooks: DockHooks) {
    this.state = state; this.hooks = hooks; this.center = center;
    this.regions = { left: el('div', { class: 'dk-region left' }), right: el('div', { class: 'dk-region right' }), bottom: el('div', { class: 'dk-region bottom' }) };
    this.main = el('div', { class: 'dk-main' });
    this.root = el('div', { class: 'dockroot' }, this.main, this.regions.bottom);
    this.floats = el('div', { class: 'dk-floats' });
    this.ghost = el('div', { class: 'dock-ghost hidden' }, el('span', { class: 'lbl' }));
    this.chip = el('div', { class: 'dock-chip hidden' });
    document.body.append(this.ghost, this.chip);
    addEventListener('resize', () => this.clampFloats());
  }

  // ------------------------------------------------------------------ stato
  where(id: string): { region?: Region; float?: DockFloat } | null {
    for (const r of ['left', 'right', 'bottom'] as Region[]) if (this.state[r].items.some(i => i.id === id)) return { region: r };
    const f = this.state.float.find(x => x.id === id);
    return f ? { float: f } : null;
  }
  has(id: string) { return !!this.where(id); }
  ids(): string[] { return [...this.state.left.items, ...this.state.right.items, ...this.state.bottom.items].map(i => i.id).concat(this.state.float.map(f => f.id)); }
  mounted(): Panel[] { return this.ids().map(id => this.frames.get(id)?.panel).filter(Boolean) as Panel[]; }

  private remove(id: string) {
    for (const r of ['left', 'right', 'bottom'] as Region[]) {
      const it = this.state[r].items, k = it.findIndex(i => i.id === id);
      if (k >= 0) {
        const [gone] = it.splice(k, 1);
        if (it.length) { const add = gone.r / it.length; it.forEach(i => { i.r += add; }); }
      }
    }
    this.state.float = this.state.float.filter(f => f.id !== id);
  }
  private insert(id: string, region: Region, index: number) {
    const it = this.state[region].items;
    const r = it.length ? 1 / (it.length + 1) : 1;
    it.forEach(i => { i.r *= 1 - r; });
    it.splice(Math.max(0, Math.min(index, it.length)), 0, { id, r });
  }

  /** Apre un pannello (se e' gia' aperto non fa nulla). */
  open(id: string, region: Region = 'right', index = 99) {
    if (this.has(id)) { this.flash(id); return; }
    this.insert(id, region, index);
    this.render(); this.hooks.save();
  }
  openFloat(id: string, w: number, h: number) {
    if (this.has(id)) { this.flash(id); return; }
    const x = Math.max(20, (innerWidth - w) / 2), y = Math.max(50, (innerHeight - h) / 2);
    this.state.float.push({ id, x, y, w, h });
    this.render(); this.hooks.save();
  }
  close(id: string) {
    this.remove(id);
    this.render(); this.hooks.save();
  }
  toggle(id: string, region: Region = 'right') { this.has(id) ? this.close(id) : this.open(id, region); }

  private flash(id: string) {
    const f = this.frames.get(id); if (!f) return;
    f.el.classList.remove('flash'); void f.el.offsetWidth; f.el.classList.add('flash');
    const fl = this.state.float.find(x => x.id === id);
    if (fl) f.el.parentElement!.style.zIndex = String(++this.z);
  }

  // ------------------------------------------------------------------ disegno
  private frame(id: string): Frame | null {
    let f = this.frames.get(id);
    if (f) return f;
    const panel = this.hooks.panels().find(p => p.id === id); if (!panel) return null;
    const title = el('span', { class: 'dp-title' }, panel.title);
    const head = el('div', { class: 'panel-h dp-h' }, el('span', { class: 'dp-grip', title: 'Trascina per spostare il pannello' }, '⠿'), title, el('span', { class: 'sp' }));
    const body = el('div', { class: 'panel-b' });
    const frameEl = el('div', { class: 'dpanel', 'data-id': id }, head, body);
    f = { id, el: frameEl, head, title, body, panel, mounted: false };
    this.frames.set(id, f);
    head.addEventListener('pointerdown', e => this.startDrag(e, id));
    return f;
  }

  private mount(f: Frame) {
    if (f.mounted) return;
    f.head.querySelectorAll('.dp-own').forEach(x => x.remove());
    f.panel.mount(f.body, f.head);
    const own = el('span', { class: 'dp-own' },
      this.hooks.solo ? null : el('button', { class: 'x', title: 'Finestra flottante dentro Kairos', onclick: () => this.toFloat(f.id) }, '❐'),
      this.hooks.solo ? null : el('button', { class: 'x dt', title: 'Apri in una finestra separata (altro monitor)', onclick: () => { const r = f.el.getBoundingClientRect(); this.close(f.id); this.hooks.detach(f.id, screenX + r.left + 20, screenY + r.top + 40); } }, '⧉'),
      this.hooks.solo ? null : el('button', { class: 'x', title: 'Chiudi', onclick: () => this.close(f.id) }, '✕'));
    f.head.append(own);
    f.mounted = true;
  }

  private unmount(f: Frame) {
    if (!f.mounted) return;
    try { f.panel.unmount(); } catch { /* */ }
    f.body.replaceChildren(); f.body.className = 'panel-b';
    f.head.replaceChildren(f.head.children[0], f.title, el('span', { class: 'sp' }));
    f.mounted = false;
    f.el.remove();
  }

  render() {
    const st = this.state;
    // pannelli chiusi
    const open = new Set(this.ids());
    for (const [id, f] of this.frames) if (!open.has(id)) { this.unmount(f); this.frames.delete(id); }
    // zone laterali e inferiore
    const mkStack = (r: Region) => {
      const box = this.regions[r], items = st[r].items, vert = r !== 'bottom';
      box.replaceChildren();
      box.classList.toggle('empty', !items.length);
      items.forEach((it, k) => {
        const f = this.frame(it.id); if (!f) return;
        f.el.style.flex = `${it.r} 1 0`;
        box.append(f.el);
        this.mount(f);
        if (k < items.length - 1) box.append(this.splitter(r, k, vert));
      });
    };
    (['left', 'right', 'bottom'] as Region[]).forEach(mkStack);
    this.regions.left.style.width = st.left.items.length ? st.left.w + 'px' : '0';
    this.regions.right.style.width = st.right.items.length ? st.right.w + 'px' : '0';
    this.regions.bottom.style.height = st.bottom.items.length ? st.bottom.h + 'px' : '0';
    this.main.replaceChildren(
      this.regions.left, st.left.items.length ? this.edge('left') : '',
      this.center,
      st.right.items.length ? this.edge('right') : '', this.regions.right);
    this.root.replaceChildren(this.main, st.bottom.items.length ? this.edge('bottom') : '', this.regions.bottom);
    // finestre flottanti
    const keep = new Set<HTMLElement>();
    for (const fl of st.float) {
      const f = this.frame(fl.id); if (!f) continue;
      let w = f.el.parentElement as HTMLElement | null;
      if (!w || !w.classList.contains('dk-float')) {
        w = el('div', { class: 'dk-float' });
        const grip = el('div', { class: 'dk-resize', title: 'Trascina per ridimensionare' });
        grip.addEventListener('pointerdown', e => this.startResize(e, fl, w!));
        w.append(f.el, grip);
        w.addEventListener('pointerdown', () => { w!.style.zIndex = String(++this.z); }, true);
        w.style.zIndex = String(++this.z);
      }
      Object.assign(w.style, { left: fl.x + 'px', top: fl.y + 'px', width: fl.w + 'px', height: fl.h + 'px' });
      f.el.style.flex = '1 1 0';
      this.floats.append(w);
      keep.add(w);
      this.mount(f);
    }
    for (const w of [...this.floats.children] as HTMLElement[]) if (!keep.has(w)) w.remove();
    this.hooks.layout();
    this.onChange();
  }

  private clampFloats() {
    let ch = false;
    for (const f of this.state.float) {
      const nx = Math.max(0, Math.min(f.x, innerWidth - 120)), ny = Math.max(0, Math.min(f.y, innerHeight - 60));
      if (nx !== f.x || ny !== f.y) { f.x = nx; f.y = ny; ch = true; }
    }
    if (ch) this.render();
  }

  private splitter(r: Region, k: number, vert: boolean) {
    const s = el('div', { class: 'dk-split ' + (vert ? 'h' : 'v') });
    s.addEventListener('pointerdown', e => {
      e.preventDefault(); s.setPointerCapture(e.pointerId);
      const items = this.state[r].items, a = items[k], b = items[k + 1];
      const box = this.regions[r].getBoundingClientRect(), tot = vert ? box.height : box.width, sum = a.r + b.r;
      const start = vert ? e.clientY : e.clientX, ra = a.r;
      const mv = (ev: PointerEvent) => {
        const d = ((vert ? ev.clientY : ev.clientX) - start) / tot;
        a.r = Math.max(0.08, Math.min(sum - 0.08, ra + d)); b.r = sum - a.r;
        const fa = this.frames.get(a.id), fb = this.frames.get(b.id);
        if (fa) fa.el.style.flex = `${a.r} 1 0`; if (fb) fb.el.style.flex = `${b.r} 1 0`;
      };
      const up = () => { s.removeEventListener('pointermove', mv); s.removeEventListener('pointerup', up); this.hooks.save(); this.hooks.layout(); };
      s.addEventListener('pointermove', mv); s.addEventListener('pointerup', up);
    });
    return s;
  }

  private edge(r: Region) {
    const vert = r !== 'bottom';
    const s = el('div', { class: 'dk-edge ' + (vert ? 'v' : 'h'), title: 'Trascina per ridimensionare' });
    s.addEventListener('pointerdown', e => {
      e.preventDefault(); s.setPointerCapture(e.pointerId);
      const start = vert ? e.clientX : e.clientY;
      const w0 = r === 'bottom' ? this.state.bottom.h : this.state[r].w;
      const mv = (ev: PointerEvent) => {
        const d = (vert ? ev.clientX : ev.clientY) - start;
        if (r === 'left') { this.state.left.w = Math.max(200, Math.min(innerWidth * 0.6, w0 + d)); this.regions.left.style.width = this.state.left.w + 'px'; }
        else if (r === 'right') { this.state.right.w = Math.max(200, Math.min(innerWidth * 0.6, w0 - d)); this.regions.right.style.width = this.state.right.w + 'px'; }
        else { this.state.bottom.h = Math.max(120, Math.min(innerHeight * 0.75, w0 - d)); this.regions.bottom.style.height = this.state.bottom.h + 'px'; }
        this.hooks.layout();
      };
      const up = () => { s.removeEventListener('pointermove', mv); s.removeEventListener('pointerup', up); this.hooks.save(); };
      s.addEventListener('pointermove', mv); s.addEventListener('pointerup', up);
    });
    return s;
  }

  private startResize(e: PointerEvent, fl: DockFloat, w: HTMLElement) {
    e.preventDefault(); e.stopPropagation();
    const g = e.currentTarget as HTMLElement; g.setPointerCapture(e.pointerId);
    const sx = e.clientX, sy = e.clientY, w0 = fl.w, h0 = fl.h;
    const mv = (ev: PointerEvent) => { fl.w = Math.max(260, w0 + ev.clientX - sx); fl.h = Math.max(160, h0 + ev.clientY - sy); w.style.width = fl.w + 'px'; w.style.height = fl.h + 'px'; };
    const up = () => { g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up); this.hooks.save(); };
    g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up);
  }

  toFloat(id: string) {
    const f = this.frames.get(id), r = f?.el.getBoundingClientRect();
    const sz = this.hooks.sizeOf?.(id) || { w: 420, h: 520 };
    this.remove(id);
    this.state.float.push({ id, x: r ? r.left + 30 : 120, y: r ? r.top + 30 : 120, w: Math.max(sz.w, r?.width || 0), h: Math.max(sz.h, Math.min(r?.height || 0, innerHeight - 100)) });
    this.render(); this.hooks.save();
  }

  // ------------------------------------------------------------------ trascinamento
  private startDrag(e: PointerEvent, id: string) {
    if (this.hooks.solo || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, a, .dp-own')) return;
    const fl = this.state.float.find(f => f.id === id) || null;
    const fr = this.frames.get(id)!.el.getBoundingClientRect();
    this.dragging = { id, startX: e.clientX, startY: e.clientY, moved: false, fromFloat: fl, offX: e.clientX - fr.left, offY: e.clientY - fr.top };
    const head = e.currentTarget as HTMLElement; head.setPointerCapture(e.pointerId);
    const mv = (ev: PointerEvent) => this.dragMove(ev.clientX, ev.clientY);
    const up = (ev: PointerEvent) => {
      head.removeEventListener('pointermove', mv); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up);
      this.dragEnd(ev.clientX, ev.clientY, ev.screenX, ev.screenY);
    };
    head.addEventListener('pointermove', mv); head.addEventListener('pointerup', up); head.addEventListener('pointercancel', up);
  }

  private dragMove(x: number, y: number) {
    const d = this.dragging; if (!d) return;
    if (!d.moved) {
      if (Math.hypot(x - d.startX, y - d.startY) < 5) return;
      d.moved = true;
      document.body.classList.add('dk-dragging');
      this.frames.get(d.id)?.el.classList.add('dk-src');
    }
    // una finestra flottante si sposta in diretta
    if (d.fromFloat) {
      const w = this.frames.get(d.id)!.el.parentElement as HTMLElement;
      d.fromFloat.x = x - d.offX; d.fromFloat.y = y - d.offY;
      w.style.left = d.fromFloat.x + 'px'; w.style.top = d.fromFloat.y + 'px';
    }
    this.showTarget(d.id, x, y, !!d.fromFloat);
  }

  private dragEnd(x: number, y: number, sx: number, sy: number) {
    const d = this.dragging; this.dragging = null;
    document.body.classList.remove('dk-dragging');
    this.frames.get(d?.id || '')?.el.classList.remove('dk-src');
    this.hideGhost();
    if (!d || !d.moved) return;
    const t = this.target; this.target = null;
    this.apply(d.id, t, sx, sy, d.fromFloat);
  }

  /** Destinazione sotto il puntatore e fantasma che la mostra. */
  showTarget(id: string, x: number, y: number, movingFloat = false) {
    const t = this.targetAt(id, x, y, movingFloat);
    this.target = t;
    const g = this.ghost, lbl = g.querySelector('.lbl') as HTMLElement;
    const title = this.hooks.panels().find(p => p.id === id)?.title || id;
    if (!t || (t.kind === 'float' && movingFloat)) { this.hideGhost(); this.chipAt(x, y, title, movingFloat ? '' : 'Rilascia qui per una finestra flottante'); if (movingFloat) this.chip.classList.add('hidden'); return; }
    if (t.kind === 'outside') { g.classList.add('hidden'); this.chipAt(Math.max(10, Math.min(innerWidth - 230, x)), Math.max(10, Math.min(innerHeight - 40, y)), title, 'Rilascia fuori: finestra separata'); return; }
    const r = t.kind === 'float' ? { left: t.x, top: t.y, width: t.w, height: t.h } : t.rect;
    Object.assign(g.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    lbl.textContent = t.kind === 'float' ? 'Finestra flottante' : t.region === 'bottom' ? 'Sotto i grafici' : t.region === 'left' ? 'A sinistra' : 'A destra';
    g.classList.remove('hidden');
    g.classList.toggle('float', t.kind === 'float');
    this.chipAt(x, y, title, '');
  }

  private chipAt(x: number, y: number, title: string, hint: string) {
    const c = this.chip;
    c.replaceChildren(el('b', {}, title), hint ? el('span', {}, hint) : '');
    c.style.left = x + 14 + 'px'; c.style.top = y + 12 + 'px';
    c.classList.remove('hidden');
  }
  hideGhost() { this.ghost.classList.add('hidden'); this.chip.classList.add('hidden'); }

  private targetAt(id: string, x: number, y: number, movingFloat: boolean): Target {
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { kind: 'outside' };
    const root = this.root.getBoundingClientRect();
    if (x < root.left || x > root.right || y < root.top || y > root.bottom) return null;
    const st = this.state;
    // sopra un pannello agganciato: dividilo
    for (const r of ['left', 'right', 'bottom'] as Region[]) {
      const items = st[r].items;
      for (let k = 0; k < items.length; k++) {
        if (items[k].id === id && items.length === 1) continue;
        const f = this.frames.get(items[k].id); if (!f || items[k].id === id) continue;
        const b = f.el.getBoundingClientRect();
        if (x < b.left || x > b.right || y < b.top || y > b.bottom) continue;
        if (r === 'bottom') {
          const before = x < b.left + b.width / 2;
          return { kind: 'region', region: r, index: before ? k : k + 1, rect: { left: before ? b.left : b.left + b.width / 2, top: b.top, width: b.width / 2, height: b.height } };
        }
        const before = y < b.top + b.height / 2;
        return { kind: 'region', region: r, index: before ? k : k + 1, rect: { left: b.left, top: before ? b.top : b.top + b.height / 2, width: b.width, height: b.height / 2 } };
      }
    }
    const mainR = this.main.getBoundingClientRect();
    // bordi dell'area dei grafici: nuova colonna o riga
    const c = this.center.getBoundingClientRect();
    const reg = (region: Region) => {
      const items = st[region].items.filter(i => i.id !== id);
      if (region === 'bottom') {
        const h = st.bottom.items.length ? st.bottom.h : 280;
        return { kind: 'region' as const, region, index: items.length, rect: { left: root.left, top: root.bottom - h, width: root.width, height: h } };
      }
      const w = st[region].items.length ? st[region].w : 320;
      const left = region === 'left' ? mainR.left : mainR.right - w;
      const rr = this.regions[region].getBoundingClientRect();
      if (items.length) return { kind: 'region' as const, region, index: items.length, rect: { left: rr.left, top: rr.bottom - Math.min(rr.height / 2, 260), width: rr.width, height: Math.min(rr.height / 2, 260) } };
      return { kind: 'region' as const, region, index: 0, rect: { left, top: mainR.top, width: w, height: mainR.height } };
    };
    if (y > root.bottom - EDGE && y <= root.bottom) return reg('bottom');
    if (x < c.left + EDGE && x >= mainR.left) return reg('left');
    if (x > c.right - EDGE && x <= mainR.right) return reg('right');
    // zona vuota a destra/sinistra gia' occupata ma con spazio sotto: aggiungi in coda
    for (const r of ['left', 'right'] as Region[]) {
      const rr = this.regions[r].getBoundingClientRect();
      if (rr.width && x >= rr.left && x <= rr.right && y >= rr.top && y <= rr.bottom) return reg(r);
    }
    const bb = this.regions.bottom.getBoundingClientRect();
    if (bb.height && x >= bb.left && x <= bb.right && y >= bb.top && y <= bb.bottom) return reg('bottom');
    // al centro: finestra flottante
    const sz = this.hooks.sizeOf?.(id) || { w: 420, h: 520 };
    if (movingFloat) return { kind: 'float', x: 0, y: 0, w: 0, h: 0 };
    const w = Math.min(sz.w, innerWidth - 40), h = Math.min(sz.h, innerHeight - 80);
    return { kind: 'float', x: Math.max(10, Math.min(innerWidth - w - 10, x - 60)), y: Math.max(40, Math.min(innerHeight - h - 10, y - 14)), w, h };
  }

  private apply(id: string, t: Target, sx: number, sy: number, fromFloat: DockFloat | null) {
    if (!t) { if (fromFloat) { this.clampFloats(); this.hooks.save(); } return; }
    if (t.kind === 'outside') { this.close(id); this.hooks.detach(id, sx, sy); return; }
    if (t.kind === 'float') {
      if (fromFloat) { this.hooks.save(); return; }
      this.remove(id);
      this.state.float.push({ id, x: t.x, y: t.y, w: t.w, h: t.h });
    } else {
      // stesso pannello nella stessa zona: correggi l'indice dopo la rimozione
      const cur = this.state[t.region].items.findIndex(i => i.id === id);
      let idx = t.index;
      if (cur >= 0 && cur < idx) idx -= 1;
      this.remove(id);
      this.insert(id, t.region, idx);
    }
    this.render(); this.hooks.save();
  }

  // ------------------------------------------------------------------ rientro da una finestra separata
  /** Coordinate di schermo della finestra separata -> coordinate in questa finestra. */
  private toClient(sx: number, sy: number) {
    const bx = Math.max(0, (outerWidth - innerWidth) / 2);
    const by = Math.max(0, outerHeight - innerHeight - bx);
    return { x: sx - screenX - bx, y: sy - screenY - by };
  }
  externalMove(id: string, sx: number, sy: number) {
    const { x, y } = this.toClient(sx, sy);
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) { this.hideGhost(); this.target = null; return false; }
    this.showTarget(id, x, y);
    return true;
  }
  externalDrop(id: string, sx: number, sy: number): boolean {
    const { x, y } = this.toClient(sx, sy);
    this.hideGhost();
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) { this.target = null; return false; }
    const t = this.targetAt(id, x, y, false); this.target = null;
    if (!t || t.kind === 'outside') return false;
    this.remove(id);
    if (t.kind === 'float') this.state.float.push({ id, x: t.x, y: t.y, w: t.w, h: t.h });
    else this.insert(id, t.region, t.index);
    this.render(); this.hooks.save();
    return true;
  }
}
