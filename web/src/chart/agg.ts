/* Barre non temporali: tick, volume, range, renko e delta. Si costruiscono dai trade (o dai mid delle quotazioni
   per gli strumenti senza trade) con le stesse regole sullo storico e in tempo reale.
   Nel campo tf del grafico sono codificate come numero negativo: -(tipo * 1e6 + dimensione). */
import type { Bar } from '../types';

export type AggKind = 'tick' | 'vol' | 'range' | 'renko' | 'delta';
export const AGG_KINDS: AggKind[] = ['tick', 'vol', 'range', 'renko', 'delta'];
const CODE: Record<AggKind, number> = { tick: 1, vol: 2, range: 3, renko: 4, delta: 5 };
export const AGG_LABEL: Record<AggKind, string> = { tick: 'Tick', vol: 'Volume', range: 'Range', renko: 'Renko', delta: 'Delta' };
export const AGG_SUFFIX: Record<AggKind, string> = { tick: 'T', vol: 'V', range: 'R', renko: 'Rk', delta: 'Δ' };
/** Valori proposti nei menu. */
export const AGG_PRESETS: Record<AggKind, number[]> = {
  tick: [100, 233, 500, 1000, 2000, 5000], vol: [500, 1000, 2500, 5000, 10000], range: [4, 6, 8, 10, 16, 24, 40],
  renko: [4, 6, 8, 12, 20], delta: [100, 250, 500, 1000],
};
export const AGG_HELP: Record<AggKind, string> = {
  tick: 'una barra ogni N trade', vol: 'una barra ogni N contratti scambiati', range: 'ogni barra copre al massimo N tick tra minimo e massimo',
  renko: 'mattoni di N tick, inversione dopo 2 mattoni', delta: 'una barra quando acquisti meno vendite aggressive arrivano a ±N',
};

export interface AggSpec { kind: AggKind; size: number; }

export const encodeAgg = (s: AggSpec) => -(CODE[s.kind] * 1e6 + Math.max(1, Math.round(s.size)));
export function decodeAgg(tf: number): AggSpec | null {
  if (tf >= 0) return null;
  const v = -tf, code = Math.floor(v / 1e6), size = v % 1e6;
  const kind = (Object.keys(CODE) as AggKind[]).find(k => CODE[k] === code);
  return kind && size > 0 ? { kind, size } : null;
}
export const aggLabel = (s: AggSpec) => (s.kind === 'renko' ? `${s.size} Renko` : s.kind === 'delta' ? `Δ${s.size}` : `${s.size}${AGG_SUFFIX[s.kind]}`);

/** Barra con fine reale (te) e conteggio dei trade (n). 'ax' = ricostruita dalle barre a 1 minuto. */
export type ABar = Bar & { te?: number; n?: number; d?: number; ax?: boolean };

export class AggBuilder {
  bars: ABar[];
  private dir = 0;          // renko: direzione dell'ultimo mattone
  private base = NaN;       // renko: chiusura dell'ultimo mattone
  constructor(public spec: AggSpec, public tick: number, bars: ABar[] = []) { this.bars = bars; }

