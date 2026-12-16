/* Analisi direzionale delle notizie macro.

   Prima dell'uscita: confronta il consenso con il dato precedente e prepara i due scenari (sopra o sotto le
   attese) con la direzione per il simbolo del grafico. Dopo l'uscita: misura la sorpresa del dato effettivo
   rispetto al consenso, la pesa per evento, somma gli eventi usciti insieme (es. NFP + disoccupazione + salari)
   e la confronta con la reazione reale del prezzo nei minuti successivi. */
import type { Bar } from '../types';

export interface NewsEv { t: number; title: string; country: string; impact: string; forecast: string; previous: string; actual?: string; actual_src?: string }

type Kind = 'infl' | 'labor' | 'growth' | 'rate' | 'sent' | 'housing' | 'trade' | 'other';
interface Rule { re: RegExp; kind: Kind; up: 1 | -1; w: number; scale: number; name?: string }

/* up = +1 se un valore piu' alto rafforza la valuta (dato forte o falco), -1 se la indebolisce.
   scale = sorpresa "tipica" nell'unita' del dato: 1 scala = sorpresa normale, 3 = sorpresa molto forte. */
const RULES: Rule[] = [
  { re: /federal funds rate|official bank rate|main refinancing rate|cash rate|policy rate|interest rate decision|overnight rate|deposit facility/i, kind: 'rate', up: 1, w: 3, scale: 0.15 },
  { re: /core (cpi|pce|hicp)/i, kind: 'infl', up: 1, w: 3, scale: 0.1 },
  { re: /\bcpi\b|consumer price|hicp|inflation rate/i, kind: 'infl', up: 1, w: 2.6, scale: 0.1 },
  { re: /pce price/i, kind: 'infl', up: 1, w: 2.4, scale: 0.1 },
  { re: /core ppi|\bppi\b|producer price/i, kind: 'infl', up: 1, w: 1.4, scale: 0.15 },
  { re: /inflation expectations/i, kind: 'infl', up: 1, w: 1.2, scale: 0.15 },
  { re: /average hourly earnings|wage|employment cost|labor cost/i, kind: 'infl', up: 1, w: 1.8, scale: 0.1 },
  { re: /adp non-farm/i, kind: 'labor', up: 1, w: 1.2, scale: 40e3 },
  { re: /non-farm employment change|nonfarm payrolls|employment change/i, kind: 'labor', up: 1, w: 3, scale: 50e3 },
  { re: /unemployment claims|jobless claims|initial claims|claimant count/i, kind: 'labor', up: -1, w: 1.2, scale: 12e3 },
  { re: /unemployment rate/i, kind: 'labor', up: -1, w: 2.2, scale: 0.1 },
  { re: /jolts|job openings/i, kind: 'labor', up: 1, w: 1.4, scale: 250e3 },
  { re: /gdp/i, kind: 'growth', up: 1, w: 2, scale: 0.4 },
  { re: /core retail sales|retail sales/i, kind: 'growth', up: 1, w: 1.8, scale: 0.4 },
  { re: /ism (manufacturing|services)|pmi/i, kind: 'growth', up: 1, w: 1.6, scale: 1.2 },
  { re: /empire state|philly fed|richmond|chicago pmi/i, kind: 'growth', up: 1, w: 0.8, scale: 6 },
  { re: /durable goods|factory orders|industrial production/i, kind: 'growth', up: 1, w: 0.9, scale: 0.8 },
  { re: /consumer confidence|consumer sentiment|uom|zew|ifo|gfk/i, kind: 'sent', up: 1, w: 0.9, scale: 2.5 },
  { re: /housing starts|building permits|new home sales|existing home sales|pending home/i, kind: 'housing', up: 1, w: 0.5, scale: 50e3 },
  { re: /trade balance|current account/i, kind: 'trade', up: 1, w: 0.4, scale: 4e9 },
];
const SKIP = /inventories|speaks|speech|testimony|minutes|statement|press conference|bank holiday|auction|beige book|treasury currency|summary of economic|monetary policy report|outlook/i;

export function ruleFor(title: string): Rule | null {
  if (SKIP.test(title)) return null;
  return RULES.find(r => r.re.test(title)) || null;
}

