/* Pannelli di contesto: calendario economico, correlazioni live e statistiche di sessione. */
import { api } from '../api';
import * as data from '../data';
import type { Bar, SymbolInfo } from '../types';
import { el, fmtNum, fmtPrice } from '../util';
import type { Panel, PanelCtx } from './panels';
import { detachHead, modal } from './overlays';
import * as NB from '../chart/newsbias';
import { LOCALE } from '../i18n';

const IMPACT: Record<string, string> = { High: 'Alto', Medium: 'Medio', Low: 'Basso', Holiday: 'Festivo' };

export function nextEvent(currencies = ['USD']): data.CalEvent | null {
  const ev = data.calendar() || [], now = Date.now();
  return ev.find(e => e.t > now - 60_000 && e.impact === 'High' && currencies.includes(e.country)) || null;
}

export function countdown(ms: number): string {
  if (ms <= 0) return 'ora';
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}g ${h}h` : h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(s % 60).padStart(2, '0')}s`;
}

// ------------------------------------------------------------------ calendario
export function calendarPanel(ctx: PanelCtx): Panel {
  let body: HTMLElement, timer: any, filter = 'USD', minImp = 'High';
  const rank: Record<string, number> = { High: 3, Medium: 2, Low: 1, Holiday: 0 };
  const draw = () => {
    if (!body) return;
    const ev = data.calendar();
    if (!ev) { body.replaceChildren(el('div', { class: 'form muted' }, data.dataError('cal') ? 'Calendario non raggiungibile: riprovo tra poco.' : 'Carico il calendario…')); return; }
    const now = Date.now(), list = ev.filter(e => (filter === 'Tutte' || e.country === filter) && (rank[e.impact] ?? 0) >= rank[minImp] && e.t > now - 2 * 86400_000);
    const head = el('div', { class: 'form', style: 'grid-template-columns:1fr 1fr;padding-bottom:4px' },
      el('select', { class: 'inp', onchange: (e: any) => { filter = e.target.value; draw(); } }, ...['USD', 'EUR', 'GBP', 'CNY', 'JPY', 'Tutte'].map(c => el('option', { value: c, selected: c === filter }, c))),
      el('select', { class: 'inp', onchange: (e: any) => { minImp = e.target.value; draw(); } }, ...['High', 'Medium', 'Low'].map(c => el('option', { value: c, selected: c === minImp }, 'Impatto ' + IMPACT[c].toLowerCase()))));
    let day = '';
    const rows: HTMLElement[] = [];
    for (const e of list) {
      const d = new Date(e.t), dk = d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });
      if (dk !== day) { day = dk; rows.push(el('div', { class: 'list-cat' }, dk)); }
      const past = e.t < now;
      const sym = ctx.active()?.name || 'XAUUSD', a = NB.analyze(e, sym);
      let bias: HTMLElement | null = null;
      if (a.rule) {
        if (!past) bias = el('div', { class: 'cal-bias' }, el('span', { class: a.ifAbove > 0 ? 'up' : 'down' }, `sopra le attese ${NB.dirArrow(a.ifAbove)} ${NB.dirWord(a.ifAbove)}`), ' · ', el('span', { class: a.ifBelow > 0 ? 'up' : 'down' }, `sotto ${NB.dirArrow(a.ifBelow)} ${NB.dirWord(a.ifBelow)}`), ` ${sym}`);
        else if (a.a !== null) bias = el('div', { class: 'cal-bias' }, el('b', { class: a.score > 0 ? 'up' : a.score < 0 ? 'down' : '' }, `${NB.dirArrow(Math.sign(a.score))} ${Math.abs(a.score) < 0.6 ? 'in linea' : NB.dirWord(Math.sign(a.score))}`), ` ${sym} · sorpresa ${a.surprise >= 0 ? '+' : ''}${a.surprise.toFixed(1)}${e.actual_src ? ' · dato ' + e.actual_src : ''}`);
      }
      rows.push(el('div', { class: 'cal-row' + (past ? ' past' : '') },
        el('span', { class: 'num' }, d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })),
        el('span', { class: 'imp ' + e.impact }),
        el('div', {}, el('div', {}, el('b', {}, e.country), ' ', e.title),
          el('div', { class: 'meta num' }, e.actual ? `effettivo ${e.actual} · ` : '', e.forecast ? `atteso ${e.forecast} · ` : '', e.previous ? `prec. ${e.previous}` : '', !past ? ` · tra ${countdown(e.t - now)}` : ''), bias)));
    }
    if (!rows.length) rows.push(el('div', { class: 'form muted' }, 'Nessun evento con questi filtri.'));
    body.replaceChildren(head, ...rows, el('div', { class: 'form muted', style: 'font-size:10.5px' }, 'Fonte: calendario pubblico di ForexFactory. Orari nel fuso del tuo PC. Per vederli sul grafico aggiungi l\'indicatore "Calendario economico".'));
  };
  return {
    id: 'cal', title: 'Calendario economico', icon: 'cal',
    mount(b) { body = b; draw(); timer = setInterval(draw, 1000); },
    unmount() { clearInterval(timer); },
    refresh: draw,
  };
}

