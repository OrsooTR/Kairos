/* Analisi intermarket: modelli statistici tra un asset e i mercati collegati.
   Tutto in funzioni pure su serie allineate per tempo, cosi' si possono provare da sole. */

import { DEC } from '../i18n';

export interface Series { t: number[]; c: number[]; }

/** Allinea piu' serie sugli istanti comuni (chiusure). */
export function align(list: Series[]): { t: number[]; c: number[][] } {
  if (!list.length) return { t: [], c: [] };
  const maps = list.map(s => { const m = new Map<number, number>(); s.t.forEach((t, i) => { if (s.c[i] > 0) m.set(t, s.c[i]); }); return m; });
  const t = list[0].t.filter(x => maps.every(m => m.has(x)));
  return { t, c: maps.map(m => t.map(x => m.get(x)!)) };
}

export const logret = (c: number[]) => c.slice(1).map((x, i) => Math.log(x / c[i]));
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1)); };

export function pearson(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length); if (n < 3) return NaN;
  let sx = 0, sy = 0; for (let i = 0; i < n; i++) { sx += x[i]; sy += y[i]; }
  const mx = sx / n, my = sy / n;
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < n; i++) { const dx = x[i] - mx, dy = y[i] - my; a += dx * dy; b += dx * dx; c += dy * dy; }
  return b && c ? a / Math.sqrt(b * c) : NaN;
}

function ranks(a: number[]): number[] {
  const idx = a.map((v, i) => [v, i] as const).sort((p, q) => p[0] - q[0]);
  const r = new Array(a.length);
  for (let i = 0; i < idx.length;) {
    let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const avg = (i + j) / 2 + 1; for (let k = i; k <= j; k++) r[idx[k][1]] = avg; i = j + 1;
  }
  return r;
}
export const spearman = (x: number[], y: number[]) => pearson(ranks(x), ranks(y));

/** Minimi quadrati con costante: y = b0 + b1 x1 + ... ; restituisce coefficienti, residui, RSS, R². */
export function ols(y: number[], X: number[][]): { b: number[]; se: number[]; resid: number[]; rss: number; r2: number } {
  const n = y.length, k = X.length + 1;
  const row = (i: number) => [1, ...X.map(x => x[i])];
  const A = Array.from({ length: k }, () => new Array(k).fill(0)), v = new Array(k).fill(0);
  for (let i = 0; i < n; i++) { const r = row(i); for (let a = 0; a < k; a++) { v[a] += r[a] * y[i]; for (let b = 0; b < k; b++) A[a][b] += r[a] * r[b]; } }
  const inv = invert(A);
  const b = inv ? inv.map(r => r.reduce((s, x, j) => s + x * v[j], 0)) : new Array(k).fill(NaN);
  const resid = y.map((yi, i) => yi - row(i).reduce((s, x, j) => s + x * b[j], 0));
  const rss = resid.reduce((s, e) => s + e * e, 0), my = mean(y), tss = y.reduce((s, x) => s + (x - my) ** 2, 0);
  const s2 = rss / Math.max(1, n - k);
  const se = inv ? inv.map((r, i) => Math.sqrt(Math.max(0, r[i] * s2))) : new Array(k).fill(NaN);
  return { b, se, resid, rss, r2: tss ? 1 - rss / tss : 0 };
}

function invert(M: number[][]): number[][] | null {
  const n = M.length, A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-14) return null;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c]; for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; if (f) for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j]; }
  }
  return A.map(r => r.slice(n));
}

/** Test ADF (con costante e un ritardo) sui residui: statistica t del coefficiente di e(t-1). */
export function adf(e: number[]): number {
  if (e.length < 20) return NaN;
  const d = e.slice(1).map((x, i) => x - e[i]);
  const y = d.slice(1), lag = e.slice(1, -1), dl = d.slice(0, -1);
  const r = ols(y, [lag, dl]);
  return r.b[1] / r.se[1];
}
/** Valori critici di Engle-Granger (2 variabili, con costante). */
export function cointLevel(t: number): { p: string; w: number } {
  if (!(t === t)) return { p: '—', w: 0 };
  if (t < -3.9) return { p: '< 1%', w: 1 };
  if (t < -3.34) return { p: '< 5%', w: 0.75 };
  if (t < -3.04) return { p: '< 10%', w: 0.45 };
  return { p: '> 10%', w: 0.1 };
}
/** Tempo di dimezzamento della distanza dall'equilibrio (in barre), da un AR(1) sui residui. */
export function halfLife(e: number[]): number {
  const y = e.slice(1).map((x, i) => x - e[i]), x = e.slice(0, -1);
  const b = ols(y, [x]).b[1];
  return b < 0 && b > -1 ? -Math.LN2 / Math.log(1 + b) : NaN;
}

