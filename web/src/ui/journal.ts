/* Journal dei trade: statistiche, curva dell'equity, dettaglio con screenshot, note e tag. */
import { api } from '../api';
import { el, fmtNum } from '../util';
import { closeModals, detachHead, modal, toast } from './overlays';
import { LOCALE } from '../i18n';

export interface JEntry {
  id: string; source: string; sym: string; side: 'long' | 'short'; units: number; entry: number; exit: number | null;
  sl: number | null; tp: number | null; open_t: number; close_t: number | null; pl: number | null; r: number | null;
  notes: string; tags: string[]; shot: boolean; session: string; weekday: number | null; dur_s?: number; setup?: string; rating?: number;
}

const WD = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];
const dt = (t: number | null) => (t ? new Date(t).toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const dur = (s?: number) => (s === undefined ? '—' : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${fmtNum(s / 3600, 1)}h` : `${fmtNum(s / 86400, 1)}g`);

function stats(xs: JEntry[]) {
  const closed = xs.filter(e => e.pl !== null);
  const wins = closed.filter(e => e.pl! > 0), losses = closed.filter(e => e.pl! < 0);
  const gw = wins.reduce((s, e) => s + e.pl!, 0), gl = -losses.reduce((s, e) => s + e.pl!, 0);
  const rs = closed.filter(e => e.r !== null).map(e => e.r!);
  let peak = 0, eq = 0, dd = 0;
  for (const e of closed) { eq += e.pl!; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  return {
    n: closed.length, win: closed.length ? wins.length / closed.length : 0, pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : 0,
    total: gw - gl, avgW: wins.length ? gw / wins.length : 0, avgL: losses.length ? gl / losses.length : 0,
    avgR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null, exp: closed.length ? (gw - gl) / closed.length : 0, dd,
  };
}

function equityCanvas(xs: JEntry[]): HTMLCanvasElement {
  const c = el('canvas', { class: 'eq-canvas' }) as HTMLCanvasElement;
  requestAnimationFrame(() => {
    const r = c.getBoundingClientRect(), dpr = devicePixelRatio || 1; c.width = r.width * dpr; c.height = r.height * dpr;
    const g = c.getContext('2d')!; g.scale(dpr, dpr);
    const pts: number[] = [0]; for (const e of xs) if (e.pl !== null) pts.push(pts[pts.length - 1] + e.pl);
    if (pts.length < 2) { g.fillStyle = '#4E5766'; g.font = '12px Inter, sans-serif'; g.fillText('La curva compare dopo i primi trade chiusi.', 12, r.height / 2); return; }
    const lo = Math.min(...pts), hi = Math.max(...pts), pad = (hi - lo) * 0.1 || 1, W = r.width, Hh = r.height;
    const y = (v: number) => Hh - 8 - ((v - lo + pad) / (hi - lo + 2 * pad)) * (Hh - 16), x = (i: number) => 8 + (i / (pts.length - 1)) * (W - 16);
    g.strokeStyle = '#1A1F27'; g.beginPath(); g.moveTo(0, y(0)); g.lineTo(W, y(0)); g.stroke();
    const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#E8EAED';
    const grd = g.createLinearGradient(0, 0, 0, Hh); grd.addColorStop(0, acc + '55'); grd.addColorStop(1, acc + '00');
    g.beginPath(); pts.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)))); g.lineTo(x(pts.length - 1), Hh); g.lineTo(x(0), Hh); g.closePath(); g.fillStyle = grd; g.fill();
    g.beginPath(); pts.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)))); g.strokeStyle = acc; g.lineWidth = 1.75; g.stroke();
  });
  return c;
}

export async function journalModal() {
  const box = el('div', { class: 'journal' });
  const bg = modal(detachHead('Journal dei trade', 'panel=journal'), box, undefined, 1200);
  bg.querySelector('.modal')!.classList.add('xl');
  let items: JEntry[] = [], filter = '', sel: JEntry | null = null;
  const load = async () => { items = (await api.journal()) as JEntry[]; draw(); };

  const detail = (e: JEntry) => {
    const notes = el('textarea', { class: 'inp area', placeholder: 'Perché sei entrato, cosa è successo, cosa rifaresti…' }, e.notes || '') as HTMLTextAreaElement;
    const tags = el('input', { class: 'inp', placeholder: 'Tag separati da virgola (es. breakout, ABS, NY open)', value: (e.tags || []).join(', ') }) as HTMLInputElement;
    const setup = el('input', { class: 'inp', placeholder: 'Setup', value: e.setup || '' }) as HTMLInputElement;
    const rating = el('select', { class: 'inp' }, ...[0, 1, 2, 3, 4, 5].map(v => el('option', { value: v, selected: (e.rating || 0) === v }, v ? '★'.repeat(v) : 'Voto esecuzione'))) as HTMLSelectElement;
    return el('div', { class: 'j-detail' },
      el('div', { class: 'j-head' }, el('b', { class: e.side === 'long' ? 'up' : 'down' }, e.side.toUpperCase()), ` ${e.units} ${e.sym} · ${dt(e.open_t)} → ${dt(e.close_t)} · `, el('span', { class: (e.pl ?? 0) >= 0 ? 'up' : 'down' }, e.pl !== null ? `${e.pl >= 0 ? '+' : ''}${fmtNum(e.pl, 2)}` : 'aperto'), e.r !== null ? ` · ${fmtNum(e.r, 2)}R` : ''),
      e.shot ? el('img', { class: 'j-shot', src: `/api/journal/${e.id}/shot.png?${Date.now()}` }) : el('div', { class: 'muted j-noshot' }, 'Nessuno screenshot: Kairos lo cattura da solo alla chiusura dei trade OANDA se il grafico del simbolo è aperto.'),
      el('div', { class: 'row2' }, setup, rating), tags, notes,
      el('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
        el('button', { class: 'btn', onclick: async () => { if (confirm('Eliminare questa voce del journal?')) { await api.delJournal(e.id); sel = null; load(); } } }, 'Elimina'),
        el('button', { class: 'btn primary', onclick: async () => { await api.updJournal(e.id, { notes: notes.value, tags: tags.value.split(',').map(x => x.trim()).filter(Boolean), setup: setup.value, rating: Number(rating.value) }); toast('Journal salvato', '', 'ok', 1500); load(); } }, 'Salva')));
  };

  const manual = () => {
    const f: Record<string, HTMLInputElement | HTMLSelectElement> = {
      sym: el('input', { class: 'inp', value: 'XAUUSD' }) as HTMLInputElement,
      side: el('select', { class: 'inp' }, el('option', { value: 'long' }, 'Long'), el('option', { value: 'short' }, 'Short')) as HTMLSelectElement,
      units: el('input', { class: 'inp num', type: 'number', value: '1' }) as HTMLInputElement,
      entry: el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Entrata' }) as HTMLInputElement,
      exit: el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Uscita' }) as HTMLInputElement,
      sl: el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'Stop iniziale' }) as HTMLInputElement,
      pl: el('input', { class: 'inp num', type: 'number', step: 'any', placeholder: 'P/L (vuoto = calcolato)' }) as HTMLInputElement,
      open: el('input', { class: 'inp', type: 'datetime-local' }) as HTMLInputElement,
      close: el('input', { class: 'inp', type: 'datetime-local' }) as HTMLInputElement,
    };
    const lbl = (k: string, t: string) => el('label', { class: 'field' }, el('span', {}, t), f[k]);
    return el('div', { class: 'j-detail' }, el('div', { class: 'j-head' }, 'Nuovo trade manuale'),
      el('div', { class: 'row2' }, lbl('sym', 'Simbolo'), lbl('side', 'Direzione')), el('div', { class: 'row2' }, lbl('units', 'Quantità'), lbl('sl', 'Stop')),
      el('div', { class: 'row2' }, lbl('entry', 'Entrata'), lbl('exit', 'Uscita')), el('div', { class: 'row2' }, lbl('open', 'Apertura'), lbl('close', 'Chiusura')), lbl('pl', 'P/L'),
      el('button', { class: 'btn primary', onclick: async () => {
        await api.addJournal({ sym: f.sym.value, side: f.side.value, units: f.units.value, entry: f.entry.value, exit: f.exit.value, sl: f.sl.value, pl: f.pl.value,
          open_t: f.open.value ? new Date(f.open.value).getTime() : Date.now(), close_t: f.close.value ? new Date(f.close.value).getTime() : null });
        sel = null; load();
      } }, 'Aggiungi'));
  };

  const csv = () => {
    const rows = ['apertura,chiusura,simbolo,direzione,quantita,entrata,uscita,stop,pl,r,sessione,tag,note'];
    for (const e of items) rows.push([dt(e.open_t), dt(e.close_t), e.sym, e.side, e.units, e.entry, e.exit ?? '', e.sl ?? '', e.pl ?? '', e.r ?? '', e.session, (e.tags || []).join(' '), JSON.stringify(e.notes || '')].join(','));
    (window as any).kairos?.saveText('kairos-journal.csv', rows.join('\n') + '\n');
  };

  let right: HTMLElement | null = null;
  const draw = () => {
    const xs = items.filter(e => !filter || [e.sym, e.side, e.session, ...(e.tags || []), e.setup || ''].join(' ').toLowerCase().includes(filter.toLowerCase()));
    const st = stats(xs);
    const card = (k: string, v: string, cls = '') => el('div', { class: 'stat-card' }, el('div', { class: 'k' }, k), el('div', { class: 'v num ' + cls }, v));
    const by = (key: (e: JEntry) => string, order: string[]) => order.map(k => { const g = xs.filter(e => key(e) === k), s = stats(g); return el('tr', {}, el('td', {}, k), el('td', { class: 'num' }, String(s.n)), el('td', { class: 'num' }, s.n ? fmtNum(s.win * 100, 0) + '%' : '—'), el('td', { class: 'num ' + (s.total >= 0 ? 'up' : 'down') }, s.n ? fmtNum(s.total, 2) : '—')); });
    const list = el('table', { class: 'j-table' }, el('tr', {}, ...['Chiusura', 'Simbolo', 'Dir.', 'Q.tà', 'Entrata', 'Uscita', 'P/L', 'R', 'Sessione', 'Tag'].map(h => el('th', {}, h))),
      ...[...xs].reverse().map(e => el('tr', { class: sel?.id === e.id ? 'sel' : '', onclick: () => { sel = e; draw(); } },
        el('td', {}, dt(e.close_t || e.open_t)), el('td', {}, e.sym), el('td', { class: e.side === 'long' ? 'up' : 'down' }, e.side === 'long' ? 'L' : 'S'), el('td', { class: 'num' }, String(e.units)),
        el('td', { class: 'num' }, fmtNum(e.entry, 2)), el('td', { class: 'num' }, e.exit !== null ? fmtNum(e.exit, 2) : '—'),
        el('td', { class: 'num ' + ((e.pl ?? 0) >= 0 ? 'up' : 'down') }, e.pl !== null ? fmtNum(e.pl, 2) : '—'), el('td', { class: 'num' }, e.r !== null ? fmtNum(e.r, 2) : '—'),
        el('td', {}, e.session), el('td', { class: 'muted' }, (e.tags || []).join(', ')))));
    right = sel ? detail(sel) : manual();
    box.replaceChildren(
      el('div', { class: 'j-left' },
        el('div', { style: 'display:flex;gap:8px' }, el('input', { class: 'inp', placeholder: 'Filtra per simbolo, sessione, tag…', value: filter, oninput: (ev: any) => { filter = ev.target.value; draw(); (box.querySelector('.j-left input') as HTMLInputElement)?.focus(); } }),
          el('button', { class: 'btn', onclick: () => { sel = null; draw(); } }, '+ Manuale'), el('button', { class: 'btn', onclick: csv }, 'CSV')),
        el('div', { class: 'stat-cards' }, card('Trade', String(st.n)), card('Vincenti', fmtNum(st.win * 100, 0) + '%'), card('Profit factor', isFinite(st.pf) ? fmtNum(st.pf, 2) : '∞'),
          card('P/L totale', `${st.total >= 0 ? '+' : ''}${fmtNum(st.total, 2)}`, st.total >= 0 ? 'up' : 'down'), card('R medio', st.avgR !== null ? fmtNum(st.avgR, 2) : '—'),
          card('Media vincita / perdita', `${fmtNum(st.avgW, 2)} / ${fmtNum(st.avgL, 2)}`), card('Max drawdown', fmtNum(st.dd, 2), 'down')),
        equityCanvas(xs),
        el('div', { class: 'row2' },
          el('table', { class: 'j-table small' }, el('tr', {}, ...['Sessione', 'N', 'Win', 'P/L'].map(h => el('th', {}, h))), ...by(e => e.session, ['Asia', 'Londra', 'New York', 'Fuori sessione'])),
          el('table', { class: 'j-table small' }, el('tr', {}, ...['Giorno', 'N', 'Win', 'P/L'].map(h => el('th', {}, h))), ...by(e => (e.weekday !== null ? WD[e.weekday] : '—'), WD.slice(0, 5)))),
        list),
      right);
  };
  box.append(el('div', { class: 'muted', style: 'padding:20px' }, 'Carico il journal…'));
  try { await load(); } catch (e: any) { box.replaceChildren(el('div', { class: 'form' }, 'Journal non disponibile: ' + (e.message || e))); }
  void closeModals;
}
