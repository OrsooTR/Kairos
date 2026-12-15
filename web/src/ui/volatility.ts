/* Finestra "Volatilità e opzioni": superficie IV 3D, GEX 3D, profilo volumi 3D, smile, term structure e livelli. */
import { getJSON } from '../api';
import * as data from '../data';
import type { Bar } from '../types';
import { el, fmtNum, fmtVol } from '../util';
import { modal } from './overlays';
import { plot2d, Surface3D } from './view3d';

export interface OptData {
  ok: boolean; error?: string; t: number; spot: number; ratio: number | null; xau: number | null; sym: string;
  surface: { m: number[]; dte: number[]; iv: (number | null)[][] };
  expiries: { exp: string; dte: number; atm_iv: number; rr25: number | null; bf25: number | null; em: number; em_x: number | null; max_pain: number | null; max_pain_x: number | null; pc_oi: number | null; oi: number; vol: number }[];
  smiles: { exp: string; dte: number; pts: [number, number][] }[];
  gex: { strikes: number[]; strikes_x: (number | null)[]; call: number[]; put: number[]; net: number[]; total: number; flip: number | null; flip_x: number | null;
    call_wall: number | null; call_wall_x: number | null; put_wall: number | null; put_wall_x: number | null; top: { k: number; x: number | null; net: number }[];
    exps: string[]; dte: number[]; grid: number[][]; profile: [number, number][] };
  totals: { call_oi: number; put_oi: number; call_vol: number; put_vol: number; n: number };
}

const COLORS = ['#3FA9F5', '#FF9F1C', '#B388FF', '#00E5D4', '#FF6FB5', '#C6F432'];
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !isFinite(v) ? '—' : `${fmtNum(v * 100, d)}%`);
const money = (v: number) => (Math.abs(v) >= 1e9 ? `${fmtNum(v / 1e9, 2)}B` : Math.abs(v) >= 1e6 ? `${fmtNum(v / 1e6, 1)}M` : fmtVol(v));
const expLabel = (e: string) => `${e.slice(4, 6)}/${e.slice(2, 4)}/${e.slice(0, 2)}`;

/** Expiry piu' vicina a N giorni (per l'IV "a 30 giorni" e simili). */
export function nearest(o: OptData, dte: number) {
  return o.expiries.length ? o.expiries.reduce((a, b) => (Math.abs(b.dte - dte) < Math.abs(a.dte - dte) ? b : a)) : null;
}

/** IV rank e percentile del GVZ sull'ultimo anno. */
export function ivRank(gvz: Bar[]) {
  const xs = gvz.slice(-252).map(b => b.c); if (xs.length < 20) return null;
  const last = xs[xs.length - 1], lo = Math.min(...xs), hi = Math.max(...xs);
  return { last, rank: hi > lo ? (last - lo) / (hi - lo) : 0, pctile: xs.filter(v => v < last).length / xs.length, lo, hi };
}

/** Profilo dei volumi per giorno: righe di prezzo x giorni, per la vista 3D. */
function volumeGrid(bars: Bar[], days: number, rows: number) {
  if (!bars.length) return null;
  const dayOf = (t: number) => Math.floor((t + 2 * 3600_000) / 86400_000);
  const lastDay = dayOf(bars[bars.length - 1].t), sel = bars.filter(b => dayOf(b.t) > lastDay - days);
  if (!sel.length) return null;
  const lo = Math.min(...sel.map(b => b.l)), hi = Math.max(...sel.map(b => b.h)), step = (hi - lo) / rows || 1;
  const dayKeys = [...new Set(sel.map(b => dayOf(b.t)))].sort((a, b) => a - b);
  const z = dayKeys.map(() => new Array(rows).fill(0));
  for (const b of sel) {
    const di = dayKeys.indexOf(dayOf(b.t)), v = (b.fv ?? b.v) || 0, r0 = Math.max(0, Math.floor((b.l - lo) / step)), r1 = Math.min(rows - 1, Math.floor((b.h - lo) / step));
    for (let r = r0; r <= r1; r++) z[di][r] += v / (r1 - r0 + 1);
  }
  return { x: Array.from({ length: rows }, (_, i) => lo + (i + 0.5) * step), y: dayKeys.map(k => k * 86400_000 - 2 * 3600_000), z };
}

