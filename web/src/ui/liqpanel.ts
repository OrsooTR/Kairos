/* Pannello liquidazioni: liquidazioni forzate reali dei perpetual (Binance, Bybit) e mappa stimata dei livelli. */
import { big, countdown, num, pct } from '../chart/hud';
import { liqLevels } from '../chart/indicators2';
import * as data from '../data';
import { el } from '../util';
import { bigWindow, box, C, card, dataTable, grid, onDataChange, Plot, tabBar } from './panelkit';
import { LOCALE } from '../i18n';

const WINS: [number, string][] = [[1, '1 ora'], [4, '4 ore'], [24, '24 ore'], [72, '3 giorni'], [168, '7 giorni']];
const venueOf = (k: string) => (k.startsWith('binance') ? 'Binance' : k.startsWith('bybit') ? 'Bybit' : k.startsWith('demo') ? 'Demo' : k.split(':')[0]);

export function liqPanel() {
  const w = bigWindow('liq', 'Liquidazioni', 'perpetual XAUUSDT · eventi reali e livelli stimati');
  let tab = 'time', hours = 24, plots: Plot[] = [];
  const opts = el('div', { class: 'pk-opts' });
  const drawOpts = () => opts.replaceChildren(el('span', { class: 'muted' }, 'Finestra'), el('div', { class: 'seg' }, ...WINS.map(([h, l]) => el('button', { class: h === hours ? 'on' : '', onclick: () => { hours = h; drawOpts(); draw(); } }, l))));
  drawOpts();

  const draw = () => {
    plots.forEach(p => p.destroy()); plots = [];
    const sum = data.liqSummary(hours), now = Date.now();
    const list: { t: number; p: number; q: number; s: number; v: string; usd: number }[] = [];
    for (const [k, rows] of Object.entries(sum?.keys || {})) for (const [t, p, q, s] of rows) list.push({ t, p, q, s, v: venueOf(k), usd: p * q });
    list.sort((a, b) => a.t - b.t);
    const longs = list.filter(x => x.s < 0), shorts = list.filter(x => x.s > 0);
    const sumU = (xs: typeof list) => xs.reduce((a, x) => a + x.usd, 0);
    const lU = sumU(longs), sU = sumU(shorts), tot = lU + sU;
    const biggest = list.reduce<typeof list[number] | null>((a, x) => (!a || x.usd > a.usd ? x : a), null);
    const last = list[list.length - 1];
    const byV = new Map<string, number>(); list.forEach(x => byV.set(x.v, (byV.get(x.v) || 0) + x.usd));
    const h1 = list.filter(x => x.t > now - 3600_000);
    w.stamp.textContent = sum ? `${list.length} liquidazioni nelle ultime ${hours} ore` : 'in attesa dei dati';
    w.cards.replaceChildren(
      card('Totale liquidato', '$' + big(tot), `${list.length} eventi · ${num(list.reduce((a, x) => a + x.q, 0), 1)} once`),
      card('Long liquidati', '$' + big(lU), `${longs.length} eventi · ${pct(tot ? (100 * lU) / tot : NaN, 0)} del totale`, C.down),
      card('Short liquidati', '$' + big(sU), `${shorts.length} eventi · ${pct(tot ? (100 * sU) / tot : NaN, 0)} del totale`, C.up),
      card('Sbilanciamento', tot ? (lU >= sU ? 'Long' : 'Short') : '—', tot ? `liquidati ${num(Math.max(lU, sU) / Math.max(1, Math.min(lU, sU)), 1)}× più dell'altro lato` : '', lU >= sU ? C.down : C.up),
      card('Più grande', biggest ? '$' + big(biggest.usd) : '—', biggest ? `${biggest.s < 0 ? 'long' : 'short'} a ${num(biggest.p, 2)} · ${new Date(biggest.t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })} · ${biggest.v}` : ''),
      card('Ultima ora', '$' + big(sumU(h1)), `${h1.length} eventi · long $${big(sumU(h1.filter(x => x.s < 0)))} / short $${big(sumU(h1.filter(x => x.s > 0)))}`),
      card('Ultima liquidazione', last ? countdown(now - last.t) + ' fa' : '—', last ? `${last.s < 0 ? 'long' : 'short'} $${big(last.usd)} a ${num(last.p, 2)}` : ''),
      card('Per venue', [...byV.entries()].map(([k, v]) => `${k} ${pct((100 * v) / Math.max(1, tot), 0)}`).join(' · ') || '—', 'quota del valore liquidato'),
    );
    w.view.replaceChildren(opts);
    if (!list.length && tab !== 'map') { w.view.append(el('div', { class: 'form muted' }, 'Nessuna liquidazione registrata in questa finestra. Kairos le registra mentre è acceso, dai flussi live di Binance e Bybit.')); }
    else if (tab === 'time') {
      const span = Math.max(60_000, list[list.length - 1].t - list[0].t);
      const bucket = [60_000, 300_000, 900_000, 1800_000, 3600_000, 7200_000, 14400_000, 21600_000].find(b => span / b <= 72) || 21600_000;
      const m = new Map<number, [number, number]>();
      for (const x of list) { const k = Math.floor(x.t / bucket) * bucket, e = m.get(k) || [0, 0]; e[x.s < 0 ? 0 : 1] += x.usd; m.set(k, e); }
      const ks = [...m.keys()].sort((a, b) => a - b);
      const a = el('div', { class: 'pk-ph' }), b = el('div', { class: 'pk-ph' });
      w.view.append(box('', a), box('', b));
      const p1 = new Plot(a, 'h280'); plots.push(p1);
      p1.set([{ label: 'Short liquidati', color: C.up, kind: 'bars', pts: ks.map(k => [k, m.get(k)![1]]), fmt: v => '$' + big(v) }, { label: 'Long liquidati', color: C.down, kind: 'bars', pts: ks.map(k => [k, -m.get(k)![0]]), fmt: v => '$' + big(Math.abs(v)) },
        { label: 'Prezzo', color: C.g, right: true, kind: 'dots', width: 1.6, pts: list.map(x => [x.t, x.p]), fmt: v => num(v, 2) }],
        { title: `Liquidazioni nel tempo ($, intervalli di ${bucket >= 3600_000 ? bucket / 3600_000 + ' ore' : bucket / 60_000 + ' minuti'}) e prezzo di ogni evento`, time: true, yFmt: v => big(v, 0), yFmtR: v => num(v, 0), stacked: true });
      let cl = 0, cs = 0;
      const p2 = new Plot(b, 'h220'); plots.push(p2);
      p2.set([{ label: 'Long cumulati', color: C.down, kind: 'area', pts: list.map(x => [x.t, (cl += x.s < 0 ? x.usd : 0)]), fmt: v => '$' + big(v) }, { label: 'Short cumulati', color: C.up, kind: 'area', pts: list.map(x => [x.t, (cs += x.s > 0 ? x.usd : 0)]), fmt: v => '$' + big(v) }],
        { title: 'Valore liquidato cumulato per lato', time: true, yFmt: v => big(v, 0) });
    } else if (tab === 'price') {
      const lo = Math.min(...list.map(x => x.p)), hi = Math.max(...list.map(x => x.p)), step = Math.max(0.5, (hi - lo) / 40);
      const m = new Map<number, [number, number, number]>();
      for (const x of list) { const k = Math.floor(x.p / step) * step, e = m.get(k) || [0, 0, 0]; e[x.s < 0 ? 0 : 1] += x.usd; e[2]++; m.set(k, e); }
      const ks = [...m.keys()].sort((a, b) => a - b);
      const a = el('div', { class: 'pk-ph' });
      const top = [...m.entries()].sort((p, q) => q[1][0] + q[1][1] - (p[1][0] + p[1][1])).slice(0, 12);
      const lastP = list[list.length - 1].p;
      w.view.append(grid('1.6fr 1fr', box('', a), box('Livelli con più liquidazioni', dataTable([{ k: 'p', label: 'Prezzo', num: true }, { k: 'd', label: 'Distanza', num: true }, { k: 'l', label: 'Long $', num: true }, { k: 's', label: 'Short $', num: true }, { k: 'n', label: 'Eventi', num: true }],
        top.map(([k, e]) => ({ cells: [`${num(k, 1)} – ${num(k + step, 1)}`, { t: (k + step / 2 >= lastP ? '+' : '') + num(k + step / 2 - lastP, 1), c: k + step / 2 >= lastP ? C.up : C.down }, { t: big(e[0]), c: C.down }, { t: big(e[1]), c: C.up }, String(e[2])], sort: [k, k - lastP, e[0], e[1], e[2]] }))))));
      const p1 = new Plot(a, 'h380'); plots.push(p1);
      p1.set([{ label: 'Short liquidati', color: C.up, kind: 'bars', pts: ks.map(k => [k + step / 2, m.get(k)![1]]), fmt: v => '$' + big(v) }, { label: 'Long liquidati', color: C.down, kind: 'bars', pts: ks.map(k => [k + step / 2, -m.get(k)![0]]), fmt: v => '$' + big(Math.abs(v)) }],
        { title: 'Profilo per prezzo: dove sono state liquidate le posizioni', xFmt: v => num(v, 0), yFmt: v => big(Math.abs(v), 0), stacked: true, vlines: [{ x: lastP, label: 'ultimo', color: C.g }] });
    } else if (tab === 'list') {
      const rows = [...list].reverse().slice(0, 600);
      const big1 = [...list].sort((a, b) => b.usd - a.usd)[Math.floor(list.length * 0.05)]?.usd ?? Infinity;
      w.view.append(box(`Elenco (le più recenti prime, ${rows.length} di ${list.length}) · in evidenza il 5% più grande`, dataTable([{ k: 't', label: 'Ora' }, { k: 'v', label: 'Venue' }, { k: 's', label: 'Lato' }, { k: 'p', label: 'Prezzo', num: true }, { k: 'q', label: 'Once', num: true }, { k: 'u', label: 'Valore $', num: true }],
        rows.map(x => ({ cells: [new Date(x.t).toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }), x.v, { t: x.s < 0 ? 'Long liquidato' : 'Short liquidato', c: x.s < 0 ? C.down : C.up }, num(x.p, 2), num(x.q, 3), { t: big(x.usd), b: x.usd >= big1 }],
          sort: [x.t, x.v, x.s, x.p, x.q, x.usd], cls: x.usd >= big1 ? 'hl' : '' })), { maxH: 600 })));
    }
    if (tab === 'map') {
      const bars = data.ctxBars('spot:XAUUSD', 300, 1500) || [], dv = data.derivs('binance', 'XAUUSDT', '5m');
      const levs = liqLevels(bars, 300_000, (dv?.oi || []) as any, (dv?.taker || []) as any, { minLev: 10 });
      const lastP = bars[bars.length - 1]?.c ?? NaN, step = Math.max(0.5, lastP * 0.0008);
      const act = new Map<number, [number, number]>();
      for (const L of levs) if (L.t1 === null) { const k = Math.round(L.p / step) * step, e = act.get(k) || [0, 0]; e[L.long ? 0 : 1] += L.w; act.set(k, e); }
      const ks = [...act.keys()].filter(k => Math.abs(k / lastP - 1) < 0.08).sort((a, b) => a - b);
      const mx = Math.max(1, ...ks.map(k => act.get(k)![0] + act.get(k)![1]));
      const above = ks.filter(k => k > lastP).map(k => ({ k, v: act.get(k)! })).sort((a, b) => b.v[1] - a.v[1]).slice(0, 8).sort((a, b) => a.k - b.k);
      const below = ks.filter(k => k < lastP).map(k => ({ k, v: act.get(k)! })).sort((a, b) => b.v[0] - a.v[0]).slice(0, 8).sort((a, b) => b.k - a.k);
      const row = (x: { k: number; v: [number, number] }, longSide: boolean) => ({ cells: [num(x.k, 1), { t: (x.k >= lastP ? '+' : '') + num(x.k - lastP, 1) + ` (${pct((100 * (x.k - lastP)) / lastP, 2, true)})`, c: x.k >= lastP ? C.up : C.down },
        { t: big(longSide ? x.v[0] : x.v[1]), bar: (longSide ? x.v[0] : x.v[1]) / mx, barColor: longSide ? 'rgba(255,92,108,.22)' : 'rgba(43,217,159,.22)' }] });
      const a = el('div', { class: 'pk-ph' });
      w.view.append(grid('1.5fr 1fr', box('', a), el('div', {},
        box('Sopra il prezzo: stop degli short (spingono in su se toccati)', dataTable([{ k: 'p', label: 'Livello', num: true }, { k: 'd', label: 'Distanza', num: true }, { k: 'v', label: 'Peso stimato', num: true }], above.map(x => row(x, false)), { sortable: false })),
        box('Sotto il prezzo: stop dei long (spingono in giù se toccati)', dataTable([{ k: 'p', label: 'Livello', num: true }, { k: 'd', label: 'Distanza', num: true }, { k: 'v', label: 'Peso stimato', num: true }], below.map(x => row(x, true)), { sortable: false })))));
      const p1 = new Plot(a, 'h420'); plots.push(p1);
      p1.set([{ label: 'Short da liquidare', color: C.up, kind: 'bars', pts: ks.map(k => [k, act.get(k)![1]]) }, { label: 'Long da liquidare', color: C.down, kind: 'bars', pts: ks.map(k => [k, -act.get(k)![0]]) }],
        { title: 'Mappa stimata: posizioni aperte con leva 10×–100× non ancora liquidate', xFmt: v => num(v, 0), yFmt: v => big(Math.abs(v), 0), stacked: true, vlines: isFinite(lastP) ? [{ x: lastP, label: 'prezzo', color: C.g }] : [] });
    }
    w.foot.textContent = 'Liquidazioni reali: flussi forceOrder di Binance e allLiquidation di Bybit, registrati da Kairos su disco mentre è acceso. Mappa stimata: da ogni aumento di open interest si ipotizzano posizioni con leva 10×, 25×, 50×, 100×; un livello sparisce quando il prezzo lo raggiunge. È una stima, non un dato della venue.';
  };
  tabBar(w.tabs, [['time', 'Nel tempo'], ['price', 'Per prezzo'], ['list', 'Elenco'], ['map', 'Mappa stimata dei livelli']], () => tab, k => { tab = k; draw(); });
  draw();
  const sig = () => { const s = data.liqSummary(hours); return `${hours}:${s?.end}:${Object.values(s?.keys || {}).reduce((a, r) => a + r.length, 0)}:${(data.ctxBars('spot:XAUUSD', 300, 1500) || []).length}`; };
  const off = onDataChange(sig, draw, data.onData);
  const tmr = setInterval(() => data.liqSummary(hours), 10_000);
  w.onClose(() => { off(); clearInterval(tmr); plots.forEach(p => p.destroy()); });
}