/** "0.3%", "175K", "-1.2M", "51.4", "4.25%", "<0.1%" -> numero (K, M, B, T moltiplicati). */
export function parseVal(s?: string): number | null {
  if (!s) return null;
  const m = s.replace(/,/g, '').match(/-?\d+(\.\d+)?/); if (!m) return null;
  let v = parseFloat(m[0]);
  if (/\d\s*K\b/i.test(s)) v *= 1e3; else if (/\d\s*M\b/i.test(s)) v *= 1e6; else if (/\d\s*B\b/i.test(s)) v *= 1e9; else if (/\d\s*T\b/i.test(s)) v *= 1e12;
  return v;
}

/** Quanto il simbolo si muove nella stessa direzione della valuta che rafforza (es. oro contro un USD forte = -1). */
export function symFactor(sym: string, cur: string, kind: Kind): number {
  const s = sym.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const usdK = (kind === 'infl' || kind === 'rate') ? 1.15 : 1;
  // metalli e oro tokenizzato / ETF sull'oro
  if (/^(XAU|XAG|XPT|XPD|PAXG|XAUT|GLD|IAU|SLV|GDX|GDXJ|NEM)/.test(s)) {
    if (cur === 'USD') return -1 * usdK;
    if (cur === 'CNY') return kind === 'growth' ? 0.35 : 0.15;
    if (['EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD'].includes(cur)) return cur === 'EUR' ? 0.35 : 0.2;
    return 0;
  }
  if (/^(DXY|USDX|UUP)/.test(s)) return cur === 'USD' ? 1 : cur === 'EUR' ? -0.57 : cur === 'JPY' ? -0.14 : cur === 'GBP' ? -0.12 : -0.05;
  // coppie di valute (anche CFD tipo EURUSD, EUR_USD, EURUSDT esclusi)
  const fx = s.match(/^([A-Z]{3})([A-Z]{3})$/);
  if (fx && !/USDT$|USDC$/.test(s)) { if (fx[1] === cur) return 1; if (fx[2] === cur) return -1; return 0; }
  // indici azionari e azioni USA: crescita buona = su, inflazione e tassi alti = giu'
  if (/^(US500|SPX|SPX500|US30|DJI|NAS100|NDX|US2000|SPY|QQQ|DIA|IWM|DE40|DE30|UK100|JP225|EU50)/.test(s) || /^[A-Z]{1,5}$/.test(s)) {
    if (cur !== 'USD') return 0.15;
    return kind === 'infl' || kind === 'rate' ? -1 : kind === 'growth' || kind === 'labor' || kind === 'sent' ? 0.45 : 0.2;
  }
  // crypto: attivo di rischio quotato in dollari
  if (/(USDT|USDC|BTC|ETH|FDUSD)$/.test(s) || /^(BTC|ETH|SOL|BNB|XRP|DOGE)/.test(s)) {
    if (cur !== 'USD') return 0.1;
    return kind === 'infl' || kind === 'rate' ? -0.9 : -0.5;
  }
  // tassi USA: dato forte = rendimenti su
  if (/US10Y|US02Y|TNX|TLT/.test(s)) return cur === 'USD' ? (s.includes('TLT') ? -1 : 1) : 0;
  return cur === 'USD' ? -0.6 : 0;
}

export interface Analysis {
  ev: NewsEv; rule: Rule | null; f: number | null; p: number | null; a: number | null;
  phase: 'attesa' | 'uscito' | 'senza-dato';
  // prima dell'uscita
  expDir: number;            // il consenso indica un dato piu' forte (+) o piu' debole (-) del precedente, gia' per il simbolo
  ifAbove: number; ifBelow: number; // direzione del simbolo se esce sopra o sotto le attese
  // dopo l'uscita
  surprise: number;          // in scale tipiche (positiva = dato piu' alto del previsto)
  score: number;             // per il simbolo: >0 long, <0 short (forza in scale, gia' pesata)
}

export function analyze(ev: NewsEv, sym: string): Analysis {
  const rule = ruleFor(ev.title);
  const f = parseVal(ev.forecast), p = parseVal(ev.previous), a = parseVal(ev.actual);
  const out: Analysis = { ev, rule, f, p, a, phase: ev.t > Date.now() ? 'attesa' : a !== null ? 'uscito' : 'senza-dato', expDir: 0, ifAbove: 0, ifBelow: 0, surprise: 0, score: 0 };
  if (!rule) return out;
  const k = symFactor(sym, ev.country, rule.kind) * rule.up;
  out.ifAbove = Math.sign(k); out.ifBelow = -Math.sign(k);
  if (f !== null && p !== null && f !== p) out.expDir = Math.sign(f - p) * Math.sign(k) * Math.min(1, Math.abs(f - p) / rule.scale);
  if (a !== null) {
    const ref = f ?? p;
    if (ref !== null) {
      out.surprise = Math.max(-4, Math.min(4, (a - ref) / rule.scale));
      out.score = out.surprise * k * rule.w;
    }
  }
  return out;
}

