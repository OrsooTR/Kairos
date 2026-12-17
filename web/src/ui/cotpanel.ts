/* Pannello COT: posizionamento settimanale sull'oro COMEX per categoria, indici, estremi, trader e concentrazione. */
import { COT_CATS, cotIndex, net, nextCotRelease, zScore } from '../chart/ctxcalc';
import { big, bigS, countdown, num, pct } from '../chart/hud';
import * as data from '../data';
import type { Bar } from '../types';
import { el } from '../util';
import { bigWindow, box, C, card, dataTable, gauge, grid, onDataChange, Plot, tabBar } from './panelkit';
import { LOCALE } from '../i18n';

const W52 = 52, W156 = 156;
const dstr = (t: number) => new Date(t).toLocaleDateString(LOCALE, { day: '2-digit', month: 'short', year: '2-digit' });
const idxCol = (v: number) => (!isFinite(v) ? C.mute : v >= 80 ? C.up : v <= 20 ? C.down : C.g);

export function cotPanel() {
  const w = bigWindow('cot', 'COT CFTC · oro COMEX', 'Commitments of Traders, report disaggregato settimanale');
  let tab = 'over', plots: Plot[] = [];
  const draw = () => {
    plots.forEach(p => p.destroy()); plots = [];
    const rows = data.cot() || [];
    const gold = data.ctxBars('spot:XAUUSD', 86400, 2000) || [];
    if (!rows.length) { w.cards.replaceChildren(); w.view.replaceChildren(el('div', { class: 'form muted' }, data.dataError('cot') ? 'COT non disponibile: ' + data.dataError('cot') : 'Scarico il report COT dalla CFTC…')); return; }
    const n = rows.length, L = rows[n - 1], P = rows[n - 2];
    const series: Record<string, number[]> = {};
    for (const c of COT_CATS) series[c.k] = rows.map(r => net(r, c));
    const goldAt = (t: number) => { let best: Bar | null = null; for (const b of gold) { if (b.t <= t + 86400_000 * 3) best = b; else break; } return best?.c ?? NaN; };
    const mm = series.mm, mmI52 = cotIndex(mm, n - 1, W52), mmI3 = cotIndex(mm, n - 1, W156);
    const rel = nextCotRelease();
    const mmPctL = (100 * L.mm_long) / Math.max(1, L.mm_long + L.mm_short);
    w.stamp.textContent = `report del ${dstr(L.t)} · prossimo tra ${countdown(rel - Date.now())}`;
    const prodI = cotIndex(series.prod, n - 1, W52), swapI = cotIndex(series.swap, n - 1, W52);
    w.cards.replaceChildren(
      card('Report', dstr(L.t), `dati di martedì · prossimo venerdì 15:30 NY (${countdown(rel - Date.now())})`),
      card('Managed money netto', big(mm[n - 1]), `${bigS(mm[n - 1] - mm[n - 2])} in una settimana`, mm[n - 1] >= 0 ? C.up : C.down),
      card('Indice COT managed money', num(mmI52, 0), `52 sett. · 3 anni ${num(mmI3, 0)} · z ${num(zScore(mm, n - 1, W52), 2)}`, idxCol(mmI52), gauge(mmI52)),
      card('Managed money % long', pct(mmPctL, 1), `${big(L.mm_long)} long · ${big(L.mm_short)} short`),
      card('Produttori netto', big(series.prod[n - 1]), `indice 52 sett. ${num(prodI, 0)}`, '', gauge(prodI)),
      card('Swap dealer netto', big(series.swap[n - 1]), `indice 52 sett. ${num(swapI, 0)}`, '', gauge(swapI)),
      card('Open interest', big(L.oi), `${bigS(L.oi - P.oi)} · ${pct((100 * (L.oi - P.oi)) / P.oi, 1, true)}`),
      card('Concentrazione top 4', L.conc4_long !== undefined ? `${num(L.conc4_long, 1)}% / ${num(L.conc4_short, 1)}%` : '—', 'quota netta dei 4 più grandi long / short'),
    );
    w.view.replaceChildren();
    const P3 = Math.max(0, n - W156);

    if (tab === 'over') {
      // tabella per categoria
      const tRows = COT_CATS.map(c => {
        const v = series[c.k], nl = v[n - 1], d = nl - v[n - 2], i52 = cotIndex(v, n - 1, W52), i3 = cotIndex(v, n - 1, W156);
        const lg = L[c.long] as number, sh = L[c.shortK] as number;
        return { cells: [{ t: c.label, c: c.color, b: true }, big(lg), big(sh), c.spread ? big(L[c.spread] as number) : '—', { t: big(nl), c: nl >= 0 ? C.up : C.down, b: true }, { t: bigS(d), c: d >= 0 ? C.up : C.down },
          pct((100 * lg) / L.oi, 1), pct((100 * sh) / L.oi, 1), c.trL ? `${num(L[c.trL] as number, 0)} / ${num(L[c.trS!] as number, 0)}` : '—',
          { t: num(i52, 0), c: idxCol(i52), bar: i52 / 100, barColor: 'rgba(63,169,245,.22)' }, { t: num(i3, 0), c: idxCol(i3), bar: i3 / 100, barColor: 'rgba(63,169,245,.22)' }],
          sort: [c.label, lg, sh, (L[c.spread!] as number) || 0, nl, d, lg / L.oi, sh / L.oi, (L[c.trL!] as number) || 0, i52, i3], title: c.desc };
      });
      const tbl = dataTable([{ k: 'c', label: 'Categoria' }, { k: 'l', label: 'Long', num: true }, { k: 's', label: 'Short', num: true }, { k: 'sp', label: 'Spread', num: true },
        { k: 'n', label: 'Netto', num: true }, { k: 'd', label: 'Δ sett.', num: true }, { k: 'pl', label: '% OI long', num: true }, { k: 'ps', label: '% OI short', num: true },
        { k: 'tr', label: 'Trader L / S', num: true }, { k: 'i', label: 'Indice 52s', num: true, title: '0 = netto al minimo dell\'ultimo anno, 100 = al massimo' }, { k: 'i3', label: 'Indice 3a', num: true }], tRows);
      // barre long/short affiancate
      const maxP = Math.max(...COT_CATS.map(c => Math.max(L[c.long] as number, L[c.shortK] as number)));
      const div = el('div', { class: 'pk-div' }, ...COT_CATS.map(c => {
        const lg = L[c.long] as number, sh = L[c.shortK] as number;
        return el('div', { class: 'pk-div-row' }, el('span', { class: 'lb', style: `color:${c.color}` }, c.short),
          el('div', { class: 'sh' }, el('i', { style: `width:${(100 * sh) / maxP}%` }), el('em', {}, big(sh))),
          el('div', { class: 'lg' }, el('i', { style: `width:${(100 * lg) / maxP}%` }), el('em', {}, big(lg))));
      }), el('div', { class: 'pk-div-legend muted' }, el('span', {}, '◀ short'), el('span', {}, 'long ▶')));
      const ph = el('div', { class: 'pk-ph' });
      w.view.append(grid('1fr', box('Posizioni per categoria', tbl)), grid('minmax(260px,0.9fr) 2fr', box('Long e short a confronto', div), box('', ph)));
      const p = new Plot(ph, 'h300'); plots.push(p);
      p.set([...COT_CATS.map(c => ({ label: c.short + ' netto', color: c.color, kind: 'step' as const, pts: rows.slice(P3).map((r, i) => [r.t, series[c.k][P3 + i]] as [number, number]) })),
        { label: 'Oro', color: C.g, right: true, width: 1.2, dash: [3, 3], pts: rows.slice(P3).map(r => [r.t, goldAt(r.t)] as [number, number]).filter(x => isFinite(x[1])), fmt: (v: number) => num(v, 1) }],
        { title: 'Posizione netta per categoria (3 anni) e prezzo dell\'oro', time: true, yFmt: v => big(v, 0), yFmtR: v => num(v, 0), zero: true });
    } else if (tab === 'mm') {
      const a = el('div', { class: 'pk-ph' }), b = el('div', { class: 'pk-ph' }), c2 = el('div', { class: 'pk-ph' }), d = el('div', { class: 'pk-ph' });
      w.view.append(grid('1fr 1fr', box('', a), box('', b)), grid('1fr 1fr', box('', c2), box('', d)));
      const R = rows.slice(P3);
      const p1 = new Plot(a, 'h260'); plots.push(p1);
      p1.set([{ label: 'Long', color: C.up, kind: 'bars', pts: R.map(r => [r.t, r.mm_long]) }, { label: 'Short', color: C.down, kind: 'bars', pts: R.map(r => [r.t, -r.mm_short]) },
        { label: 'Netto', color: C.a, width: 2, pts: R.map((r, i) => [r.t, mm[P3 + i]]) }], { title: 'Managed money: long, short e netto', time: true, yFmt: v => big(v, 0), stacked: true });
      const p2 = new Plot(b, 'h260'); plots.push(p2);
      p2.set([{ label: 'Indice COT 52s', color: C.a, width: 1.8, pts: R.map((_, i) => [R[i].t, cotIndex(mm, P3 + i, W52)]) }, { label: 'Indice 3a', color: C.c, width: 1.2, pts: R.map((_, i) => [R[i].t, cotIndex(mm, P3 + i, W156)]) },
        { label: 'Oro', color: C.g, right: true, dash: [3, 3], width: 1.1, pts: R.map(r => [r.t, goldAt(r.t)] as [number, number]).filter(x => isFinite(x[1])) }],
        { title: 'Indice COT managed money (0 = minimo, 100 = massimo) e prezzo', time: true, yMin: 0, yMax: 100, yFmt: v => num(v, 0), yFmtR: v => num(v, 0), bands: [{ lo: 80, hi: 100, color: 'rgba(43,217,159,.07)' }, { lo: 0, hi: 20, color: 'rgba(255,92,108,.07)' }] });
      const p3 = new Plot(c2, 'h240'); plots.push(p3);
      p3.set([{ label: 'Δ long', color: C.up, kind: 'bars', pts: R.map((r, i) => [r.t, r.mm_long - (rows[P3 + i - 1]?.mm_long ?? NaN)]) }, { label: 'Δ short', color: C.down, kind: 'bars', pts: R.map((r, i) => [r.t, -(r.mm_short - (rows[P3 + i - 1]?.mm_short ?? NaN))]) }],
        { title: 'Variazione settimanale: long aggiunti e short aggiunti (verso il basso)', time: true, yFmt: v => big(v, 0) });
      const p4 = new Plot(d, 'h240'); plots.push(p4);
      p4.set([{ label: 'Trader long', color: C.up, pts: R.map(r => [r.t, r.tr_mm_long ?? NaN]) }, { label: 'Trader short', color: C.down, pts: R.map(r => [r.t, r.tr_mm_short ?? NaN]) },
        { label: '% long', color: C.b, right: true, width: 1.2, pts: R.map(r => [r.t, (100 * r.mm_long) / Math.max(1, r.mm_long + r.mm_short)]) }],
        { title: 'Numero di fondi long e short, % del managed money che è long', time: true, yFmt: v => num(v, 0), yFmtR: v => num(v, 0) + '%' });
    } else if (tab === 'hist') {
      const R = rows.slice(-104).reverse();
      const tRows = R.map(r => {
        const i = rows.indexOf(r), p = rows[i - 1], gp = goldAt(r.t), gpp = p ? goldAt(p.t) : NaN;
        return { cells: [dstr(r.t), isFinite(gp) ? num(gp, 1) : '—', isFinite(gp) && isFinite(gpp) ? { t: pct((100 * (gp - gpp)) / gpp, 2, true), c: gp >= gpp ? C.up : C.down } : '—', big(r.oi),
          ...COT_CATS.map(c => { const v = series[c.k][i], d = v - series[c.k][i - 1]; return { t: `${big(v)} (${bigS(d)})`, c: d >= 0 ? C.up : C.down }; }),
          { t: num(cotIndex(mm, i, W52), 0), bar: cotIndex(mm, i, W52) / 100, barColor: 'rgba(63,169,245,.22)' }],
          sort: [r.t, gp, gpp ? gp / gpp : 0, r.oi, ...COT_CATS.map(c => series[c.k][i]), cotIndex(mm, i, W52)] };
      });
      w.view.append(box('Ultime 104 settimane (netto e variazione per categoria)', dataTable([{ k: 'd', label: 'Report' }, { k: 'g', label: 'Oro', num: true }, { k: 'gc', label: 'Δ oro', num: true }, { k: 'oi', label: 'OI', num: true },
        ...COT_CATS.map(c => ({ k: c.k, label: c.short + ' netto', num: true })), { k: 'i', label: 'Indice MM', num: true }], tRows, { maxH: 560 })));
    } else if (tab === 'ext') {
      const eRows = COT_CATS.map(c => {
        const v = series[c.k], cur = v[n - 1], y1 = v.slice(-W52), y3 = v.slice(-W156);
        const iMax = v.indexOf(Math.max(...v.filter(isFinite))), iMin = v.indexOf(Math.min(...v.filter(isFinite)));
        const pr = (arr: number[]) => (100 * arr.filter(x => x <= cur).length) / arr.length;
        return { cells: [{ t: c.label, c: c.color, b: true }, big(cur), { t: num(pr(y1), 0), bar: pr(y1) / 100, barColor: 'rgba(63,169,245,.22)' }, { t: num(pr(y3), 0), bar: pr(y3) / 100, barColor: 'rgba(63,169,245,.22)' },
          { t: num(pr(v), 0) }, num(zScore(v, n - 1, W52), 2), `${big(v[iMax])} · ${dstr(rows[iMax].t)}`, `${big(v[iMin])} · ${dstr(rows[iMin].t)}`] };
      });
      // cosa e' successo all'oro dopo gli estremi del managed money
      const ev: { i: number; kind: string }[] = [];
      for (let i = W52; i < n; i++) {
        const a = cotIndex(mm, i, W52), b = cotIndex(mm, i - 1, W52);
        if (a >= 90 && b < 90) ev.push({ i, kind: 'Estremo long (≥ 90)' });
        if (a <= 10 && b > 10) ev.push({ i, kind: 'Estremo short (≤ 10)' });
      }
      const fwd = (i: number, wk: number) => { const t0 = rows[i].t, g0 = goldAt(t0), g1 = goldAt(t0 + wk * 7 * 86400_000); return t0 + wk * 7 * 86400_000 > Date.now() || !isFinite(g0) || !isFinite(g1) ? NaN : (100 * (g1 - g0)) / g0; };
      const evRows = ev.reverse().map(e => {
        const f4 = fwd(e.i, 4), f12 = fwd(e.i, 12);
        return { cells: [dstr(rows[e.i].t), { t: e.kind, c: e.kind.includes('long') ? C.up : C.down }, big(mm[e.i]), num(goldAt(rows[e.i].t), 1),
          isFinite(f4) ? { t: pct(f4, 2, true), c: f4 >= 0 ? C.up : C.down } : '—', isFinite(f12) ? { t: pct(f12, 2, true), c: f12 >= 0 ? C.up : C.down } : '—'], sort: [rows[e.i].t, e.kind, mm[e.i], goldAt(rows[e.i].t), f4, f12] };
      });
      const avg = (k: string, f: (i: number) => number) => { const xs = ev.filter(e => e.kind.includes(k)).map(e => f(e.i)).filter(isFinite); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN; };
      w.view.append(
        box('Dove si trova ogni categoria rispetto alla sua storia', dataTable([{ k: 'c', label: 'Categoria' }, { k: 'n', label: 'Netto', num: true }, { k: 'p1', label: 'Percentile 1a', num: true }, { k: 'p3', label: 'Percentile 3a', num: true },
          { k: 'pa', label: 'Percentile tutto', num: true }, { k: 'z', label: 'z-score 1a', num: true }, { k: 'mx', label: 'Massimo', num: true }, { k: 'mn', label: 'Minimo', num: true }], eRows)),
        box(`Managed money agli estremi e oro nelle settimane dopo · media a 4 sett.: dopo estremo long ${pct(avg('long', i => fwd(i, 4)), 2, true)}, dopo estremo short ${pct(avg('short', i => fwd(i, 4)), 2, true)}`,
          dataTable([{ k: 'd', label: 'Report' }, { k: 'k', label: 'Evento' }, { k: 'n', label: 'MM netto', num: true }, { k: 'g', label: 'Oro', num: true }, { k: 'f4', label: 'Oro dopo 4 sett.', num: true }, { k: 'f12', label: 'Dopo 12 sett.', num: true }], evRows, { maxH: 320 })),
      );
    } else if (tab === 'conc') {
      const a = el('div', { class: 'pk-ph' }), b = el('div', { class: 'pk-ph' });
      w.view.append(grid('1fr 1fr', box('', a), box('', b)));
      const R = rows.slice(P3);
      const p1 = new Plot(a, 'h300'); plots.push(p1);
      p1.set([{ label: 'Top 4 long', color: C.up, pts: R.map(r => [r.t, r.conc4_long ?? NaN]) }, { label: 'Top 4 short', color: C.down, pts: R.map(r => [r.t, r.conc4_short ?? NaN]) },
        { label: 'Top 8 long', color: C.up, dash: [4, 3], width: 1.1, pts: R.map(r => [r.t, r.conc8_long ?? NaN]) }, { label: 'Top 8 short', color: C.down, dash: [4, 3], width: 1.1, pts: R.map(r => [r.t, r.conc8_short ?? NaN]) }],
        { title: 'Concentrazione: quota netta dei 4 e degli 8 operatori più grandi (% OI)', time: true, yFmt: v => num(v, 0) + '%' });
      const p2 = new Plot(b, 'h300'); plots.push(p2);
      p2.set([{ label: 'Trader totali', color: C.g, pts: R.map(r => [r.t, r.traders ?? NaN]) }, { label: 'Open interest', color: C.a, kind: 'area', right: true, pts: R.map(r => [r.t, r.oi]) }],
        { title: 'Numero di trader e open interest', time: true, yFmt: v => num(v, 0), yFmtR: v => big(v, 0) });
    }
    w.foot.textContent = 'Fonte: CFTC, report Disaggregated Futures Only, oro COMEX (codice 088691). Le posizioni si riferiscono al martedì e vengono pubblicate il venerdì. Indice COT = posizione del netto tra minimo e massimo del periodo. Prezzo: oro spot giornaliero di Kairos.';
  };
  const drawTabs = tabBar(w.tabs, [['over', 'Panoramica'], ['mm', 'Managed money'], ['hist', 'Storico settimanale'], ['ext', 'Estremi e segnali'], ['conc', 'Concentrazione e trader']], () => tab, k => { tab = k; draw(); });
  void drawTabs;
  draw();
  const off = onDataChange(() => `${(data.cot() || []).length}:${(data.ctxBars('spot:XAUUSD', 86400, 2000) || []).length}`, draw, data.onData);
  const tmr = setInterval(() => { const L = (data.cot() || []).slice(-1)[0]; if (L) w.stamp.textContent = `report del ${dstr(L.t)} · prossimo tra ${countdown(nextCotRelease() - Date.now())}`; }, 1000);
  w.onClose(() => { off(); clearInterval(tmr); plots.forEach(p => p.destroy()); });
}