export async function volatilityWindow(chart: () => { bars: Bar[]; sym: any } | null) {
  const head = el('div', { class: 'vol-cards' });
  const tabs = el('div', { class: 'vol-tabs' });
  const view = el('div', { class: 'vol-view' });
  const foot = el('div', { class: 'muted vol-foot' });
  const box = el('div', { class: 'vol' }, head, tabs, view, foot);
  const bg = modal('Volatilità e opzioni sull\'oro', box, undefined, 1300);
  bg.querySelector('.modal')!.classList.add('xl');
  let o: OptData | null = null, tab = 'surface', s3d: Surface3D | null = null, xMode: 'pct' | 'xau' = 'xau', timer: any;

  const TABS: [string, string][] = [['surface', 'Superficie IV 3D'], ['gex3d', 'Gamma exposure 3D'], ['vp3d', 'Profilo volumi 3D'], ['smile', 'Smile e struttura'], ['levels', 'GEX e livelli']];
  const drawTabs = () => tabs.replaceChildren(...TABS.map(([id, label]) => el('button', { class: 'vt' + (id === tab ? ' on' : ''), onclick: () => { tab = id; drawTabs(); drawView(); } }, label)));

  const drawCards = () => {
    const gvz = data.ctxBars('ctx:GVZ', 86400, 400) || [], rk = ivRank(gvz);
    const card = (k: string, v: string, sub = '', cls = '') => el('div', { class: 'stat-card' }, el('div', { class: 'k' }, k), el('div', { class: 'v num ' + cls }, v), sub ? el('div', { class: 'meta' }, sub) : null);
    if (!o?.ok) { head.replaceChildren(card('GVZ', rk ? fmtNum(rk.last, 2) : '—', rk ? `IV rank ${fmtNum(rk.rank * 100, 0)} · percentile ${fmtNum(rk.pctile * 100, 0)}` : 'volatilità implicita 30g')); return; }
    const m30 = nearest(o, 30), w = nearest(o, 7), g = o.gex, cpr = o.totals.call_oi ? o.totals.put_oi / o.totals.call_oi : null;
    const spotX = o.xau ?? 0;
    head.replaceChildren(
      card('IV ATM 30g', pct(m30?.atm_iv), m30 ? `scadenza ${expLabel(m30.exp)} (${Math.round(m30.dte)}g)` : ''),
      card('GVZ', rk ? fmtNum(rk.last, 2) : '—', rk ? `IV rank ${fmtNum(rk.rank * 100, 0)} · percentile ${fmtNum(rk.pctile * 100, 0)}` : 'storico FRED'),
      card('Skew 25Δ (RR)', m30?.rr25 != null ? `${m30.rr25 >= 0 ? '+' : ''}${fmtNum(m30.rr25 * 100, 2)}` : '—', m30?.rr25 != null ? (m30.rr25 > 0 ? 'call più care: si paga il rialzo' : 'put più care: si paga la protezione') : ''),
      card('Movimento atteso', w?.em_x ? `±${fmtNum(w.em_x, 1)}` : '—', w ? `entro ${expLabel(w.exp)} (1σ, in $ XAU)` : ''),
      card('Gamma zero (flip)', g.flip_x ? fmtNum(g.flip_x, 1) : '—', g.flip_x && spotX ? (spotX > g.flip_x ? 'prezzo sopra: gamma positivo, mercato frenato' : 'prezzo sotto: gamma negativo, movimenti amplificati') : ''),
      card('Call wall / Put wall', `${g.call_wall_x ? fmtNum(g.call_wall_x, 0) : '—'} / ${g.put_wall_x ? fmtNum(g.put_wall_x, 0) : '—'}`, 'strike con più gamma di call / di put'),
      card('GEX totale', `${g.total >= 0 ? '+' : ''}${money(g.total)}`, '$ di copertura per 1% di movimento', g.total >= 0 ? 'up' : 'down'),
      card('Put/Call OI', cpr ? fmtNum(cpr, 2) : '—', `max pain ${m30?.max_pain_x ? fmtNum(m30.max_pain_x, 0) : '—'}`),
    );
  };

  const drawView = () => {
    s3d?.destroy(); s3d = null; view.replaceChildren();
    if (tab === 'vp3d') {
      const c = chart(); const grid = c ? volumeGrid(c.bars, 15, 48) : null;
      const opts = el('div', { class: 'vol-opts' }, el('span', { class: 'muted' }, `Volumi per prezzo e per giorno del grafico attivo${c?.sym ? ' (' + c.sym.name + ')' : ''}: le creste sono i livelli accettati, le valli quelli rifiutati.`));
      view.append(opts); s3d = new Surface3D(view);
      if (grid) s3d.set({ x: grid.x, y: grid.y, z: grid.z, xLabel: 'Prezzo', yLabel: 'Giorno', zLabel: 'Volume', xFmt: v => fmtNum(v, 0), yFmt: v => new Date(v).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' }), zFmt: v => fmtVol(v) });
      return;
    }
    if (!o) { view.append(el('div', { class: 'form muted' }, 'Scarico la catena delle opzioni GLD da CBOE…')); return; }
    if (!o.ok) { view.append(el('div', { class: 'form muted' }, 'Dati opzioni non disponibili: ' + (o.error || ''))); return; }
    const ratio = o.ratio || 1, sx = (m: number) => (xMode === 'xau' ? fmtNum(m * o!.spot * ratio, 0) : `${fmtNum((m - 1) * 100, 0)}%`);
    if (tab === 'surface') {
      view.append(el('div', { class: 'vol-opts' },
        el('span', { class: 'muted' }, 'Volatilità implicita per prezzo d\'esercizio e scadenza. Ali alte = mercato che paga le code; pendenza verso destra = rialzi più cari.'),
        el('span', { class: 'flex1' }),
        el('button', { class: 'btn sm' + (xMode === 'xau' ? ' on' : ''), onclick: () => { xMode = 'xau'; drawView(); } }, 'Asse in $ XAU'),
        el('button', { class: 'btn sm' + (xMode === 'pct' ? ' on' : ''), onclick: () => { xMode = 'pct'; drawView(); } }, 'Asse in % dal prezzo')));
      s3d = new Surface3D(view);
      s3d.set({ x: o.surface.m, y: o.surface.dte, z: o.surface.iv.map(r => r.map(v => (v === null ? null : v * 100))), xLabel: xMode === 'xau' ? 'Strike (XAU)' : 'Distanza dal prezzo', yLabel: 'Giorni alla scadenza', zLabel: 'IV %',
        xFmt: sx, yFmt: v => `${Math.round(v)}g`, zFmt: v => `${fmtNum(v, 1)}%`, marker: { x: 1, label: 'prezzo' } });
    } else if (tab === 'gex3d') {
      const g = o.gex, keep = g.strikes.map((k, i) => i).filter(i => Math.abs(g.strikes[i] / o!.spot - 1) <= 0.12);
      view.append(el('div', { class: 'vol-opts' }, el('span', { class: 'muted' }, 'Gamma dei market maker per strike e scadenza (in $ per 1% di movimento). Colonne ciano = gamma positivo (frenano il prezzo), magenta = negativo (lo spingono). Prime 12 scadenze entro 90 giorni.')));
      s3d = new Surface3D(view);
      s3d.set({ x: keep.map(i => g.strikes_x[i] ?? g.strikes[i]), y: g.dte, z: g.grid.map(row => keep.map(i => row[i])), xLabel: 'Strike (XAU)', yLabel: 'Scadenza', zLabel: 'GEX',
        xFmt: v => fmtNum(v, 0), yFmt: v => `${Math.round(v)}g`, zFmt: v => money(v), diverging: true, bars: true, marker: o.xau ? { x: o.xau, label: 'prezzo' } : undefined });
    } else if (tab === 'smile') {
      const c1 = el('canvas', { class: 'p2d' }) as HTMLCanvasElement, c2 = el('canvas', { class: 'p2d' }) as HTMLCanvasElement, c3 = el('canvas', { class: 'p2d' }) as HTMLCanvasElement;
      view.append(el('div', { class: 'vol-grid' }, c1, el('div', { class: 'vol-col' }, c2, c3)));
      requestAnimationFrame(() => {
        const sm = o!.smiles.filter((s, i, a) => i === 0 || s.dte >= 5).filter((_, i, a) => i < 6 || i === a.length - 1).slice(0, 6);
        plot2d(c1, sm.map((s, i) => ({ pts: s.pts.filter(p => p[0] > 0.78 && p[0] < 1.22).map(([m, v]) => [m * o!.spot * ratio, v * 100] as [number, number]), color: COLORS[i % COLORS.length], label: `${Math.round(s.dte)}g` })),
          { title: 'Smile di volatilità (IV % per strike in $ XAU)', xFmt: v => fmtNum(v, 0), yFmt: v => fmtNum(v, 1), vline: o!.xau ? [{ x: o!.xau, label: 'prezzo' }] : [] });
        plot2d(c2, [{ pts: o!.expiries.map(e => [e.dte, e.atm_iv * 100] as [number, number]), color: '#3FA9F5', label: 'IV ATM' }],
          { title: 'Term structure: IV ATM per scadenza', xFmt: v => `${Math.round(v)}g`, yFmt: v => fmtNum(v, 1) });
        plot2d(c3, [{ pts: o!.expiries.filter(e => e.rr25 !== null).map(e => [e.dte, e.rr25! * 100] as [number, number]), color: '#FF9F1C', label: 'Risk reversal 25Δ' },
          { pts: o!.expiries.filter(e => e.bf25 !== null).map(e => [e.dte, e.bf25! * 100] as [number, number]), color: '#B388FF', label: 'Butterfly 25Δ' }],
          { title: 'Skew per scadenza (punti di volatilità)', xFmt: v => `${Math.round(v)}g`, yFmt: v => fmtNum(v, 2), zero: true });
      });
    } else if (tab === 'levels') {
      const g = o.gex, c1 = el('canvas', { class: 'p2d' }) as HTMLCanvasElement, c2 = el('canvas', { class: 'p2d' }) as HTMLCanvasElement;
      const table = el('table', { class: 'j-table small' }, el('tr', {}, ...['Scadenza', 'Giorni', 'IV ATM', 'RR 25Δ', 'BF 25Δ', 'Mov. atteso (XAU)', 'Max pain (XAU)', 'P/C OI', 'Open interest'].map(h => el('th', {}, h))),
        ...o.expiries.slice(0, 16).map(e => el('tr', {}, el('td', {}, expLabel(e.exp)), el('td', { class: 'num' }, String(Math.round(e.dte))), el('td', { class: 'num' }, pct(e.atm_iv)),
          el('td', { class: 'num' }, e.rr25 !== null ? fmtNum(e.rr25 * 100, 2) : '—'), el('td', { class: 'num' }, e.bf25 !== null ? fmtNum(e.bf25 * 100, 2) : '—'),
          el('td', { class: 'num' }, e.em_x ? `±${fmtNum(e.em_x, 1)}` : '—'), el('td', { class: 'num' }, e.max_pain_x ? fmtNum(e.max_pain_x, 0) : '—'),
          el('td', { class: 'num' }, e.pc_oi ? fmtNum(e.pc_oi, 2) : '—'), el('td', { class: 'num' }, fmtVol(e.oi)))));
      view.append(el('div', { class: 'vol-grid' }, c1, c2), table);
      requestAnimationFrame(() => {
        const xs = g.strikes.map((k, i) => g.strikes_x[i] ?? k);
        const lines = [o!.xau ? { x: o!.xau, label: 'prezzo', color: '#D9DEE5' } : null, g.flip_x ? { x: g.flip_x, label: 'flip', color: '#FF9F1C' } : null,
          g.call_wall_x ? { x: g.call_wall_x, label: 'call wall', color: '#00E5D4' } : null, g.put_wall_x ? { x: g.put_wall_x, label: 'put wall', color: '#FF6FB5' } : null].filter(Boolean) as any[];
        plot2d(c1, [{ pts: xs.map((x, i) => [x, g.call[i]] as [number, number]), color: '#00E5D4', bars: true, label: 'call' }, { pts: xs.map((x, i) => [x, g.put[i]] as [number, number]), color: '#FF6FB5', bars: true, label: 'put' }],
          { title: 'Gamma exposure per strike (scadenze entro 90 giorni)', xFmt: v => fmtNum(v, 0), yFmt: v => money(v), vline: lines, zero: true });
        plot2d(c2, [{ pts: g.profile.map(([s, v]) => [s * ratio, v] as [number, number]), color: '#3FA9F5', label: 'GEX totale' }],
          { title: 'GEX totale se il prezzo fosse a… (gamma zero dove incrocia lo 0)', xFmt: v => fmtNum(v, 0), yFmt: v => money(v), vline: lines, zero: true });
      });
    }
  };

  const load = async () => {
    try { o = await getJSON<OptData>('/api/options'); } catch (e: any) { o = { ok: false, error: String(e.message || e) } as any; }
    drawCards(); if (tab !== 'vp3d' || !s3d) drawView();
    foot.textContent = o?.ok ? `Opzioni sull'ETF GLD da CBOE (ritardo di circa 15 minuti), ${o.totals.n} contratti, aggiornate alle ${new Date(o.t).toLocaleTimeString('it-IT')}. Prezzi convertiti in XAUUSD con il rapporto oro/GLD dello stesso istante (${o.ratio ? fmtNum(o.ratio, 3) : '—'}). GVZ: indice CBOE da FRED.` : '';
  };
  drawTabs(); drawView(); load();
  timer = setInterval(load, 120_000);
  const offData = data.onData(drawCards);
  const obs = new MutationObserver(() => { if (!document.body.contains(bg)) { clearInterval(timer); s3d?.destroy(); offData(); obs.disconnect(); } });
  obs.observe(document.body, { childList: true });
}