export interface Verdict {
  t: number; events: Analysis[]; score: number; dir: number; strength: 'debole' | 'moderato' | 'forte' | 'in linea';
  reaction: number | null; reactionAtr: number | null; confirmed: boolean | null; finalDir: number; text: string;
}

/** Eventi usciti insieme (entro 5 minuti) sommati, confrontati con la reazione del prezzo dopo minutes minuti. */
export function verdicts(list: Analysis[], bars: Bar[], minutes: number): Verdict[] {
  const done = list.filter(x => x.ev.t <= Date.now() && x.rule).sort((a, b) => a.ev.t - b.ev.t);
  const groups: Analysis[][] = [];
  for (const x of done) { const g = groups[groups.length - 1]; if (g && x.ev.t - g[0].ev.t <= 5 * 60_000 && x.ev.country === g[0].ev.country) g.push(x); else groups.push([x]); }
  const atr = atrOf(bars);
  return groups.map(g => {
    const t = g[0].ev.t, score = g.reduce((s, x) => s + x.score, 0);
    const abs = Math.abs(score);
    const strength = !g.some(x => x.a !== null) ? 'in linea' : abs < 0.6 ? 'in linea' : abs < 2 ? 'debole' : abs < 4.5 ? 'moderato' : 'forte';
    const dir = strength === 'in linea' ? 0 : Math.sign(score);
    // reazione del prezzo: dall'apertura della barra dell'uscita al prezzo dopo minutes minuti (o all'ultimo)
    let reaction: number | null = null;
    const i0 = bars.findIndex(b => b.t + 1 >= t - 30_000);
    if (i0 >= 0 && bars[i0].t <= t + 60_000) {
      const tEnd = t + minutes * 60_000;
      let j = i0; while (j + 1 < bars.length && bars[j + 1].t <= tEnd) j++;
      if (bars[j].t > t || Date.now() > t + 60_000) reaction = bars[j].c - bars[i0].o;
    }
    const reactionAtr = reaction !== null && atr > 0 ? reaction / atr : null;
    const priceDir = reactionAtr !== null && Math.abs(reactionAtr) >= 0.6 ? Math.sign(reactionAtr) : 0;
    const confirmed = dir && priceDir ? dir === priceDir : null;
    // se il dato manca o il mercato va con forza contro il dato, conta il prezzo
    const finalDir = dir === 0 ? priceDir : confirmed === false && Math.abs(reactionAtr || 0) >= 1.2 ? priceDir : dir;
    const lead = g.slice().sort((a, b) => b.rule!.w - a.rule!.w)[0];
    const parts = g.filter(x => x.a !== null).map(x => `${x.ev.title} ${x.ev.actual} vs ${x.ev.forecast || x.ev.previous || '—'}`);
    let text = parts.length ? parts.join(' · ') : `${lead.ev.title}: dato non ancora disponibile`;
    if (confirmed === true) text += ' · confermato dal prezzo';
    else if (confirmed === false) text += Math.abs(reactionAtr || 0) >= 1.2 ? ' · il prezzo va contro il dato: conta il prezzo' : ' · il prezzo per ora non conferma';
    else if (dir === 0 && priceDir) text += ' · direzione dalla reazione del prezzo';
    return { t, events: g, score, dir, strength, reaction, reactionAtr, confirmed, finalDir, text };
  });
}

function atrOf(bars: Bar[], n = 14): number {
  if (bars.length < 3) return 0;
  const k = Math.max(1, bars.length - 200);
  let s = 0, c = 0;
  for (let i = k; i < bars.length; i++) { const b = bars[i], pc = bars[i - 1].c; s += Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc)); c++; }
  return c ? s / c : 0;
}

export const dirWord = (d: number) => (d > 0 ? 'LONG' : d < 0 ? 'SHORT' : 'NEUTRO');
export const dirArrow = (d: number) => (d > 0 ? '▲' : d < 0 ? '▼' : '◆');
