/* Scheda di analisi intermarket: un asset di base confrontato con i mercati che hanno senso per lui.
   Carica le candele, allinea le serie, applica i modelli di analysis/intermarket e mostra numeri, grafici e sentiment. */
import { api, getJSON } from '../api';
import { align, analyzePair, sentiment, type PeerResult } from '../analysis/intermarket';
import type { SymbolInfo } from '../types';
import { el, fmtNum } from '../util';
import { symIcon } from './symicon';
import { LOCALE } from '../i18n';

export interface ImCtx {
  active: () => SymbolInfo | null;
  futures: boolean;
  watch: () => string[];
  sym: (k: string) => SymbolInfo | undefined;
  open: (k: string) => void;
  onClose?: () => void;
}

// -------------------------------------------------------------- mercati e relazioni
/** Identita' dell'asset indipendente dalla fonte (XAUUSD spot, XAUUSDT perpetual, GC futures -> XAU). */
export function assetId(s: SymbolInfo): string {
  const [src, raw] = s.key.split(':');
  const n = (raw || s.name).toUpperCase();
  if (src === 'fut') {
    const r = ((s as any).root || '').toUpperCase();
    const F: Record<string, string> = { ES: 'SPX', MES: 'SPX', NQ: 'NAS', MNQ: 'NAS', YM: 'DJI', MYM: 'DJI', RTY: 'RUT', M2K: 'RUT', GC: 'XAU', MGC: 'XAU', SI: 'XAG', SIL: 'XAG',
      HG: 'XCU', MHG: 'XCU', PL: 'XPT', PA: 'XPD', CL: 'WTI', MCL: 'WTI', QM: 'WTI', BZ: 'BRENT', NG: 'NG', QG: 'NG', ZN: 'US10Y', ZB: 'US10Y', TN: 'US10Y', ZF: 'US10Y',
      '6E': 'EURUSD', M6E: 'EURUSD', '6B': 'GBPUSD', '6A': 'AUDUSD', M6A: 'AUDUSD', '6J': 'USDJPY', '6C': 'USDCAD', '6S': 'USDCHF', '6N': 'NZDUSD', DX: 'DXY', BTC: 'BTC', MBT: 'BTC', ETH: 'ETH', MET: 'ETH' };
    return F[r] || 'FUT:' + r;
  }
  if (n === 'DXY') return 'DXY';
  if (n === 'US10Y_REAL') return 'REAL10Y';
  if (n === 'US10Y') return 'US10Y';
  if (n === 'US500') return 'SPX';
  if (/^X(AU|AG|PT|PD|CU)/.test(n)) return n.slice(0, 3);
  const IDX: Record<string, string> = { SPX500USD: 'SPX', NAS100USD: 'NAS', US30USD: 'DJI', US2000USD: 'RUT', DE30EUR: 'DAX', DE40EUR: 'DAX', WTICOUSD: 'WTI', BCOUSD: 'BRENT', NATGASUSD: 'NG',
    SPY: 'SPX', QQQ: 'NAS', DIA: 'DJI', IWM: 'RUT', GLD: 'XAU', SLV: 'XAG', USO: 'WTI', UNG: 'NG' };
  if (IDX[n]) return IDX[n];
  if (s.cat === 'perp' || s.cat === 'crypto' || src === 'bperp' || src === 'bspot' || src === 'binance' || src === 'bybit') return n.replace(/(USDT|USDC|BUSD|USD)$/, '');
  if (s.cat === 'fx' || (/^[A-Z]{6}$/.test(n) && src !== 'us')) return n;
  if (src === 'us') return ['TLT', 'GDX'].includes(n) ? n : 'STK:' + n;
  return n;
}

