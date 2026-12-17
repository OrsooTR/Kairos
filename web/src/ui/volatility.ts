/* Finestra "Volatilità e opzioni": superficie IV 3D, GEX 3D, profilo volumi 3D, smile, term structure e livelli. */
import { getJSON } from '../api';
import { big, bigS, countdown, num, pct as pctS } from '../chart/hud';
import * as data from '../data';
import type { Bar } from '../types';
import { el, fmtNum, fmtVol } from '../util';
import { bigWindow, box, C, card, dataTable, gauge, grid, Plot, tabBar } from './panelkit';
import { Surface3D } from './view3d';
import { alpacaBox } from './alpaca';
import { LOCALE } from '../i18n';

export interface OptData {
  ok: boolean; error?: string; t: number; spot: number; ratio: number | null; xau: number | null; sym: string;
  surface: { m: number[]; dte: number[]; iv: (number | null)[][] };
  expiries: { exp: string; dte: number; atm_iv: number; rr25: number | null; bf25: number | null; em: number; em_x: number | null; max_pain: number | null; max_pain_x: number | null; pc_oi: number | null; oi: number; vol: number;
    call_oi?: number; put_oi?: number; call_vol?: number; put_vol?: number; pc_vol?: number | null; iv_c25?: number | null; iv_p25?: number | null; iv_c10?: number | null; iv_p10?: number | null; rr10?: number | null }[];
  smiles: { exp: string; dte: number; pts: [number, number][] }[];
  gex: { strikes: number[]; strikes_x: (number | null)[]; call: number[]; put: number[]; net: number[]; total: number; flip: number | null; flip_x: number | null;
    call_wall: number | null; call_wall_x: number | null; put_wall: number | null; put_wall_x: number | null; top: { k: number; x: number | null; net: number }[];
    exps: string[]; dte: number[]; grid: number[][]; profile: [number, number][];
    dex?: number[]; vex?: number[]; cex?: number[]; dex_total?: number; vex_total?: number; cex_total?: number;
    oi_call?: number[]; oi_put?: number[]; vol_call?: number[]; vol_put?: number[]; hvl?: number | null; hvl_x?: number | null };
  chain?: { exp: string; dte: number; rows: [number, number | null, (number[] | null), (number[] | null)][] }[];
  unusual?: { exp: string; dte: number; type: string; k: number; x: number | null; vol: number; oi: number; ratio: number; iv: number; delta: number; mid: number; prem: number; chg: number }[];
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


/** Livelli chiave delle opzioni in prezzi XAU, con distanza dal prezzo (usati dal pannello e dalla tabella sul grafico). */
export function keyLevels(o: OptData) {
  const g = o.gex, m7 = nearest(o, 7), m30 = nearest(o, 30), x = o.xau ?? NaN, out: { name: string; p: number; color: string; desc: string }[] = [];
  if (g.flip_x) out.push({ name: 'Gamma zero (flip)', p: g.flip_x, color: C.b, desc: 'sopra: market maker frenano; sotto: amplificano' });
  if (g.call_wall_x) out.push({ name: 'Call wall', p: g.call_wall_x, color: C.d, desc: 'strike con più gamma di call: resistenza' });
  if (g.put_wall_x) out.push({ name: 'Put wall', p: g.put_wall_x, color: C.e, desc: 'strike con più gamma di put: supporto' });
  if (g.hvl_x) out.push({ name: 'Open interest massimo', p: g.hvl_x, color: C.c, desc: 'strike con più contratti aperti: magnete' });
  if (m7?.max_pain_x) out.push({ name: `Max pain ${expLabel(m7.exp)}`, p: m7.max_pain_x, color: C.mute, desc: 'prezzo che fa pagare meno ai venditori' });
  if (m30?.max_pain_x && m30 !== m7) out.push({ name: `Max pain ${expLabel(m30.exp)}`, p: m30.max_pain_x, color: C.mute, desc: 'scadenza mensile' });
  if (isFinite(x) && m30) {
    const d1 = x * m30.atm_iv * Math.sqrt(1 / 252), w1 = x * m30.atm_iv * Math.sqrt(5 / 252);
    out.push({ name: 'Movimento atteso oggi +1σ', p: x + d1, color: C.a, desc: 'dall\'IV ATM a 30 giorni' }, { name: 'Movimento atteso oggi −1σ', p: x - d1, color: C.a, desc: '' });
    out.push({ name: 'Movimento atteso settimana +1σ', p: x + w1, color: C.a, desc: '' }, { name: 'Movimento atteso settimana −1σ', p: x - w1, color: C.a, desc: '' });
  }
  return out.sort((a, b) => b.p - a.p);
}

export function volatilityWindow(chart: () => { bars: Bar[]; sym: any } | null) {
  const w = bigWindow('options', 'Volatilità e opzioni sull\'oro', 'opzioni GLD convertite in XAUUSD');
  let o: OptData | null = null, tab = 'keys', s3d: Surface3D | null = null, xMode: 'pct' | 'xau' = 'xau', timer: any, plots: Plot[] = [];
  let chainExp = '', chainN = 20, flowType = 'Tutte';

  const drawCards = () => {
    const gvz = data.ctxBars('ctx:GVZ', 86400, 400) || [], rk = ivRank(gvz);
    if (!o?.ok) { w.cards.replaceChildren(card('GVZ', rk ? fmtNum(rk.last, 2) : '—', rk ? `IV rank ${fmtNum(rk.rank * 100, 0)} · percentile ${fmtNum(rk.pctile * 100, 0)}` : 'volatilità implicita 30g')); return; }
    const m30 = nearest(o, 30), wk = nearest(o, 7), g = o.gex, cpr = o.totals.call_oi ? o.totals.put_oi / o.totals.call_oi : null;
    const spotX = o.xau ?? 0;
    w.cards.replaceChildren(
      card('IV ATM 30g', pct(m30?.atm_iv), m30 ? `scadenza ${expLabel(m30.exp)} (${Math.round(m30.dte)}g)` : ''),
      card('GVZ', rk ? fmtNum(rk.last, 2) : '—', rk ? `IV rank ${fmtNum(rk.rank * 100, 0)} · percentile ${fmtNum(rk.pctile * 100, 0)}` : 'storico FRED', '', rk ? gauge(rk.rank * 100) : null),
      card('Skew 25Δ (RR)', m30?.rr25 != null ? `${m30.rr25 >= 0 ? '+' : ''}${fmtNum(m30.rr25 * 100, 2)}` : '—', m30?.rr25 != null ? (m30.rr25 > 0 ? 'call più care: si paga il rialzo' : 'put più care: si paga la protezione') : ''),
      card('Movimento atteso', wk?.em_x ? `±${fmtNum(wk.em_x, 1)}` : '—', wk ? `entro ${expLabel(wk.exp)} (1σ, in $ XAU)` : ''),
      card('Gamma zero (flip)', g.flip_x ? fmtNum(g.flip_x, 1) : '—', g.flip_x && spotX ? `${spotX > g.flip_x ? 'prezzo sopra: gamma positivo' : 'prezzo sotto: gamma negativo'} · ${bigS(spotX - g.flip_x)} $` : '', g.flip_x && spotX ? (spotX > g.flip_x ? C.up : C.down) : ''),
      card('Call wall / Put wall', `${g.call_wall_x ? fmtNum(g.call_wall_x, 0) : '—'} / ${g.put_wall_x ? fmtNum(g.put_wall_x, 0) : '—'}`, 'strike con più gamma di call / di put'),
      card('GEX · DEX', `${g.total >= 0 ? '+' : ''}${money(g.total)}`, `delta aperto ${g.dex_total !== undefined ? bigS(g.dex_total) : '—'} $ · vanna ${g.vex_total !== undefined ? bigS(g.vex_total) : '—'}`, g.total >= 0 ? C.up : C.down),
      card('Put/Call OI', cpr ? fmtNum(cpr, 2) : '—', `volume P/C ${o.totals.call_vol ? fmtNum(o.totals.put_vol / o.totals.call_vol, 2) : '—'} · max pain ${m30?.max_pain_x ? fmtNum(m30.max_pain_x, 0) : '—'}`),
    );
  };

  const P = (host: HTMLElement, cls: string) => { const p = new Plot(host, cls); plots.push(p); return p; };
  const ph = () => el('div', { class: 'pk-ph' });

  const drawView = () => {
    s3d?.destroy(); s3d = null; plots.forEach(p => p.destroy()); plots = []; w.view.replaceChildren();
    const view = w.view;
    if (tab === 'vp3d') {
      const c = chart(); const grd = c ? volumeGrid(c.bars, 15, 48) : null;
      view.append(el('div', { class: 'vol-opts' }, el('span', { class: 'muted' }, `Volumi per prezzo e per giorno del grafico attivo${c?.sym ? ' (' + c.sym.name + ')' : ''}: le creste sono i livelli accettati, le valli quelli rifiutati.`)));
      s3d = new Surface3D(view);
      if (grd) s3d.set({ x: grd.x, y: grd.y, z: grd.z, xLabel: 'Prezzo', yLabel: 'Giorno', zLabel: 'Volume', xFmt: v => fmtNum(v, 0), yFmt: v => new Date(v).toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit' }), zFmt: v => fmtVol(v) });
      return;
    }
    if (tab === 'hist') { drawHist(); return; }
    if (!o) { view.append(el('div', { class: 'form muted' }, 'Scarico la catena delle opzioni GLD da CBOE…')); return; }
    if (!o.ok) {
      view.append(el('div', { class: 'pk-nodata' },
        el('div', { class: 'h' }, 'Dati delle opzioni non disponibili'),
        el('div', { class: 'muted' }, 'Fonti provate: ' + (o.error || '—')),
        el('div', { class: 'muted' }, 'Con un conto paper Alpaca (gratuito) Kairos scarica la catena GLD completa con IV e greche. Senza, usa l\'open interest ufficiale della OCC.'),
        el('div', { class: 'feed-card' }, el('div', { class: 't' }, 'Collega Alpaca'), alpacaBox(() => { o = null; drawView(); load(); }))));
      return;
    }
    if ((o as any).source === 'occ' && (tab === 'chain' || tab === 'flow' || tab === 'smile' || tab === 'surface' || tab === 'term')) {
      view.append(el('div', { class: 'pk-nodata' },
        el('div', { class: 'h' }, 'Questa vista ha bisogno dei prezzi delle opzioni'),
        el('div', { class: 'muted' }, 'Ora i dati vengono dalla OCC: solo open interest ufficiale, con la volatilità del GVZ uguale per tutti gli strike. Livelli chiave, esposizioni e gamma 3D funzionano; catena, flussi, smile e superficie no.'),
        el('div', { class: 'feed-card' }, el('div', { class: 't' }, 'Collega Alpaca per averle'), alpacaBox(() => { o = null; drawView(); load(); }))));
      return;
    }
    const ratio = o.ratio || 1, sx = (m: number) => (xMode === 'xau' ? fmtNum(m * o!.spot * ratio, 0) : `${fmtNum((m - 1) * 100, 0)}%`);
    const g = o.gex, xs = g.strikes.map((k, i) => g.strikes_x[i] ?? k);
    const vlines = [o.xau ? { x: o.xau, label: 'prezzo', color: C.g } : null, g.flip_x ? { x: g.flip_x, label: 'flip', color: C.b } : null,
      g.call_wall_x ? { x: g.call_wall_x, label: 'call wall', color: C.d } : null, g.put_wall_x ? { x: g.put_wall_x, label: 'put wall', color: C.e } : null].filter(Boolean) as any[];
    const near = (i: number) => Math.abs(g.strikes[i] / o!.spot - 1) <= 0.1;

    if (tab === 'keys') {
      const x = o.xau ?? NaN, lv = keyLevels(o);
      const rows = lv.map(l => ({ cells: [{ t: l.name, c: l.color, b: true }, num(l.p, 1), { t: (l.p >= x ? '+' : '') + num(l.p - x, 1), c: l.p >= x ? C.up : C.down }, pctS((100 * (l.p - x)) / x, 2, true), { t: l.p >= x ? 'sopra' : 'sotto', dim: true }, { t: l.desc, dim: true, a: 'l' as const }],
        sort: [l.name, l.p, l.p - x, l.p - x, l.p >= x ? 1 : 0, l.desc] }));
      rows.splice(rows.findIndex(r => (r.sort[1] as number) < x) === -1 ? rows.length : rows.findIndex(r => (r.sort[1] as number) < x), 0, { cells: [{ t: '▶ Prezzo XAUUSD', b: true, c: C.g }, { t: num(x, 2), b: true }, '', '', '', ''], sort: ['', x, 0, 0, 0, ''], cls: 'hl' } as any);
      const regime = g.flip_x && isFinite(x) ? (x > g.flip_x
        ? 'Il prezzo è sopra il gamma zero: i market maker sono lunghi gamma e coprono comprando sui ribassi e vendendo sui rialzi. Ci si aspetta volatilità compressa e ritorno verso gli strike più pesanti.'
        : 'Il prezzo è sotto il gamma zero: i market maker sono corti gamma e coprono nella direzione del movimento. Ci si aspettano movimenti più ampi e accelerazioni.') : '';
      const a = ph();
      view.append(grid('minmax(520px,1.1fr) 1fr', box('Livelli chiave in prezzi XAUUSD', dataTable([{ k: 'n', label: 'Livello' }, { k: 'p', label: 'Prezzo', num: true }, { k: 'd', label: 'Distanza $', num: true }, { k: 'dp', label: 'Distanza %', num: true }, { k: 's', label: 'Lato' }, { k: 'x', label: '' }], rows, { sortable: false }),
        regime ? el('div', { class: 'pk-note' }, regime) : null), box('', a)));
      P(a, 'h420').set([{ label: 'GEX totale', color: C.a, kind: 'area', pts: g.profile.map(([s, v]) => [s * ratio, v] as [number, number]), fmt: v => '$' + money(v) }],
        { title: 'GEX totale se il prezzo fosse a… (gamma zero dove incrocia lo 0)', xFmt: v => fmtNum(v, 0), yFmt: v => money(v), vlines, zero: true });
    } else if (tab === 'chain') {
      const ch = o.chain || [];
      if (!chainExp || !ch.find(c => c.exp === chainExp)) chainExp = (ch.find(c => c.dte >= 5) || ch[0])?.exp || '';
      const cur = ch.find(c => c.exp === chainExp);
      const pick = el('div', { class: 'pk-opts' }, el('span', { class: 'muted' }, 'Scadenza'), el('div', { class: 'seg wrap' }, ...ch.slice(0, 14).map(c => el('button', { class: c.exp === chainExp ? 'on' : '', onclick: () => { chainExp = c.exp; drawView(); } }, `${expLabel(c.exp).slice(0, 5)} · ${Math.round(c.dte)}g`))),
        el('span', { class: 'flex1' }), el('span', { class: 'muted' }, 'Strike'), el('div', { class: 'seg' }, ...[10, 20, 40, 999].map(n => el('button', { class: n === chainN ? 'on' : '', onclick: () => { chainN = n; drawView(); } }, n > 100 ? 'Tutti' : `±${n}`))));
      view.append(pick);
      if (!cur) { view.append(el('div', { class: 'form muted' }, 'Catena non disponibile.')); return; }
      const atmI = cur.rows.reduce((b, r, i) => (Math.abs(r[0] - o!.spot) < Math.abs(cur.rows[b][0] - o!.spot) ? i : b), 0);
      const rs = cur.rows.slice(Math.max(0, atmI - chainN), atmI + chainN + 1);
      const maxOi = Math.max(1, ...rs.flatMap(r => [r[2]?.[7] || 0, r[3]?.[7] || 0]));
      const f = (v: number | undefined, d = 2) => (v === undefined || !isFinite(v) || v === 0 ? '—' : num(v, d));
      const rows = rs.map(([k, x, c, pu]) => {
        const itmC = k < o!.spot, itmP = k > o!.spot, atm = rs[atmI - Math.max(0, atmI - chainN)]?.[0] === k;
        const cb = itmC ? 'rgba(63,169,245,.06)' : '', pb = itmP ? 'rgba(63,169,245,.06)' : '';
        const isWall = (xx: number | null) => xx !== null && (xx === g.call_wall_x || xx === g.put_wall_x);
        return { cls: atm ? 'hl' : '', cells: [
          { t: f(c?.[7], 0), bg: cb, bar: (c?.[7] || 0) / maxOi, barColor: 'rgba(0,229,212,.22)' }, { t: f(c?.[8], 0), bg: cb }, { t: c ? pctS(c[3] * 100, 1) : '—', bg: cb }, { t: f(c?.[4], 2), bg: cb }, { t: f(c?.[5], 4), bg: cb }, { t: f(c?.[6], 3), bg: cb },
          { t: f(c?.[0]), bg: cb }, { t: f(c?.[1]), bg: cb },
          { t: num(k, 1), b: true, a: 'c' as const, c: isWall(x) ? C.b : undefined }, { t: x ? num(x, 0) : '—', a: 'c' as const, dim: !atm },
          { t: f(pu?.[0]), bg: pb }, { t: f(pu?.[1]), bg: pb }, { t: f(pu?.[6], 3), bg: pb }, { t: f(pu?.[5], 4), bg: pb }, { t: f(pu?.[4], 2), bg: pb }, { t: pu ? pctS(pu[3] * 100, 1) : '—', bg: pb }, { t: f(pu?.[8], 0), bg: pb },
          { t: f(pu?.[7], 0), bg: pb, bar: -((pu?.[7] || 0) / maxOi), barColor: 'rgba(255,111,181,.22)' }] };
      });
      const cols = ['OI', 'Vol', 'IV', 'Δ', 'Γ', 'Θ', 'Bid', 'Ask'].map(l => ({ k: 'c' + l, label: l, num: true }));
      view.append(el('div', { class: 'pk-chain-h' }, el('span', { style: `color:${C.d}` }, 'CALL'), el('span', {}, `${expLabel(cur.exp)} · ${Math.round(cur.dte)} giorni · prezzo GLD ${num(o.spot, 2)} = XAU ${num(o.xau ?? NaN, 1)}`), el('span', { style: `color:${C.e}` }, 'PUT')),
        dataTable([...cols, { k: 'k', label: 'Strike GLD', num: true }, { k: 'x', label: 'XAU', num: true }, ...['Bid', 'Ask', 'Θ', 'Γ', 'Δ', 'IV', 'Vol', 'OI'].map(l => ({ k: 'p' + l, label: l, num: true }))], rows, { sortable: false, maxH: 560, compact: true }));
    } else if (tab === 'expo') {
      const keep = g.strikes.map((_, i) => i).filter(near);
      const sel = (arr?: number[]) => keep.map(i => [xs[i], arr?.[i] ?? NaN] as [number, number]);
      const a = ph(), b = ph(), c2 = ph(), d = ph(), e = ph(), f2 = ph();
      view.append(grid('1fr 1fr', box('', a), box('', b)), grid('1fr 1fr', box('', c2), box('', d)), grid('1fr 1fr', box('', e), box('', f2)));
      P(a, 'h250').set([{ label: 'Call', color: C.d, kind: 'bars', pts: sel(g.call), fmt: v => '$' + money(v) }, { label: 'Put', color: C.e, kind: 'bars', pts: sel(g.put), fmt: v => '$' + money(v) }, { label: 'Netto', color: C.g, width: 1.4, pts: sel(g.net), fmt: v => '$' + money(v) }],
        { title: `Gamma exposure per strike · totale ${bigS(g.total)} $ per 1%`, xFmt: v => fmtNum(v, 0), yFmt: v => money(v), vlines, zero: true });
      P(b, 'h250').set([{ label: 'Delta aperto', color: C.a, neg: C.e, kind: 'bars', pts: sel(g.dex), fmt: v => '$' + money(v) }],
        { title: `Delta exposure (DEX) per strike · totale ${g.dex_total !== undefined ? bigS(g.dex_total) : '—'} $`, xFmt: v => fmtNum(v, 0), yFmt: v => money(v), vlines, zero: true });
      P(c2, 'h250').set([{ label: 'Vanna', color: C.c, neg: C.b, kind: 'bars', pts: sel(g.vex), fmt: v => '$' + money(v) }],
        { title: `Vanna exposure: delta da coprire se l'IV sale di 1 punto · totale ${g.vex_total !== undefined ? bigS(g.vex_total) : '—'} $`, xFmt: v => fmtNum(v, 0), yFmt: v => money(v), vlines, zero: true });
      P(d, 'h250').set([{ label: 'Charm', color: C.f, neg: C.b, kind: 'bars', pts: sel(g.cex), fmt: v => '$' + money(v) }],
        { title: `Charm exposure: delta che cambia ogni giorno col passare del tempo · totale ${g.cex_total !== undefined ? bigS(g.cex_total) : '—'} $`, xFmt: v => fmtNum(v, 0), yFmt: v => money(v), vlines, zero: true });
      P(e, 'h230').set([{ label: 'OI call', color: C.d, kind: 'bars', pts: sel(g.oi_call), fmt: v => num(v, 0) }, { label: 'OI put', color: C.e, kind: 'bars', pts: sel(g.oi_put).map(([q, v]) => [q, -v] as [number, number]), fmt: v => num(Math.abs(v), 0) }],
        { title: 'Open interest per strike (call sopra, put sotto), scadenze entro 90 giorni', xFmt: v => fmtNum(v, 0), yFmt: v => big(Math.abs(v), 0), vlines, stacked: true });
      P(f2, 'h230').set([{ label: 'Volume call', color: C.d, kind: 'bars', pts: sel(g.vol_call), fmt: v => num(v, 0) }, { label: 'Volume put', color: C.e, kind: 'bars', pts: sel(g.vol_put).map(([q, v]) => [q, -v] as [number, number]), fmt: v => num(Math.abs(v), 0) }],
        { title: 'Volume di oggi per strike', xFmt: v => fmtNum(v, 0), yFmt: v => big(Math.abs(v), 0), vlines, stacked: true });
    } else if (tab === 'flow') {
      const all = o.unusual || [];
      const list = all.filter(u => flowType === 'Tutte' || (flowType === 'Call' ? u.type === 'C' : u.type === 'P'));
      const cp = all.filter(u => u.type === 'C').reduce((a, u) => a + u.prem, 0), pp = all.filter(u => u.type === 'P').reduce((a, u) => a + u.prem, 0);
      const byExp = new Map<string, [number, number, number]>(); all.forEach(u => { const e = byExp.get(u.exp) || [0, 0, u.dte]; e[u.type === 'C' ? 0 : 1] += u.prem; byExp.set(u.exp, e); });
      const a = ph();
      view.append(el('div', { class: 'pk-opts' }, el('span', { class: 'muted' }, 'Mostra'), el('div', { class: 'seg' }, ...['Tutte', 'Call', 'Put'].map(k => el('button', { class: k === flowType ? 'on' : '', onclick: () => { flowType = k; drawView(); } }, k))),
        el('span', { class: 'flex1' }), el('span', {}, `Premio su contratti insoliti: call $${big(cp)} · put $${big(pp)} · `), el('b', { style: `color:${cp >= pp ? C.up : C.down}` }, cp + pp ? `${num((100 * cp) / (cp + pp), 0)}% call` : '—')),
        grid('1.7fr 1fr', box('Contratti con volume alto rispetto all\'open interest (≥ 0,5×), ordinati per premio scambiato', dataTable([{ k: 'e', label: 'Scadenza' }, { k: 't', label: 'Tipo' }, { k: 'k', label: 'Strike', num: true }, { k: 'x', label: 'XAU', num: true },
          { k: 'v', label: 'Volume', num: true }, { k: 'oi', label: 'OI', num: true }, { k: 'r', label: 'Vol/OI', num: true }, { k: 'iv', label: 'IV', num: true }, { k: 'd', label: 'Δ', num: true }, { k: 'm', label: 'Prezzo', num: true }, { k: 'p', label: 'Premio $', num: true }],
          list.map(u => ({ cells: [`${expLabel(u.exp)} (${Math.round(u.dte)}g)`, { t: u.type === 'C' ? 'Call' : 'Put', c: u.type === 'C' ? C.d : C.e, b: true }, num(u.k, 1), u.x ? num(u.x, 0) : '—', num(u.vol, 0), num(u.oi, 0),
            u.oi <= 0 ? { t: 'nuovo', c: C.b, b: true } : { t: num(u.ratio, 1) + '×', c: u.ratio >= 2 ? C.b : undefined }, pctS(u.iv * 100, 1), num(u.delta, 2), num(u.mid, 2), { t: big(u.prem), b: true }], sort: [u.dte, u.type, u.k, u.x || 0, u.vol, u.oi, u.ratio, u.iv, u.delta, u.mid, u.prem] })), { maxH: 560 })),
        box('', a)));
      const ks = [...byExp.entries()].sort((p, q) => p[1][2] - q[1][2]);
      P(a, 'h420').set([{ label: 'Premio call', color: C.d, kind: 'bars', pts: ks.map(([, e]) => [e[2], e[0]] as [number, number]), fmt: v => '$' + big(v) }, { label: 'Premio put', color: C.e, kind: 'bars', pts: ks.map(([, e]) => [e[2], -e[1]] as [number, number]), fmt: v => '$' + big(Math.abs(v)) }],
        { title: 'Premio insolito per scadenza (giorni)', xFmt: v => `${Math.max(0, Math.round(v))}g`, yFmt: v => big(Math.abs(v), 0), stacked: true });
    } else if (tab === 'term') {
      const a = ph(), b = ph();
      view.append(box('Metriche per scadenza', dataTable([{ k: 'e', label: 'Scadenza' }, { k: 'g', label: 'Giorni', num: true }, { k: 'iv', label: 'IV ATM', num: true }, { k: 'rr', label: 'RR 25Δ', num: true }, { k: 'bf', label: 'BF 25Δ', num: true }, { k: 'rr10', label: 'RR 10Δ', num: true },
        { k: 'em', label: 'Mov. atteso XAU', num: true }, { k: 'mp', label: 'Max pain XAU', num: true }, { k: 'coi', label: 'OI call', num: true }, { k: 'poi', label: 'OI put', num: true }, { k: 'pc', label: 'P/C OI', num: true }, { k: 'pcv', label: 'P/C vol', num: true }, { k: 'v', label: 'Volume', num: true }],
        o.expiries.map(e => ({ cells: [expLabel(e.exp), String(Math.round(e.dte)), pct(e.atm_iv), { t: e.rr25 !== null ? fmtNum(e.rr25 * 100, 2) : '—', c: (e.rr25 ?? 0) >= 0 ? C.up : C.down }, e.bf25 !== null ? fmtNum(e.bf25 * 100, 2) : '—', e.rr10 != null ? fmtNum(e.rr10 * 100, 2) : '—',
          e.em_x ? `±${fmtNum(e.em_x, 1)}` : '—', e.max_pain_x ? fmtNum(e.max_pain_x, 0) : '—', big(e.call_oi), big(e.put_oi), e.pc_oi ? fmtNum(e.pc_oi, 2) : '—', e.pc_vol ? fmtNum(e.pc_vol, 2) : '—', big(e.vol)],
          sort: [e.dte, e.dte, e.atm_iv, e.rr25 ?? 0, e.bf25 ?? 0, e.rr10 ?? 0, e.em_x ?? 0, e.max_pain_x ?? 0, e.call_oi ?? 0, e.put_oi ?? 0, e.pc_oi ?? 0, e.pc_vol ?? 0, e.vol] })), { maxH: 340 })),
        grid('1fr 1fr', box('', a), box('', b)));
      P(a, 'h260').set([{ label: 'IV ATM', color: C.a, width: 2, pts: o.expiries.map(e => [e.dte, e.atm_iv * 100]), fmt: v => pctS(v, 2) }, { label: 'IV call 25Δ', color: C.d, width: 1.2, pts: o.expiries.filter(e => e.iv_c25).map(e => [e.dte, e.iv_c25! * 100]), fmt: v => pctS(v, 2) },
        { label: 'IV put 25Δ', color: C.e, width: 1.2, pts: o.expiries.filter(e => e.iv_p25).map(e => [e.dte, e.iv_p25! * 100]), fmt: v => pctS(v, 2) }], { title: 'Term structure della volatilità implicita', xFmt: v => `${Math.round(v)}g`, yFmt: v => fmtNum(v, 1) + '%' });
      P(b, 'h260').set([{ label: 'Risk reversal 25Δ', color: C.b, pts: o.expiries.filter(e => e.rr25 !== null).map(e => [e.dte, e.rr25! * 100]), fmt: v => num(v, 2) },
        { label: 'Risk reversal 10Δ', color: C.f, pts: o.expiries.filter(e => e.rr10 != null).map(e => [e.dte, e.rr10! * 100]), fmt: v => num(v, 2) },
        { label: 'Butterfly 25Δ', color: C.c, pts: o.expiries.filter(e => e.bf25 !== null).map(e => [e.dte, e.bf25! * 100]), fmt: v => num(v, 2) }], { title: 'Skew per scadenza (punti di volatilità): sopra zero le call costano più delle put', xFmt: v => `${Math.round(v)}g`, yFmt: v => fmtNum(v, 2), zero: true });
    } else if (tab === 'surface') {
      view.append(el('div', { class: 'vol-opts' },
        el('span', { class: 'muted' }, 'Volatilità implicita per prezzo d\'esercizio e scadenza. Ali alte = mercato che paga le code; pendenza verso destra = rialzi più cari.'),
        el('span', { class: 'flex1' }),
        el('button', { class: 'btn sm' + (xMode === 'xau' ? ' on' : ''), onclick: () => { xMode = 'xau'; drawView(); } }, 'Asse in $ XAU'),
        el('button', { class: 'btn sm' + (xMode === 'pct' ? ' on' : ''), onclick: () => { xMode = 'pct'; drawView(); } }, 'Asse in % dal prezzo')));
      s3d = new Surface3D(view);
      s3d.set({ x: o.surface.m, y: o.surface.dte, z: o.surface.iv.map(r => r.map(v => (v === null ? null : v * 100))), xLabel: xMode === 'xau' ? 'Strike (XAU)' : 'Distanza dal prezzo', yLabel: 'Giorni alla scadenza', zLabel: 'IV %',
        xFmt: sx, yFmt: v => `${Math.round(v)}g`, zFmt: v => `${fmtNum(v, 1)}%`, marker: { x: 1, label: 'prezzo' } });
    } else if (tab === 'gex3d') {
      const keep = g.strikes.map((_, i) => i).filter(i => Math.abs(g.strikes[i] / o!.spot - 1) <= 0.12);
      view.append(el('div', { class: 'vol-opts' }, el('span', { class: 'muted' }, 'Gamma dei market maker per strike e scadenza (in $ per 1% di movimento). Colonne ciano = gamma positivo (frenano il prezzo), magenta = negativo (lo spingono). Prime 12 scadenze entro 90 giorni.')));
      s3d = new Surface3D(view);
      s3d.set({ x: keep.map(i => g.strikes_x[i] ?? g.strikes[i]), y: g.dte, z: g.grid.map(row => keep.map(i => row[i])), xLabel: 'Strike (XAU)', yLabel: 'Scadenza', zLabel: 'GEX',
        xFmt: v => fmtNum(v, 0), yFmt: v => `${Math.round(v)}g`, zFmt: v => money(v), diverging: true, bars: true, marker: o.xau ? { x: o.xau, label: 'prezzo' } : undefined });
    } else if (tab === 'smile') {
      const a = ph();
      view.append(box('', a));
      const sm = o.smiles.filter((sx2, i) => i === 0 || sx2.dte >= 5).filter((_, i, arr) => i < 6 || i === arr.length - 1).slice(0, 7);
      P(a, 'h520').set(sm.map((sx2, i) => ({ label: `${Math.round(sx2.dte)}g`, color: COLORS[i % COLORS.length], pts: sx2.pts.filter(q => q[0] > 0.78 && q[0] < 1.22).map(([m, v]) => [m * o!.spot * ratio, v * 100] as [number, number]), fmt: (v: number) => pctS(v, 2) })),
        { title: 'Smile di volatilità: IV % per strike in $ XAU, una curva per scadenza', xFmt: v => fmtNum(v, 0), yFmt: v => fmtNum(v, 1) + '%', vlines: o.xau ? [{ x: o.xau, label: 'prezzo', color: C.g }] : [] });
    }
  };

  const drawHist = () => {
    const rows = data.optHistory(60) || [];
    if (rows.length < 2) { w.view.append(el('div', { class: 'form muted' }, `Lo storico dei livelli si costruisce mentre Kairos è acceso: un punto ogni 10 minuti circa quando si guardano le opzioni. Punti salvati finora: ${rows.length}.`)); return; }
    const a = ph(), b = ph(), c2 = ph();
    w.view.append(box('', a), grid('1fr 1fr', box('', b), box('', c2)));
    P(a, 'h300').set([{ label: 'Oro', color: C.g, width: 1.8, pts: rows.map(r => [r.t, r.xau]) }, { label: 'Gamma zero', color: C.b, kind: 'step', pts: rows.map(r => [r.t, r.flip_x ?? NaN]) },
      { label: 'Call wall', color: C.d, kind: 'step', pts: rows.map(r => [r.t, r.call_wall_x ?? NaN]) }, { label: 'Put wall', color: C.e, kind: 'step', pts: rows.map(r => [r.t, r.put_wall_x ?? NaN]) },
      { label: 'Max pain 30g', color: C.mute, kind: 'step', dash: [3, 3], pts: rows.map(r => [r.t, r.max_pain_x ?? NaN]) }], { title: 'Prezzo e livelli delle opzioni nel tempo', time: true, yFmt: v => num(v, 0) });
    P(b, 'h240').set([{ label: 'IV ATM 30g', color: C.a, pts: rows.map(r => [r.t, (r.atm30 ?? NaN) * 100]), fmt: v => pctS(v, 2) }, { label: 'RR 25Δ', color: C.b, right: true, pts: rows.map(r => [r.t, (r.rr25 ?? NaN) * 100]), fmt: v => num(v, 2) }],
      { title: 'Volatilità implicita e skew nel tempo', time: true, yFmt: v => fmtNum(v, 1) + '%', yFmtR: v => num(v, 2) });
    P(c2, 'h240').set([{ label: 'GEX totale', color: C.d, neg: C.e, kind: 'bars', pts: rows.map(r => [r.t, r.gex]), fmt: v => '$' + money(v) }, { label: 'Put/Call OI', color: C.c, right: true, pts: rows.map(r => [r.t, r.pc_oi]), fmt: v => num(v, 2) }],
      { title: 'Gamma exposure totale e rapporto put/call', time: true, yFmt: v => money(v), yFmtR: v => num(v, 2), zero: true });
  };

  const load = async () => {
    try { o = await getJSON<OptData>('/api/options'); } catch (e: any) { o = { ok: false, error: String(e.message || e) } as any; }
    drawCards(); if (!s3d) drawView();
    const SRC: Record<string, string> = { alpaca: 'Alpaca (quotazioni indicative, IV e greche)', cboe: 'CBOE (ritardo ~15 min)', occ: 'OCC (solo open interest, IV dal GVZ)' };
    const src = (o as any)?.source as string | undefined;
    w.stamp.textContent = o?.ok ? `fonte ${src ? src.toUpperCase() : '—'} · ${new Date(o.t).toLocaleTimeString(LOCALE)}` : '';
    w.foot.textContent = o?.ok ? `Opzioni sull'ETF GLD · fonte: ${src ? SRC[src] || src : '—'}, ${o.totals.n} contratti. Prezzi convertiti in XAUUSD con il rapporto oro/GLD dello stesso istante (${o.ratio ? fmtNum(o.ratio, 3) : '—'}). Esposizioni con la convenzione call + / put −. GVZ: indice CBOE da FRED.` : '';
  };
  tabBar(w.tabs, [['keys', 'Livelli chiave'], ['chain', 'Catena'], ['expo', 'Esposizioni greche'], ['flow', 'Flussi insoliti'], ['term', 'Scadenze e skew'], ['smile', 'Smile'], ['surface', 'Superficie IV 3D'], ['gex3d', 'Gamma 3D'], ['vp3d', 'Profilo volumi 3D'], ['hist', 'Storico']],
    () => tab, k => { tab = k; drawView(); });
  drawView(); load();
  timer = setInterval(load, 120_000);
  const off = data.onData(drawCards);
  w.onClose(() => { clearInterval(timer); s3d?.destroy(); plots.forEach(p => p.destroy()); off(); });
}