/** Correlazione incrociata: lag > 0 significa che il secondo mercato anticipa il primo di lag barre. */
export function leadLag(base: number[], peer: number[], maxLag: number): { lag: number; r: number; all: number[] } {
  const all: number[] = [];
  let best = 0, br = 0;
  for (let k = -maxLag; k <= maxLag; k++) {
    const a: number[] = [], b: number[] = [];
    for (let i = 0; i < base.length; i++) { const j = i - k; if (j >= 0 && j < peer.length) { a.push(base[i]); b.push(peer[j]); } }
    const r = pearson(a, b); all.push(r);
    if (k !== 0 && Math.abs(r) > Math.abs(br)) { br = r; best = k; }
  }
  return { lag: best, r: br, all };
}

/** Causalita' di Granger: i ritardi del secondo mercato migliorano la previsione del primo? Statistica F e p-value. */
export function granger(base: number[], peer: number[], p = 2): { F: number; pv: number } {
  const n = base.length; if (n < 30) return { F: NaN, pv: NaN };
  const y = base.slice(p);
  const lagsB = Array.from({ length: p }, (_, k) => base.slice(p - k - 1, n - k - 1));
  const lagsP = Array.from({ length: p }, (_, k) => peer.slice(p - k - 1, n - k - 1));
  const ur = ols(y, [...lagsB, ...lagsP]), r = ols(y, lagsB);
  const d1 = p, d2 = y.length - 2 * p - 1;
  const F = ((r.rss - ur.rss) / d1) / (ur.rss / d2);
  return { F, pv: F > 0 ? ibeta(d2 / (d2 + d1 * F), d2 / 2, d1 / 2) : 1 };
}

// beta incompleta regolarizzata (frazione continua di Lentz)
function lgamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x; const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let s = 1.000000000190015; for (const k of c) s += k / ++y;
  return -t + Math.log(2.5066282746310005 * s / x);
}
function betacf(x: number, a: number, b: number): number {
  let c = 1, d = 1 - (a + b) * x / (a + 1); if (Math.abs(d) < 1e-30) d = 1e-30; d = 1 / d; let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30; c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30; d = 1 / d; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30; c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30; d = 1 / d;
    const del = d * c; h *= del; if (Math.abs(del - 1) < 3e-12) break;
  }
  return h;
}
export function ibeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(x, a, b) / a : 1 - bt * betacf(1 - x, b, a) / b;
}

export function rollingCorr(x: number[], y: number[], w: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < x.length; i++) out.push(i + 1 < w ? NaN : pearson(x.slice(i + 1 - w, i + 1), y.slice(i + 1 - w, i + 1)));
  return out;
}

export interface PeerSignal { name: string; text: string; s: number; w: number; }
export interface PeerResult {
  n: number; rho: number; rhoRecent: number; spear: number; beta: number; r2: number;
  lag: number; lagR: number; ccf: number[]; grangerP: number; adfT: number; coint: { p: string; w: number }; hedge: number; halfLife: number;
  z: number; spreadZ: number[]; div: number; trendZ: number; rollCorr: number[]; signals: PeerSignal[];
}

