/* Pannello derivati: perpetual XAUUSDT su Binance e Bybit. Prezzi, basis, funding, open interest, long/short, flusso taker. */
import { oiRegime, valueAt } from '../chart/ctxcalc';
import { big, bigS, countdown, num, pct } from '../chart/hud';
import * as data from '../data';
import { el } from '../util';
import { bigWindow, box, C, card, dataTable, gauge, grid, onDataChange, Plot, tabBar } from './panelkit';
import { LOCALE } from '../i18n';

const PERIODS: [string, string, number][] = [['5m', '5 min', 300], ['15m', '15 min', 900], ['1h', '1 ora', 3600], ['4h', '4 ore', 14400], ['1d', '1 giorno', 86400]];
const VEN = { binance: { label: 'Binance', color: '#F0B90B' }, bybit: { label: 'Bybit', color: '#3FA9F5' } } as const;

export function derivPanel() {
  const w = bigWindow('derivs', 'Derivati sull\'oro', 'perpetual XAUUSDT · Binance e Bybit');
  let tab = 'over', period = '5m', plots: Plot[] = [];
  const opts = el('div', { class: 'pk-opts' });
  const drawOpts = () => opts.replaceChildren(el('span', { class: 'muted' }, 'Periodo delle serie'), el('div', { class: 'seg' }, ...PERIODS.map(([k, l]) => el('button', { class: k === period ? 'on' : '', onclick: () => { period = k; drawOpts(); draw(); } }, l))));
  drawOpts();

  const draw = () => {
    plots.forEach(p => p.destroy()); plots = [];
    const tk = data.derivTickers()?.venues || [];
    const db = data.derivs('binance', 'XAUUSDT', period), dy = data.derivs('bybit', 'XAUUSDT', period);
    const pSec = PERIODS.find(p => p[0] === period)![2];
    const px = data.ctxBars('spot:XAUUSD', pSec, 600) || [];
    const B = tk.find(v => v.venue === 'binance'), Y = tk.find(v => v.venue === 'bybit');
    const now = Date.now();
    const ann = (f: number | null | undefined) => (f === null || f === undefined ? NaN : f * 3 * 365 * 100);
    const nextF = Math.min(...tk.map(v => v.next_funding || Infinity));
    const oiTot = tk.reduce((a, v) => a + (v.oi_value || 0), 0);
    // variazioni dell'OI dalle serie a 5 minuti di Binance
    const oi5 = (data.derivs('binance', 'XAUUSDT', '5m')?.oi || []) as [number, number][];
    const lastOi = oi5.length ? oi5[oi5.length - 1] : null;
    const oiCh = (h: number) => (lastOi ? (100 * (lastOi[1] - valueAt(oi5, lastOi[0] - h * 3600_000))) / valueAt(oi5, lastOi[0] - h * 3600_000) : NaN);
    const px5 = data.ctxBars('spot:XAUUSD', 300, 600) || [];
    const pxAt = (t: number) => valueAt(px5.map(b => [b.t, b.c] as [number, number]), t);
    const pxCh = (h: number) => (px5.length ? (100 * (px5[px5.length - 1].c - pxAt(px5[px5.length - 1].t - h * 3600_000))) / pxAt(px5[px5.length - 1].t - h * 3600_000) : NaN);
    const ls = (db?.ls || []) as [number, number][], lsLast = ls.length ? ls[ls.length - 1][1] : NaN;
    const lsPct = ls.length ? (100 * ls.filter(x => x[1] <= lsLast).length) / ls.length : NaN;
    const tkr = (db?.taker || []) as [number, number, number][];
    const tk1h = tkr.filter(x => x[0] > (tkr[tkr.length - 1]?.[0] ?? 0) - 3600_000);
    const tkB = tk1h.reduce((a, x) => a + x[1], 0), tkS = tk1h.reduce((a, x) => a + x[2], 0);
    const basis = B && B.mark && B.index ? B.mark - B.index : NaN;
    const reg24 = oiRegime(pxCh(24), oiCh(24));
    w.stamp.textContent = tk.length ? `aggiornato alle ${new Date(data.derivTickers()!.t).toLocaleTimeString(LOCALE)}` : 'in attesa dei dati';
    w.cards.replaceChildren(
      card('Perpetual Binance', B?.last ? num(B.last, 2) : '—', B?.chg24 != null ? `${pct(B.chg24, 2, true)} in 24 ore` : '', B?.chg24 != null ? (B.chg24 >= 0 ? C.up : C.down) : ''),
      card('Basis mark − index', isFinite(basis) ? (basis >= 0 ? '+' : '') + num(basis, 2) : '—', isFinite(basis) && B?.index ? `${num((basis / B.index) * 10000, 1)} punti base sul sottostante` : ''),
      card('Funding Binance', B?.funding != null ? pct(B.funding * 100, 4, true) : '—', `${pct(ann(B?.funding), 1, true)} annuo`, B?.funding != null ? (B.funding >= 0 ? C.up : C.down) : ''),
      card('Funding Bybit', Y?.funding != null ? pct(Y.funding * 100, 4, true) : '—', `${pct(ann(Y?.funding), 1, true)} annuo`, Y?.funding != null ? (Y.funding >= 0 ? C.up : C.down) : ''),
      card('Prossimo funding', isFinite(nextF) ? countdown(nextF - now) : '—', isFinite(nextF) ? new Date(nextF).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) : ''),
      card('Open interest totale', oiTot ? '$' + big(oiTot) : '—', `ΔOI ${pct(oiCh(1), 2, true)} 1h · ${pct(oiCh(4), 2, true)} 4h · ${pct(oiCh(24), 2, true)} 24h`),
      card('Regime 24 ore', reg24.label, reg24.desc, reg24.color),
      card('Long / short conti', num(lsLast, 2), `percentile ${num(lsPct, 0)} · taker 1h ${tkS ? num(tkB / tkS, 2) : '—'}`, '', gauge(lsPct, 15, 85)),
    );
    w.view.replaceChildren(opts);

    if (tab === 'over') {
      const vRows = tk.map(v => {
        const bs = v.mark && v.index ? v.mark - v.index : NaN;
        return { cells: [{ t: VEN[v.venue as keyof typeof VEN]?.label || v.venue, b: true, c: VEN[v.venue as keyof typeof VEN]?.color }, num(v.last, 2), num(v.mark, 2), num(v.index, 2),
          { t: isFinite(bs) ? (bs >= 0 ? '+' : '') + num(bs, 2) : '—', c: bs >= 0 ? C.up : C.down }, { t: pct((v.funding ?? NaN) * 100, 4, true), c: (v.funding ?? 0) >= 0 ? C.up : C.down }, pct(ann(v.funding), 1, true),
          v.next_funding ? countdown(v.next_funding - now) : '—', big(v.oi), '$' + big(v.oi_value), '$' + big(v.turnover24), { t: pct(v.chg24, 2, true), c: (v.chg24 ?? 0) >= 0 ? C.up : C.down }, `${num(v.high24, 1)} / ${num(v.low24, 1)}`] };
      });
      const regRows = [1, 4, 12, 24, 48].map(h => {
        const dp = pxCh(h), doi = oiCh(h), r = oiRegime(dp, doi);
        return { cells: [`${h} ${h === 1 ? 'ora' : 'ore'}`, { t: pct(dp, 2, true), c: dp >= 0 ? C.up : C.down }, { t: pct(doi, 2, true), c: doi >= 0 ? C.up : C.down }, { t: r.label, c: r.color, b: true }, { t: r.desc, dim: true, a: 'l' as const }] };
      });
      const ph = el('div', { class: 'pk-ph' });
      w.view.append(
        box('Venue a confronto', dataTable([{ k: 'v', label: 'Venue' }, { k: 'l', label: 'Ultimo', num: true }, { k: 'm', label: 'Mark', num: true }, { k: 'i', label: 'Index', num: true }, { k: 'b', label: 'Basis', num: true },
          { k: 'f', label: 'Funding 8h', num: true }, { k: 'fa', label: 'Annuo', num: true }, { k: 'nf', label: 'Prossimo', num: true }, { k: 'oi', label: 'OI (oz)', num: true }, { k: 'oiv', label: 'OI $', num: true },
          { k: 'v24', label: 'Volume 24h', num: true }, { k: 'c', label: 'Var. 24h', num: true }, { k: 'hl', label: 'Max / min 24h', num: true }], vRows, { sortable: false })),
        grid('minmax(560px,1.15fr) 1.4fr', box('Prezzo e open interest: chi sta entrando', dataTable([{ k: 'w', label: 'Finestra' }, { k: 'p', label: 'Prezzo', num: true }, { k: 'o', label: 'Open interest', num: true }, { k: 'r', label: 'Lettura' }, { k: 'd', label: '' }], regRows, { sortable: false })), box('', ph)));
      const p = new Plot(ph, 'h280'); plots.push(p);
      p.set([{ label: 'OI Binance', color: VEN.binance.color, kind: 'area', pts: (db?.oi || []) as [number, number][] }, { label: 'OI Bybit', color: VEN.bybit.color, kind: 'area', pts: (dy?.oi || []) as [number, number][] },
        { label: 'Oro spot', color: C.g, right: true, width: 1.2, pts: px.map(b => [b.t, b.c]), fmt: v => num(v, 2) }], { title: 'Open interest (once) e prezzo', time: true, yFmt: v => big(v, 0), yFmtR: v => num(v, 0) });
    } else if (tab === 'fund') {
      const fb = ((db?.funding || []) as [number, number][]).map(([t, v]) => [t, v * 100] as [number, number]), fy = ((dy?.funding || []) as [number, number][]).map(([t, v]) => [t, v * 100] as [number, number]);
      const cum = (s: [number, number][]) => { let a = 0; return s.map(([t, v]) => [t, (a += v)] as [number, number]); };
      const a = el('div', { class: 'pk-ph' }), b = el('div', { class: 'pk-ph' });
      const st = (s: [number, number][], name: string) => {
        const last = s[s.length - 1]?.[1], d7 = s.filter(x => x[0] > now - 7 * 86400_000).map(x => x[1]), d30 = s.filter(x => x[0] > now - 30 * 86400_000).map(x => x[1]);
        const m = (xs: number[]) => (xs.length ? xs.reduce((p, q) => p + q, 0) / xs.length : NaN);
        return { cells: [{ t: name, b: true }, { t: pct(last, 4, true), c: (last ?? 0) >= 0 ? C.up : C.down }, pct(m(d7), 4, true), pct(m(d30), 4, true), pct(m(d30) * 3 * 365, 1, true), pct((100 * d30.filter(x => x > 0).length) / Math.max(1, d30.length), 0), pct(Math.max(...d30), 4, true), pct(Math.min(...d30), 4, true), pct(d30.reduce((p, q) => p + q, 0), 3, true)] };
      };
      w.view.append(box('Statistiche del funding (8 ore)', dataTable([{ k: 'v', label: 'Venue' }, { k: 'l', label: 'Ultimo', num: true }, { k: 'm7', label: 'Media 7g', num: true }, { k: 'm30', label: 'Media 30g', num: true }, { k: 'a', label: 'Annuo (30g)', num: true },
        { k: 'p', label: '% positivi', num: true }, { k: 'mx', label: 'Max 30g', num: true }, { k: 'mn', label: 'Min 30g', num: true }, { k: 'c', label: 'Cumulato 30g', num: true }], [st(fb, 'Binance'), st(fy, 'Bybit')], { sortable: false })),
        grid('1fr 1fr', box('', a), box('', b)));
      const p1 = new Plot(a, 'h300'); plots.push(p1);
      p1.set([{ label: 'Binance', color: C.up, neg: C.down, kind: 'bars', pts: fb, fmt: v => pct(v, 4, true) }, { label: 'Bybit', color: 'rgba(43,217,159,.45)', neg: 'rgba(255,92,108,.45)', kind: 'bars', pts: fy, fmt: v => pct(v, 4, true) }],
        { title: 'Funding per periodo (%) — positivo: i long pagano gli short', time: true, yFmt: v => num(v, 4) + '%', zero: true });
      const p2 = new Plot(b, 'h300'); plots.push(p2);
      p2.set([{ label: 'Cumulato Binance', color: VEN.binance.color, pts: cum(fb), fmt: v => pct(v, 3, true) }, { label: 'Cumulato Bybit', color: VEN.bybit.color, pts: cum(fy), fmt: v => pct(v, 3, true) }],
        { title: 'Funding cumulato: costo totale di tenere un long', time: true, yFmt: v => num(v, 2) + '%', zero: true });
    } else if (tab === 'ls') {
      const a = el('div', { class: 'pk-ph' }), b = el('div', { class: 'pk-ph' });
      const lb = (db?.ls || []) as [number, number][], ly = (dy?.ls || []) as [number, number][];
      const srt = [...lb.map(x => x[1])].sort((p, q) => p - q), q = (f: number) => srt[Math.floor((srt.length - 1) * f)];
      w.view.append(grid('1fr 1fr', box('', a), box('', b)));
      const p1 = new Plot(a, 'h340'); plots.push(p1);
      p1.set([{ label: 'Binance', color: VEN.binance.color, pts: lb, fmt: v => num(v, 3) }, { label: 'Bybit', color: VEN.bybit.color, pts: ly, fmt: v => num(v, 3) }],
        { title: 'Conti long ÷ conti short (fascia: 10° – 90° percentile Binance)', time: true, yFmt: v => num(v, 2), hlines: [{ y: 1, label: 'parità' }], bands: srt.length ? [{ lo: q(0.1), hi: q(0.9), color: 'rgba(63,169,245,.06)' }] : [] });
      const p2 = new Plot(b, 'h340'); plots.push(p2);
      p2.set([{ label: '% conti long Binance', color: C.up, kind: 'area', pts: lb.map(([t, r]) => [t, (100 * r) / (1 + r)]), fmt: v => pct(v, 1) },
        { label: 'Oro', color: C.g, right: true, width: 1.1, pts: px.map(b2 => [b2.t, b2.c]), fmt: v => num(v, 2) }],
        { title: 'Quota di conti long e prezzo', time: true, yFmt: v => num(v, 0) + '%', yFmtR: v => num(v, 0), hlines: [{ y: 50, label: '50%' }] });
    } else if (tab === 'taker') {
      const a = el('div', { class: 'pk-ph' }), b = el('div', { class: 'pk-ph' });
      let cum = 0;
      const cd = tkr.map(([t, bb, ss]) => [t, (cum += bb - ss)] as [number, number]);
      w.view.append(grid('1fr 1fr', box('', a), box('', b)));
      const p1 = new Plot(a, 'h340'); plots.push(p1);
      p1.set([{ label: 'Acquisti aggressivi', color: C.up, kind: 'bars', pts: tkr.map(x => [x[0], x[1]]) }, { label: 'Vendite aggressive', color: C.down, kind: 'bars', pts: tkr.map(x => [x[0], -x[2]]) }],
        { title: 'Volume taker su Binance: acquisti sopra, vendite sotto', time: true, yFmt: v => big(v, 0), stacked: true });
      const p2 = new Plot(b, 'h340'); plots.push(p2);
      p2.set([{ label: 'Delta cumulato taker', color: C.a, kind: 'area', pts: cd, fmt: v => bigS(v) }, { label: 'Oro', color: C.g, right: true, width: 1.1, pts: px.map(b2 => [b2.t, b2.c]), fmt: v => num(v, 2) }],
        { title: 'Delta cumulato dei taker contro il prezzo: le divergenze segnalano assorbimento', time: true, yFmt: v => big(v, 0), yFmtR: v => num(v, 0) });
    }
    w.foot.textContent = 'Fonti: API pubbliche di Binance Futures e Bybit (perpetual XAUUSDT, quotati in USDT). Funding: tasso pagato ogni 8 ore. Basis = mark − index. Open interest in once e in dollari.';
  };
  tabBar(w.tabs, [['over', 'Panoramica'], ['fund', 'Funding'], ['ls', 'Long / short'], ['taker', 'Flusso taker']], () => tab, k => { tab = k; draw(); });
  draw();
  const sig = () => JSON.stringify([data.derivTickers()?.t, period, (data.derivs('binance', 'XAUUSDT', period)?.oi || []).length, (data.derivs('bybit', 'XAUUSDT', period)?.oi || []).length, (data.ctxBars('spot:XAUUSD', 300, 600) || []).slice(-1)[0]?.t]);
  const off = onDataChange(sig, draw, data.onData);
  const tmr = setInterval(() => { data.derivTickers(); }, 5000);
  w.onClose(() => { off(); clearInterval(tmr); plots.forEach(p => p.destroy()); });
}