// ------------------------------------------------------------------ correlazioni
export function correlPanel(ctx: PanelCtx): Panel {
  let body: HTMLElement, timer: any, tf = 300, n = 120, rows: any[] | null = null, err = '';
  const load = async () => { try { rows = (await api.correlations(tf, n)).rows; err = ''; } catch (e: any) { err = String(e.message || e); } draw(); };
  const draw = () => {
    if (!body) return;
    const head = el('div', { class: 'form', style: 'grid-template-columns:1fr 1fr;padding-bottom:4px' },
      el('select', { class: 'inp', onchange: (e: any) => { tf = Number(e.target.value); load(); } }, ...[[60, '1m'], [300, '5m'], [900, '15m'], [3600, '1h'], [86400, '1D']].map(([v, l]) => el('option', { value: v, selected: v === tf }, 'Rendimenti ' + l))),
      el('select', { class: 'inp', onchange: (e: any) => { n = Number(e.target.value); load(); } }, ...[60, 120, 250, 500].map(v => el('option', { value: v, selected: v === n }, `${v} barre`))));
    const list: HTMLElement[] = [el('div', { class: 'thead corr-grid' }, el('span', {}, 'Mercato'), el('span', { class: 'r' }, 'Ultimo'), el('span', { class: 'r' }, 'Var %'), el('span', { class: 'r' }, 'ρ con oro'))];
    for (const r of rows || []) {
      const c = r.corr as number | null;
      const col = c === null ? 'var(--text-3)' : c >= 0 ? 'var(--up)' : 'var(--down)';
      list.push(el('div', { class: 'corr-grid corr-row', title: r.desc, onclick: () => ctx.open(r.key) },
        el('span', {}, el('b', {}, r.name)),
        el('span', { class: 'r num' }, r.last !== undefined ? fmtPrice(r.last, r.digits) : '—'),
        el('span', { class: 'r num ' + ((r.chg ?? 0) >= 0 ? 'up' : 'down') }, r.chg != null ? `${r.chg >= 0 ? '+' : ''}${fmtNum(r.chg, 2)}` : '—'),
        el('span', { class: 'r num' }, el('span', { class: 'corr-bar', style: `--w:${Math.abs(c ?? 0) * 100}%;--c:${col}` }), c === null ? (r.n ? '—' : 'dati…') : fmtNum(c, 2))));
    }
    body.replaceChildren(head, ...list,
      el('div', { class: 'form muted', style: 'font-size:10.5px' }, err ? 'Errore: ' + err : 'Correlazione dei rendimenti con XAUUSD sulle ultime barre (−1 opposti, +1 insieme). DXY ricostruito dai 6 cambi; S&P 500 solo con OANDA collegato; rendimenti USA giornalieri da FRED. Clic per aprire il grafico.'));
  };
  return {
    id: 'corr', title: 'Correlazioni', icon: 'corr',
    mount(b) { body = b; draw(); load(); timer = setInterval(load, 15_000); },
    unmount() { clearInterval(timer); },
    refresh: draw,
  };
}