  private open(t: number, p: number, ax = false): ABar {
    const b: ABar = { t, o: p, h: p, l: p, c: p, v: 0, bv: 0, te: t, n: 0, d: 0 };
    if (ax) b.ax = true;
    this.bars.push(b);
    return b;
  }
  private add(b: ABar, t: number, p: number, q: number, side: number) {
    b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p; b.te = t;
    b.v += q; b.n = (b.n || 0) + 1;
    if (side > 0) b.bv = (b.bv || 0) + q;
    b.d = (b.d || 0) + (side > 0 ? q : side < 0 ? -q : 0);
  }
  /** Aggiunge un trade; restituisce true se si e' aperta almeno una barra nuova. */
  push(t: number, p: number, q: number, side: number, ax = false): boolean {
    if (!isFinite(p)) return false;
    const { kind, size } = this.spec, tk = this.tick > 0 ? this.tick : 0.01;
    let last = this.bars[this.bars.length - 1];
    const n0 = this.bars.length;
    if (!last) { last = this.open(t, p, ax); this.base = p; }
    switch (kind) {
      case 'tick':
        if ((last.n || 0) >= size) last = this.open(t, p, ax);
        this.add(last, t, p, q, side); break;
      case 'vol': {
        // il trade che supera la soglia si divide tra le barre: ogni barra ha esattamente N contratti
        let rest = q;
        while (rest > 0) {
          if (last.v >= size) last = this.open(t, p, ax);
          const take = Math.min(rest, size - last.v);
          this.add(last, t, p, take, side);
          rest -= take;
        }
        break;
      }
      case 'delta':
        if (Math.abs(last.d || 0) >= size) last = this.open(t, p, ax);
        this.add(last, t, p, q, side); break;
      case 'range': {
        const r = size * tk;
        // il prezzo esce dal range: la barra chiude al limite e le nuove si aprono un tick oltre (anche piu' barre nei salti)
        for (let guard = 0; guard < 500; guard++) {
          const hiLim = last.l + r, loLim = last.h - r;
          if (p > hiLim + tk / 2) { last.h = last.c = round(hiLim, tk); last.te = t; last = this.open(t, round(hiLim + tk, tk), ax); last.l = last.o; continue; }
          if (p < loLim - tk / 2) { last.l = last.c = round(loLim, tk); last.te = t; last = this.open(t, round(loLim - tk, tk), ax); last.h = last.o; continue; }
          break;
        }
        this.add(last, t, p, q, side); break;
      }
      case 'renko': {
        const box = size * tk;
        if (!isFinite(this.base)) this.base = round(p, tk);
        for (let guard = 0; guard < 500; guard++) {
          const upT = this.dir >= 0 ? this.base + box : this.base + 2 * box;
          const dnT = this.dir <= 0 ? this.base - box : this.base - 2 * box;
          if (p >= upT - tk / 2) { this.brick(last, t, this.dir >= 0 ? this.base : this.base + box, upT, 1); this.base = upT; this.dir = 1; last = this.open(t, this.base, ax); continue; }
          if (p <= dnT + tk / 2) { this.brick(last, t, this.dir <= 0 ? this.base : this.base - box, dnT, -1); this.base = dnT; this.dir = -1; last = this.open(t, this.base, ax); continue; }
          break;
        }
        this.add(last, t, p, q, side); break;
      }
    }
    return this.bars.length > n0;
  }
  /** Mattone completo: corpo tra due livelli, stoppini con gli estremi toccati mentre si formava. */
  private brick(b: ABar, t: number, o: number, c: number, _dir: number) {
    b.o = round(o, this.tick); b.c = round(c, this.tick); b.h = Math.max(b.h, b.o, b.c); b.l = Math.min(b.l, b.o, b.c); b.te = t;
  }
  /** Stato della barra in formazione, per il conto alla rovescia sull'asse. */
  progress(last: number): string {
    const b = this.bars[this.bars.length - 1]; if (!b) return '';
    const { kind, size } = this.spec, tk = this.tick || 0.01;
    if (kind === 'tick') return `${size - (b.n || 0)}`;
    if (kind === 'vol') return fmtK(Math.max(0, size - b.v));
    if (kind === 'delta') return `${Math.round(b.d || 0)}`;
    if (kind === 'range') { const up = Math.round((b.l + size * tk - last) / tk), dn = Math.round((last - (b.h - size * tk)) / tk); return `▲${Math.max(0, up)} ▼${Math.max(0, dn)}`; }
    const box = size * tk, up = (this.dir >= 0 ? this.base + box : this.base + 2 * box), dn = (this.dir <= 0 ? this.base - box : this.base - 2 * box);
    return `▲${Math.max(0, Math.round((up - last) / tk))} ▼${Math.max(0, Math.round((last - dn) / tk))}`;
  }
}

const round = (p: number, tk: number) => (tk > 0 ? +(Math.round(p / tk) * tk).toFixed(10) : p);
const fmtK = (v: number) => (v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k' : String(Math.round(v)));

/** Percorso plausibile dentro una barra a 1 minuto (apertura, estremo piu' vicino, l'altro, chiusura) per ricostruire
 *  range, renko e volume prima dell'inizio dei tick disponibili. */
export function pathFromBar(b: Bar): [number, number, number][] {
  const up = b.c >= b.o, q = (b.v || 0) / 4;
  const pts = up ? [b.o, b.l, b.h, b.c] : [b.o, b.h, b.l, b.c];
  return pts.map((p, i) => [b.t + i * 15_000, p, q] as [number, number, number]);
}

/** Durata tipica di una barra (mediana), usata per proiettare il tempo oltre l'ultima barra. */
export function medianSpan(bars: ABar[]): number {
  const n = bars.length; if (n < 3) return 60_000;
  const d: number[] = [];
  for (let i = Math.max(1, n - 300); i < n; i++) d.push(bars[i].t - bars[i - 1].t);
  d.sort((a, b) => a - b);
  return Math.max(1000, d[Math.floor(d.length / 2)] || 60_000);
}