const CAND: Record<string, string[]> = {
  DXY: ['ctx:DXY'], XAU: ['binance:XAUUSDT', 'bperp:XAUUSDT', 'bybit:XAUUSDT', 'spot:XAUUSD', 'mkt:XAUUSD'], XAG: ['mkt:XAGUSD', 'ctx:XAGUSD'], XPT: ['mkt:XPTUSD'], XPD: ['mkt:XPDUSD'], XCU: ['mkt:XCUUSD'],
  SPX: ['mkt:SPX500USD', 'ctx:US500', 'us:SPY'], NAS: ['mkt:NAS100USD', 'us:QQQ'], DJI: ['mkt:US30USD', 'us:DIA'], RUT: ['mkt:US2000USD', 'us:IWM'], DAX: ['mkt:DE30EUR', 'mkt:DE40EUR'],
  WTI: ['mkt:WTICOUSD', 'us:USO'], BRENT: ['mkt:BCOUSD'], NG: ['mkt:NATGASUSD', 'us:UNG'], US10Y: ['ctx:US10Y'], REAL10Y: ['ctx:US10Y_REAL'], TLT: ['us:TLT'], GDX: ['us:GDX'],
  BTC: ['bperp:BTCUSDT', 'bspot:BTCUSDT'], ETH: ['bperp:ETHUSDT', 'bspot:ETHUSDT'], SOL: ['bperp:SOLUSDT', 'bspot:SOLUSDT'],
};
const LABEL: Record<string, string> = { DXY: 'Dollar Index', XAU: 'Oro', XAG: 'Argento', XPT: 'Platino', XPD: 'Palladio', XCU: 'Rame', SPX: 'S&P 500', NAS: 'Nasdaq 100', DJI: 'Dow Jones',
  RUT: 'Russell 2000', DAX: 'DAX', WTI: 'Petrolio WTI', BRENT: 'Brent', NG: 'Gas naturale', US10Y: 'Treasury 10 anni', REAL10Y: 'Rendimento reale 10 anni', TLT: 'Treasury lunghi (TLT)', GDX: 'Minatori d\'oro (GDX)', BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana' };
/** Serie solo giornaliere (FRED): si confrontano solo con il timeframe 1 giorno. */
const DAILY_ONLY = new Set(['US10Y', 'REAL10Y']);

type Rel = [string, string];
const REL: Record<string, Rel[]> = {
  XAU: [['DXY', 'il dollaro: di solito si muove al contrario dell\'oro'], ['XAG', 'metallo gemello, spesso guida le fasi speculative'], ['REAL10Y', 'rendimento reale USA: il costo opportunità di tenere oro'],
    ['USDJPY', 'tassi USA e domanda di rifugio'], ['GDX', 'i minatori spesso anticipano l\'oro'], ['SPX', 'propensione al rischio'], ['XPT', 'altro metallo prezioso']],
  XAG: [['XAU', 'metallo prezioso gemello'], ['XCU', 'domanda industriale'], ['DXY', 'il dollaro'], ['XPT', 'metallo prezioso e industriale']],
  XPT: [['XAU', 'metallo prezioso'], ['XAG', 'metallo prezioso e industriale'], ['XPD', 'metallo del gruppo del platino'], ['XCU', 'ciclo industriale']],
  XPD: [['XPT', 'metallo del gruppo del platino'], ['XAU', 'metallo prezioso'], ['XCU', 'ciclo industriale']],
  XCU: [['AUDUSD', 'valuta di un grande esportatore di materie prime'], ['SPX', 'ciclo economico'], ['XAG', 'metallo industriale'], ['DXY', 'il dollaro']],
  DXY: [['EURUSD', 'euro: 57,6% del paniere del dollaro'], ['USDJPY', 'yen: 13,6% del paniere'], ['GBPUSD', 'sterlina: 11,9% del paniere'], ['XAU', 'riserva alternativa al dollaro'], ['US10Y', 'tassi USA']],
  EURUSD: [['DXY', 'il dollaro dall\'altro lato'], ['GBPUSD', 'valuta europea gemella'], ['USDCHF', 'franco: tende a muoversi al contrario'], ['DAX', 'ciclo europeo']],
  GBPUSD: [['EURUSD', 'valuta europea gemella'], ['DXY', 'il dollaro'], ['EURGBP', 'euro contro sterlina']],
  USDJPY: [['US10Y', 'differenziale dei tassi USA–Giappone'], ['DXY', 'il dollaro'], ['NAS', 'propensione al rischio (carry trade)'], ['XAU', 'domanda di rifugio']],
  AUDUSD: [['NZDUSD', 'valuta gemella'], ['XCU', 'materie prime esportate'], ['DXY', 'il dollaro'], ['SPX', 'propensione al rischio']],
  NZDUSD: [['AUDUSD', 'valuta gemella'], ['DXY', 'il dollaro'], ['SPX', 'propensione al rischio']],
  USDCAD: [['WTI', 'petrolio: il Canada esporta greggio'], ['DXY', 'il dollaro'], ['SPX', 'propensione al rischio']],
  USDCHF: [['EURUSD', 'tende a muoversi al contrario'], ['DXY', 'il dollaro'], ['XAU', 'entrambi beni rifugio']],
  SPX: [['NAS', 'tecnologici'], ['RUT', 'small cap'], ['DJI', 'blue chip'], ['US10Y', 'tassi'], ['DXY', 'il dollaro'], ['BTC', 'asset di rischio']],
  NAS: [['SPX', 'mercato azionario USA'], ['RUT', 'small cap'], ['US10Y', 'tassi: pesano sulle valutazioni'], ['BTC', 'asset di rischio']],
  DJI: [['SPX', 'mercato azionario USA'], ['NAS', 'tecnologici'], ['RUT', 'small cap']],
  RUT: [['SPX', 'mercato azionario USA'], ['NAS', 'tecnologici'], ['US10Y', 'tassi']],
  DAX: [['SPX', 'mercato azionario USA'], ['EURUSD', 'euro']],
  WTI: [['BRENT', 'petrolio di riferimento europeo'], ['USDCAD', 'valuta legata al petrolio'], ['NG', 'energia'], ['SPX', 'ciclo economico'], ['DXY', 'il dollaro']],
  BRENT: [['WTI', 'petrolio USA'], ['USDCAD', 'valuta legata al petrolio'], ['DXY', 'il dollaro']],
  NG: [['WTI', 'energia'], ['BRENT', 'energia']],
  BTC: [['ETH', 'seconda crypto per capitalizzazione'], ['SOL', 'crypto ad alto beta'], ['NAS', 'asset di rischio'], ['DXY', 'il dollaro'], ['XAU', 'riserva di valore alternativa']],
  ETH: [['BTC', 'guida il mercato crypto'], ['SOL', 'piattaforma concorrente'], ['NAS', 'asset di rischio']],
  US10Y: [['DXY', 'il dollaro'], ['XAU', 'oro'], ['SPX', 'azioni'], ['USDJPY', 'differenziale dei tassi']],
  REAL10Y: [['XAU', 'oro'], ['DXY', 'il dollaro'], ['NAS', 'azioni di crescita']],
};
const MEGA = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA'];
const MAJ = ['EUR', 'GBP', 'AUD', 'NZD', 'CAD', 'CHF', 'JPY'];

function relatedFor(id: string): Rel[] {
  if (REL[id]) return REL[id];
  if (/^[A-Z]{6}$/.test(id)) {            // altri cambi: il dollaro e le coppie con le stesse valute
    const out: Rel[] = [['DXY', 'il dollaro']];
    for (const c of [id.slice(0, 3), id.slice(3)]) if (c !== 'USD') {
      const p = MAJ.includes(c) ? (['EUR', 'GBP', 'AUD', 'NZD'].includes(c) ? c + 'USD' : 'USD' + c) : '';
      if (p && p !== id) out.push([p, `${c} contro dollaro`]);
    }
    return out;
  }
  if (id.startsWith('STK:')) {
    const t = id.slice(4);
    return [['NAS', 'indice dei tecnologici'], ['SPX', 'mercato azionario USA'], ...MEGA.filter(x => x !== t).slice(0, 3).map(x => [`STK:${x}`, 'grande capitalizzazione USA'] as Rel)];
  }
  if (!id.includes(':')) return [['BTC', 'guida il mercato crypto'], ['ETH', 'seconda crypto per capitalizzazione'], ['NAS', 'asset di rischio']];
  return [['DXY', 'il dollaro'], ['SPX', 'azioni USA'], ['XAU', 'oro']];
}
function candidates(id: string): string[] {
  if (CAND[id]) return CAND[id];
  if (id.startsWith('STK:')) return ['us:' + id.slice(4)];
  if (/^[A-Z]{6}$/.test(id)) return ['mkt:' + id, 'ctx:' + id];
  return ['bperp:' + id + 'USDT', 'bspot:' + id + 'USDT'];
}

export interface Peer { id: string; key: string; name: string; why: string; daily: boolean; }
const symCache = new Map<string, SymbolInfo | null>();
async function resolve(k: string, ctx: ImCtx): Promise<SymbolInfo | null> {
  const s = ctx.sym(k); if (s) return s;
  if (!symCache.has(k)) symCache.set(k, await api.symbol(k).catch(() => null));
  return symCache.get(k)!;
}
/** Mercati consigliati per l'asset: solo quelli con una relazione economica sensata e disponibili con le fonti collegate. */
export async function suggestPeers(base: SymbolInfo, ctx: ImCtx): Promise<Peer[]> {
  const id = assetId(base), out: Peer[] = [];
  const watchFut = ctx.futures ? ctx.watch().map(k => ctx.sym(k)).filter(Boolean) as SymbolInfo[] : [];
  for (const [pid, why] of relatedFor(id)) {
    if (pid === id) continue;
    let key: string | null = null;
    const fut = watchFut.find(s => assetId(s) === pid);          // in Kairos Futures prima i contratti della watchlist
    if (fut) key = fut.key;
    else for (const k of candidates(pid)) { if (await resolve(k, ctx)) { key = k; break; } }
    if (!key || key === base.key) continue;
    const s = ctx.sym(key) || symCache.get(key);
    out.push({ id: pid, key, name: LABEL[pid] ? `${LABEL[pid]}` : (s?.name || pid), why, daily: DAILY_ONLY.has(pid) });
  }
  return out;
}

// -------------------------------------------------------------- grafici
const COLS = ['#5aa9ff', '#f5a524', '#b48cff', '#3fd0c9', '#ff7a9c', '#9bd35a'];
function css(v: string, d: string) { return getComputedStyle(document.body).getPropertyValue(v).trim() || d; }
interface Line { name: string; color: string; v: number[]; width?: number; }
function lineChart(cv: HTMLCanvasElement, t: number[], lines: Line[], o: { zero?: boolean; bands?: number[]; fmt?: (x: number) => string; min?: number; max?: number; connect?: boolean } = {}) {
  const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d')!; g.scale(dpr, dpr);
  const text3 = css('--text-3', '#6b7380'), border = css('--border', '#1c2028');
  g.clearRect(0, 0, W, H);
  const L = 6, R = 54, T = 8, B = 18, pw = W - L - R, ph = H - T - B;
  let lo = o.min ?? Infinity, hi = o.max ?? -Infinity;
  if (o.min === undefined || o.max === undefined) for (const l of lines) for (const x of l.v) if (x === x) { if (o.min === undefined && x < lo) lo = x; if (o.max === undefined && x > hi) hi = x; }
  if (o.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
  const pad = (hi - lo) * 0.06; if (o.min === undefined) lo -= pad; if (o.max === undefined) hi += pad;
  const n = t.length, X = (i: number) => L + (n > 1 ? (i / (n - 1)) * pw : pw / 2), Y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * ph;
  g.font = '10px "JetBrains Mono", monospace'; g.fillStyle = text3; g.textBaseline = 'middle'; g.textAlign = 'left';
  const fmt = o.fmt || ((x: number) => fmtNum(x, 2));
  for (let k = 0; k <= 4; k++) {
    const v = lo + ((hi - lo) * k) / 4, y = Math.round(Y(v)) + 0.5;
    g.strokeStyle = border; g.lineWidth = 1; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke();
    g.fillText(fmt(v), L + pw + 6, y);
  }
  for (const b of o.bands || []) { const y = Math.round(Y(b)) + 0.5; g.setLineDash([3, 3]); g.strokeStyle = text3; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.setLineDash([]); }
  if (o.zero) { const y = Math.round(Y(0)) + 0.5; g.strokeStyle = text3; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); }
  // date sull'asse
  g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  const span = (t[n - 1] - t[0]) || 1, daily = span / Math.max(1, n) >= 86400_000 * 0.9;
  for (let k = 0; k < 5 && n > 1; k++) {
    const i = Math.round(((n - 1) * k) / 4), d = new Date(t[i]);
    const s = daily || span > 20 * 86400_000 ? d.toLocaleDateString(LOCALE, { day: '2-digit', month: 'short' }) : d.toLocaleString(LOCALE, { day: '2-digit', hour: '2-digit', minute: '2-digit' });
    g.fillText(s, Math.min(L + pw - 30, Math.max(L + 30, X(i))), H - 4);
  }
  for (const l of lines) {
    g.strokeStyle = l.color; g.lineWidth = l.width || 1.4; g.beginPath(); let on = false;
    // connect: la linea passa sopra le ore in cui quel mercato e' chiuso (weekend del forex) invece di spezzarsi
    l.v.forEach((v, i) => { if (!(v === v)) { if (!o.connect) on = false; return; } if (!on) { g.moveTo(X(i), Y(v)); on = true; } else g.lineTo(X(i), Y(v)); });
    g.stroke();
    const last = [...l.v].reverse().find(v => v === v);
    if (last !== undefined) { g.fillStyle = l.color; g.fillRect(L + pw + 1, Y(last) - 1, 4, 2); }
  }
}

// -------------------------------------------------------------- scheda
const TFS: [number, string][] = [[900, '15m'], [3600, '1h'], [14400, '4h'], [86400, '1D']];
const NS = [250, 500, 1000];
let overlay: HTMLElement | null = null;

export function intermarketOpen() { return !!overlay; }
export function closeIntermarket() { overlay?.remove(); overlay = null; }

export function openIntermarket(ctx: ImCtx, startKey?: string) {
  if (overlay) { closeIntermarket(); ctx.onClose?.(); return; }
  let tf = +(localStorage.getItem('kairos.im.tf') || 3600), nb = +(localStorage.getItem('kairos.im.n') || 500);
  let base: SymbolInfo | null = (startKey && ctx.sym(startKey)) || ctx.active();
  let peers: Peer[] = [], on = new Set<string>(), extra: Peer[] = [], results = new Map<string, PeerResult>(), focus = '';
  let loading = false, err = '', seq = 0, series: { t: number[]; c: number[] } | null = null, peerSeries = new Map<string, { t: number[]; c: number[] }>();

  const root = el('div', { class: 'im' });
  const tb = document.querySelector('.topbar') as HTMLElement | null;
  root.style.top = (tb ? tb.getBoundingClientRect().bottom : 0) + 'px';
  overlay = root;
  document.body.append(root);
  const close = () => { closeIntermarket(); ctx.onClose?.(); };
  root.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

  const all = () => [...peers, ...extra];
  const pick = async () => {
    if (!base) return;
    const id = assetId(base);
    peers = await suggestPeers(base, ctx);
    extra = [];
    const usable = peers.filter(p => !p.daily || tf === 86400);
    on = new Set(usable.slice(0, 3).map(p => p.key));
    focus = usable[0]?.key || '';
    void id;
    await run();
  };

  const run = async () => {
    if (!base) return;
    const my = ++seq; loading = true; err = ''; draw();
    const keys = all().filter(p => on.has(p.key)).map(p => p.key);
    try {
      const bucket = (t: number) => Math.floor(t / (tf * 1000)) * tf * 1000;
      const load = async (k: string) => { const b = await api.bars(k, tf, nb + 1); return { t: b.map(x => bucket(x.t)), c: b.map(x => x.c) }; };
      const [bs, ...ps] = await Promise.all([load(base.key), ...keys.map(k => load(k).catch(() => ({ t: [], c: [] })))]);
      if (my !== seq) return;
      series = bs; peerSeries = new Map(keys.map((k, i) => [k, ps[i]]));
      results = new Map();
      for (const k of keys) {
        const a = align([bs, peerSeries.get(k)!]);
        if (a.t.length < 40) continue;
        const p = all().find(x => x.key === k)!;
        results.set(k, { ...analyzePair(a.c[0], a.c[1], { baseName: base.name, peerName: p.name }), t: a.t } as any);
      }
      if (!results.has(focus)) focus = [...results.keys()][0] || '';
    } catch (e: any) { err = String(e?.message || e); }
    loading = false; draw();
  };

  // ricerca di un mercato da aggiungere al confronto
  const addBox = () => {
    const inp = el('input', { class: 'im-in', placeholder: 'Aggiungi un mercato…', spellcheck: 'false' }) as HTMLInputElement;
    const list = el('div', { class: 'im-res hidden' });
    let tmr: any;
    inp.oninput = () => {
      clearTimeout(tmr);
      const q = inp.value.trim(); if (!q) { list.classList.add('hidden'); return; }
      tmr = setTimeout(async () => {
        const r = await getJSON<any>(`/api/catalog?q=${encodeURIComponent(q)}&limit=12`).catch(() => null);
        const items: any[] = (r?.items || r || []).filter((x: any) => x.live !== false).slice(0, 10);
        list.replaceChildren(...items.map(it => el('div', { class: 'im-r', onclick: async () => {
          const s = await resolve(it.key, ctx); if (!s) return;
          if (!all().some(p => p.key === it.key) && it.key !== base?.key) extra.push({ id: assetId(s), key: it.key, name: s.name, why: 'aggiunto da te', daily: false });
          on.add(it.key); inp.value = ''; list.classList.add('hidden'); run();
        } }, el('b', {}, it.sym), el('span', {}, it.name), el('span', { class: 'muted' }, it.venue || ''))));
        list.classList.toggle('hidden', !items.length);
      }, 150);
    };
    return el('div', { class: 'im-add' }, inp, list);
  };

  const baseBox = () => {
    const inp = el('input', { class: 'im-in base', placeholder: base ? base.name : 'Asset di base…', spellcheck: 'false', title: 'Cambia l\'asset di base' }) as HTMLInputElement;
    const list = el('div', { class: 'im-res hidden' });
    let tmr: any;
    inp.oninput = () => {
      clearTimeout(tmr);
      const q = inp.value.trim(); if (!q) { list.classList.add('hidden'); return; }
      tmr = setTimeout(async () => {
        const r = await getJSON<any>(`/api/catalog?q=${encodeURIComponent(q)}&limit=12`).catch(() => null);
        const items: any[] = (r?.items || r || []).filter((x: any) => x.live !== false).slice(0, 10);
        list.replaceChildren(...items.map(it => el('div', { class: 'im-r', onclick: async () => {
          const s = await resolve(it.key, ctx); if (!s) return;
          base = s; list.classList.add('hidden'); pick();
        } }, el('b', {}, it.sym), el('span', {}, it.name), el('span', { class: 'muted' }, it.venue || ''))));
        list.classList.toggle('hidden', !items.length);
      }, 150);
    };
    return el('div', { class: 'im-add' }, inp, list);
  };

  const f2 = (x: number, d = 2) => (x === x ? fmtNum(x, d) : '—');
  const draw = () => {
    const head = el('div', { class: 'im-h' },
      el('span', { class: 'im-title' }, 'Intermarket'),
      base?.icon ? el('span', { class: 'wl-ico', html: symIcon(base.icon, 18) }) : null,
      el('span', { class: 'im-base' }, base ? base.name : '—'), baseBox(),
      el('div', { class: 'hm-seg' }, ...TFS.map(([v, l]) => el('button', { class: v === tf ? 'on' : '', onclick: () => { tf = v; localStorage.setItem('kairos.im.tf', String(v)); if (v !== 86400) for (const p of all()) if (p.daily) on.delete(p.key); run(); } }, l))),
      el('div', { class: 'hm-seg' }, ...NS.map(v => el('button', { class: v === nb ? 'on' : '', onclick: () => { nb = v; localStorage.setItem('kairos.im.n', String(v)); run(); } }, `${v} barre`))),
      el('span', { class: 'flex1' }),
      loading ? el('span', { class: 'muted' }, 'Calcolo…') : null,
      el('button', { class: 'hm-ic', onclick: () => run() }, 'Aggiorna'),
      el('button', { class: 'hm-ic', title: 'Chiudi (Esc)', onclick: close }, 'Chiudi'));
    const chips = el('div', { class: 'im-peers' }, el('span', { class: 'lbl' }, base ? `Consigliati per ${base.name}` : 'Mercati'),
      ...all().map((p, i) => {
        const dis = p.daily && tf !== 86400;
        return el('button', { class: 'im-chip' + (on.has(p.key) ? ' on' : '') + (dis ? ' dis' : ''), style: `--c:${COLS[i % COLS.length]}`,
          title: dis ? `${p.why} · serie giornaliera: scegli il timeframe 1D` : p.why,
          onclick: () => { if (dis) return; on.has(p.key) ? on.delete(p.key) : on.add(p.key); run(); } },
          el('span', { class: 'dot' }), p.name, el('span', { class: 'why' }, p.why));
      }), addBox());

    if (!base) { root.replaceChildren(head, el('div', { class: 'im-empty' }, 'Scegli un asset di base.')); return; }
    const res = all().filter(p => results.has(p.key)).map(p => ({ p, r: results.get(p.key)!, col: COLS[all().indexOf(p) % COLS.length] }));
    const snt = sentiment(res.map(x => x.r));
    const sigs = res.flatMap(x => x.r.signals.map(s => ({ ...s, peer: x.p.name, col: x.col }))).sort((a, b) => b.w * Math.abs(b.s) - a.w * Math.abs(a.s)).slice(0, 8);
    const pos = (snt.score + 100) / 2;
    const sentBox = el('div', { class: 'im-card im-sent' },
      el('div', { class: 'im-k' }, 'Sentiment intermarket'),
      el('div', { class: 'im-score ' + (snt.score > 11 ? 'up' : snt.score < -11 ? 'down' : '') }, `${snt.score > 0 ? '+' : ''}${snt.score}`, el('span', {}, snt.label)),
      el('div', { class: 'im-gauge' }, el('div', { class: 'mid' }), el('div', { class: 'nd', style: `left:${pos}%` })),
      el('div', { class: 'im-gl' }, el('span', {}, 'Ribassista'), el('span', {}, 'Neutro'), el('span', {}, 'Rialzista')),
      el('div', { class: 'im-meta' }, `Solidità delle prove ${snt.conf}% · ${res.length} ${res.length === 1 ? 'mercato' : 'mercati'} · ${res[0]?.r.n ?? 0} barre`),
      el('div', { class: 'im-sigs' }, ...(sigs.length ? sigs.map(s => el('div', { class: 'im-sig' },
        el('span', { class: 'arr ' + (s.s > 0.15 ? 'up' : s.s < -0.15 ? 'down' : '') }, s.s > 0.15 ? '▲' : s.s < -0.15 ? '▼' : '•'),
        el('span', { class: 'tg', style: `--c:${s.col}` }, s.name), el('span', {}, s.text))) : [el('div', { class: 'muted' }, loading ? 'Calcolo…' : 'Nessun segnale: scegli almeno un mercato.')])));

    const perf = el('canvas', { class: 'im-cv' }) as HTMLCanvasElement;
    const corr = el('canvas', { class: 'im-cv sm' }) as HTMLCanvasElement;
    const spread = el('canvas', { class: 'im-cv sm' }) as HTMLCanvasElement;
    const legend = (items: { name: string; color: string }[]) => el('div', { class: 'im-leg' }, ...items.map(x => el('span', {}, el('i', { style: `background:${x.color}` }), x.name)));
    const fr = results.get(focus) as any, fp = all().find(p => p.key === focus);

    const th = (t: string, tip: string, cls = 'r') => el('span', { class: cls, title: tip }, t);
    const table = el('div', { class: 'im-tab' },
      el('div', { class: 'im-tr hd' }, th('Mercato', '', ''), th('ρ', 'Correlazione di Pearson dei rendimenti su tutto il campione'), th('ρ recente', 'Correlazione sulle ultime 50 barre: se si allontana da ρ la relazione sta cambiando'),
        th('Spearman', 'Correlazione sui ranghi: robusta ai movimenti estremi'), th('β', 'Sensibilità: di quanto si muove la base per 1% del mercato'), th('R²', 'Quota dei movimenti della base spiegata dal mercato'),
        th('Anticipo', 'Ritardo con la correlazione più alta: + il mercato anticipa la base, − la segue'), th('Granger p', 'p-value della causalità di Granger: sotto 0,05 i ritardi del mercato aiutano a prevedere la base'),
        th('Cointegr.', 'Test di Engle-Granger sui log-prezzi: la coppia torna verso un equilibrio di lungo periodo?'), th('Dimezz.', 'Barre in cui si dimezza la distanza dall\'equilibrio'),
        th('Spread z', 'Distanza attuale dall\'equilibrio, in deviazioni standard'), th('Diverg.', 'Rendimento recente della base non spiegato dal mercato, in σ')),
      ...res.map(({ p, r, col }) => el('div', { class: 'im-tr' + (p.key === focus ? ' cur' : ''), onclick: () => { focus = p.key; draw(); }, ondblclick: () => ctx.open(p.key), title: `${p.why} · doppio clic per aprire il grafico` },
        el('span', { class: 'nm' }, el('i', { style: `background:${col}` }), p.name),
        el('span', { class: 'r ' + (r.rho >= 0 ? 'up' : 'down') }, f2(r.rho)), el('span', { class: 'r' + (Math.abs(r.rhoRecent - r.rho) > 0.35 ? ' warn' : '') }, f2(r.rhoRecent)),
        el('span', { class: 'r' }, f2(r.spear)), el('span', { class: 'r' }, f2(r.beta)), el('span', { class: 'r' }, f2(r.r2 * 100, 0) + '%'),
        el('span', { class: 'r' }, r.lag ? `${r.lag > 0 ? '+' : ''}${r.lag} (${f2(r.lagR)})` : '0'), el('span', { class: 'r' + (r.grangerP < 0.05 ? ' strong' : '') }, f2(r.grangerP, 3)),
        el('span', { class: 'r' + (r.coint.w >= 0.75 ? ' strong' : '') }, `${f2(r.adfT, 1)} ${r.coint.p}`), el('span', { class: 'r' }, r.halfLife === r.halfLife ? (r.halfLife < 1 ? '< 1' : String(Math.round(r.halfLife))) : '—'),
        el('span', { class: 'r ' + (Math.abs(r.z) >= 2 ? (r.z > 0 ? 'down' : 'up') : '') }, f2(r.z, 1)), el('span', { class: 'r ' + (Math.abs(r.div) >= 1 ? (r.div > 0 ? 'down' : 'up') : '') }, f2(r.div, 1)))),
      !res.length && !loading ? el('div', { class: 'im-tr muted' }, err ? 'Errore: ' + err : 'Dati insufficienti per i mercati scelti a questo timeframe.') : null);

    root.replaceChildren(head, chips, el('div', { class: 'im-body' },
      el('div', { class: 'im-a a-sent' }, sentBox),
      el('div', { class: 'im-a a-perf im-card' }, el('div', { class: 'im-k' }, 'Andamento relativo (base 100)'), legend([{ name: base.name, color: css('--text', '#e8ecf2') }, ...res.map(x => ({ name: x.p.name, color: x.col }))]), perf),
      el('div', { class: 'im-a a-tab im-card' }, el('div', { class: 'im-k' }, 'Modelli per mercato', el('span', { class: 'muted' }, ' · passa sui titoli per la spiegazione · clic su una riga per lo spread, doppio clic per aprire il mercato')), table),
      el('div', { class: 'im-a a-corr im-card' }, el('div', { class: 'im-k' }, 'Correlazione mobile dei rendimenti'), corr),
      el('div', { class: 'im-a a-spr im-card' }, el('div', { class: 'im-k' }, fp ? `Spread ${base.name} / ${fp.name} (z-score)` : 'Spread (z-score)'), spread),
      el('div', { class: 'im-foot muted' }, 'Rendimenti logaritmici su candele chiuse allineate per orario. Sentiment = media pesata dei segnali (divergenza, valore relativo con cointegrazione, anticipo con Granger, trend collegato), ridotta quando le relazioni sono deboli. È una lettura statistica del passato, non una previsione certa né un consiglio di investimento.')));

    requestAnimationFrame(() => {
      if (series && series.t.length) {
        const t = series.t, lines: Line[] = [{ name: base!.name, color: css('--text', '#e8ecf2'), v: series.c.map(c => (c / series!.c[0]) * 100), width: 1.8 }];
        for (const x of res) {
          const ps = peerSeries.get(x.p.key)!, m = new Map(ps.t.map((tt, i) => [tt, ps.c[i]]));
          let b0 = NaN; const v = t.map(tt => { const c = m.get(tt); if (c === undefined) return NaN; if (!(b0 === b0)) b0 = c; return (c / b0) * 100; });
          lines.push({ name: x.p.name, color: x.col, v });
        }
        lineChart(perf, t, lines, { fmt: x => fmtNum(x, 1), connect: true });
      }
      if (res.length && series) {
        // ogni coppia ha i suoi istanti comuni: riporto la correlazione mobile sul tempo della base
        const t = series.t;
        lineChart(corr, t, res.map(x => {
          const tt = ((x.r as any).t as number[]).slice(1), m = new Map(tt.map((v, i) => [v, x.r.rollCorr[i]]));
          return { name: x.p.name, color: x.col, v: t.map(v => m.get(v) ?? NaN) };
        }), { min: -1, max: 1, zero: true, bands: [-0.5, 0.5], connect: true });
      }
      if (fr) lineChart(spread, fr.t, [{ name: 'z', color: COLS[all().indexOf(fp!) % COLS.length], v: fr.spreadZ }], { zero: true, bands: [-2, 2], fmt: x => fmtNum(x, 1) });
    });
  };
  draw();
  root.tabIndex = -1; root.focus();
  pick();
}