// ------------------------------------------------------------------ statistiche di sessione
export async function statsModal(sym: SymbolInfo | null) {
  if (!sym) return;
  const box = el('div', { class: 'form' }, el('div', { class: 'muted' }, 'Calcolo le statistiche…'));
  modal(detachHead(`Statistiche · ${sym.name}`, `panel=stats&sym=${encodeURIComponent(sym.key)}`, 960, 820), box, undefined, 900).querySelector('.modal')!.classList.add('xl');
  let bars: Bar[] = [];
  try { bars = await api.bars(sym.key, 3600, 8000); } catch (e: any) { box.replaceChildren(el('div', { class: 'muted' }, 'Dati non disponibili: ' + (e.message || e))); return; }
  if (bars.length < 48) { box.replaceChildren(el('div', { class: 'muted' }, 'Servono almeno 2 giorni di storico orario. Collega OANDA o scarica più giorni da Dukascopy nel pannello Feed e dati.')); return; }
  const dig = sym.digits;
  // sessioni UTC: Asia 0-7, Londra 7-13, New York 13-21
  const sess = [['Asia', 0, 7], ['Londra', 7, 13], ['New York', 13, 21]] as const;
  const days = new Map<number, Bar[]>();
  for (const b of bars) { const d = Math.floor(b.t / 86400_000); (days.get(d) || days.set(d, []).get(d)!).push(b); }
  const sessStats = sess.map(([name, a, z]) => {
    const ranges: number[] = [], moves: number[] = [];
    for (const list of days.values()) {
      const xs = list.filter(b => { const h = new Date(b.t).getUTCHours(); return h >= a && h < z; });
      if (xs.length < (z - a) * 0.6) continue;
      ranges.push(Math.max(...xs.map(b => b.h)) - Math.min(...xs.map(b => b.l)));
      moves.push(xs[xs.length - 1].c - xs[0].o);
    }
    const avg = (v: number[]) => v.reduce((s, x) => s + x, 0) / Math.max(1, v.length);
    const sorted = [...ranges].sort((x, y) => x - y);
    return { name, n: ranges.length, avg: avg(ranges), med: sorted[Math.floor(sorted.length / 2)] || 0, up: moves.filter(m => m > 0).length / Math.max(1, moves.length), absMove: avg(moves.map(Math.abs)) };
  });
  const byHour = Array.from({ length: 24 }, (_, h) => { const xs = bars.filter(b => new Date(b.t).getUTCHours() === h); return { h, n: xs.length, range: xs.reduce((s, b) => s + (b.h - b.l), 0) / Math.max(1, xs.length), up: xs.filter(b => b.c > b.o).length / Math.max(1, xs.length) }; });
  const wd = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
  const byDay = [1, 2, 3, 4, 5].map(k => {
    const ds = [...days.values()].filter(l => new Date(l[0].t).getUTCDay() === k && l.length >= 16);
    const r = ds.map(l => Math.max(...l.map(b => b.h)) - Math.min(...l.map(b => b.l)));
    const mv = ds.map(l => l[l.length - 1].c - l[0].o);
    return { d: wd[k], n: ds.length, range: r.reduce((s, x) => s + x, 0) / Math.max(1, r.length), up: mv.filter(x => x > 0).length / Math.max(1, mv.length) };
  });
  const maxR = Math.max(...byHour.map(x => x.range)), from = new Date(bars[0].t).toLocaleDateString(LOCALE), to = new Date(bars[bars.length - 1].t).toLocaleDateString(LOCALE);
  const pct = (v: number) => `${fmtNum(v * 100, 0)}%`;
  box.replaceChildren(
    el('div', { class: 'muted' }, `Campione: ${days.size} giorni, dal ${from} al ${to} (barre orarie, orari UTC). Più storico = statistiche più affidabili.`),
    el('div', { class: 'stat-cards' }, ...sessStats.map(s => el('div', { class: 'stat-card' },
      el('div', { class: 'k' }, s.name), el('div', { class: 'v num' }, fmtNum(s.avg, dig)), el('div', { class: 'meta' }, `range medio · mediana ${fmtNum(s.med, dig)}`),
      el('div', { class: 'meta' }, `chiude sopra l'apertura ${pct(s.up)} · movimento medio ${fmtNum(s.absMove, dig)}`), el('div', { class: 'meta' }, `${s.n} sessioni`)))),
    el('div', { class: 'list-cat' }, 'Range medio per ora (UTC) e % di candele rialziste'),
    el('div', { class: 'hour-bars' }, ...byHour.map(x => el('div', { class: 'hb', title: `${x.h}:00 UTC · range ${fmtNum(x.range, dig)} · rialziste ${pct(x.up)} · ${x.n} barre` },
      el('div', { class: 'bar', style: `height:${(x.range / maxR) * 100}%;background:${x.up >= 0.5 ? 'var(--up)' : 'var(--down)'};opacity:${0.35 + Math.abs(x.up - 0.5) * 1.3}` }), el('span', {}, String(x.h))))),
    el('div', { class: 'list-cat' }, 'Per giorno della settimana'),
    el('div', { class: 'stat-cards' }, ...byDay.map(d => el('div', { class: 'stat-card' }, el('div', { class: 'k' }, d.d), el('div', { class: 'v num' }, fmtNum(d.range, dig)), el('div', { class: 'meta' }, `range medio · rialzista ${pct(d.up)} · ${d.n} giorni`)))),
  );
}