const tanh = Math.tanh;
/** Tutti i modelli tra la base e un mercato: chiusure gia' allineate. */
export function analyzePair(baseC: number[], peerC: number[], opt: { recent?: number; lagMax?: number; horizon?: number; baseName: string; peerName: string }): PeerResult {
  const rb = logret(baseC), rp = logret(peerC), n = rb.length;
  const recent = Math.min(opt.recent ?? 50, Math.floor(n / 2)), m = Math.max(5, Math.min(opt.horizon ?? 20, Math.floor(n / 8)));
  const rho = pearson(rb, rp), rhoRecent = pearson(rb.slice(-recent), rp.slice(-recent)), spear = spearman(rb, rp);
  const reg = ols(rb, [rp]), beta = reg.b[1], r2 = reg.r2;
  const ll = leadLag(rb, rp, Math.min(opt.lagMax ?? 10, Math.floor(n / 10)));
  const g = granger(rb, rp, 2);
  // relazione sui livelli (log prezzi): equilibrio, cointegrazione, distanza attuale
  const lb = baseC.map(Math.log), lp = peerC.map(Math.log);
  const lv = ols(lb, [lp]), e = lv.resid, sE = sd(e);
  const adfT = adf(e), coint = cointLevel(adfT), hl = halfLife(e);
  const spreadZ = e.map(x => x / (sE || 1)), z = spreadZ[spreadZ.length - 1];
  // divergenza recente: rendimento della base meno quello spiegato dal mercato collegato
  const res = reg.resid, sR = sd(res);
  const div = res.slice(-m).reduce((s, x) => s + x, 0) / ((sR || 1) * Math.sqrt(m));
  const sP = sd(rp), trendZ = rp.slice(-m).reduce((s, x) => s + x, 0) / ((sP || 1) * Math.sqrt(m));
  const signals: PeerSignal[] = [];
  const P = opt.peerName, B = opt.baseName, f = (x: number, d = 2) => x.toFixed(d).replace('.', DEC);
  const sig = 2 / Math.sqrt(n);
  // 1) divergenza: la base ha fatto meglio/peggio di quanto il mercato collegato giustifica -> rientro atteso
  if (Math.abs(rho) > sig) {
    const s = -tanh(div / 1.5);
    signals.push({ name: 'Divergenza', s, w: Math.max(0.05, r2) * 1.2,
      text: Math.abs(div) < 0.25 ? `${B} in linea con quanto implica ${P}` : `${B} ${div > 0 ? 'sopra' : 'sotto'} di ${f(Math.abs(div), 1)}σ rispetto a quanto implica ${P} nelle ultime ${m} barre: rientro ${div > 0 ? 'ribassista' : 'rialzista'}` });
  }
  // 2) valore relativo: distanza dall'equilibrio di lungo periodo, pesata da quanto e' stabile (cointegrazione)
  {
    const s = -tanh(z / 2);
    signals.push({ name: 'Valore relativo', s, w: coint.w * 0.9,
      // frasi intere (niente pezzi attaccati): si traducono una per una
      text: hl !== hl ? `spread ${B}/${P} a ${f(z, 1)}σ dall'equilibrio (cointegrazione ${coint.p})`
        : hl < 1 ? `spread ${B}/${P} a ${f(z, 1)}σ dall'equilibrio (cointegrazione ${coint.p}, rientra in meno di una barra)`
        : `spread ${B}/${P} a ${f(z, 1)}σ dall'equilibrio (cointegrazione ${coint.p}, dimezza in ~${Math.round(hl)} barre)` });
  }
  // 3) anticipo: il mercato collegato guida la base con qualche barra di anticipo
  if (ll.lag > 0 && Math.abs(ll.r) > sig && g.pv < 0.1) {
    const k = ll.lag, lead = rp.slice(-k).reduce((s, x) => s + x, 0) / ((sP || 1) * Math.sqrt(k));
    const s = tanh(Math.sign(ll.r) * lead);
    signals.push({ name: 'Anticipo', s, w: (1 - g.pv) * Math.min(1, Math.abs(ll.r) * 4),
      text: `${P} anticipa ${B} di ${k} ${k === 1 ? 'barra' : 'barre'} (ρ ${f(ll.r)}, Granger p ${f(g.pv, 3)}): ultime ${k} barre ${lead >= 0 ? 'in salita' : 'in discesa'}` });
  }
  // 4) trasmissione del trend: con correlazione stabile, la tendenza del mercato collegato spinge la base
  if (Math.abs(rho) > 0.3 && Math.abs(rhoRecent) > 0.25 && Math.sign(rho) === Math.sign(rhoRecent)) {
    const s = tanh(trendZ / 2) * Math.sign(rho);
    signals.push({ name: 'Trend collegato', s, w: Math.abs(rhoRecent) * 0.6,
      text: `${P} ${trendZ >= 0 ? 'in rialzo' : 'in calo'} (${f(trendZ, 1)}σ) con correlazione ${rho > 0 ? 'positiva' : 'negativa'} ${f(rhoRecent)}: ${s >= 0 ? 'favorevole' : 'sfavorevole'} a ${B}` });
  }
  return { n, rho, rhoRecent, spear, beta, r2, lag: ll.lag, lagR: ll.r, ccf: ll.all, grangerP: g.pv, adfT, coint, hedge: lv.b[1], halfLife: hl,
    z, spreadZ, div, trendZ, rollCorr: rollingCorr(rb, rp, Math.min(50, Math.max(10, Math.floor(n / 6)))), signals };
}

/** Sentiment complessivo: media pesata dei segnali di tutti i mercati, da -100 (ribassista) a +100 (rialzista). */
export function sentiment(results: PeerResult[]): { score: number; conf: number; label: string } {
  let sw = 0, s = 0;
  for (const r of results) for (const g of r.signals) { s += g.s * g.w; sw += g.w; }
  // con poche prove (pesi bassi) il punteggio si riduce verso zero: niente segnali forti da relazioni deboli
  const score = sw ? Math.round((s / sw) * 100 * Math.min(1, sw / 1.2)) : 0;
  const conf = Math.round(Math.min(1, sw / Math.max(1.5, results.length * 1.2)) * 100);
  const a = Math.abs(score);
  const label = a < 12 ? 'Neutro'
    : score > 0 ? (a >= 40 ? 'Rialzista forte' : a < 25 ? 'Rialzista debole' : 'Rialzista')
    : (a >= 40 ? 'Ribassista forte' : a < 25 ? 'Ribassista debole' : 'Ribassista');
  return { score, conf, label };
}
