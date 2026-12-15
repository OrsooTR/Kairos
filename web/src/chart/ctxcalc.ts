/* Calcoli condivisi da indicatori e pannelli: COT, regime open interest / prezzo, date dei report. */
import type { CotRow } from '../data';

export const COT_CATS: { k: string; label: string; short: string; long: keyof CotRow; shortK: keyof CotRow; spread?: keyof CotRow; trL?: keyof CotRow; trS?: keyof CotRow; color: string; desc: string }[] = [
  { k: 'mm', label: 'Managed money', short: 'MM', long: 'mm_long', shortK: 'mm_short', spread: 'mm_spread', trL: 'tr_mm_long', trS: 'tr_mm_short', color: '#3FA9F5', desc: 'Fondi speculativi e CTA: seguono il trend, sono loro a spostare il prezzo a medio termine.' },
  { k: 'prod', label: 'Produttori e commercianti', short: 'Prod.', long: 'prod_long', shortK: 'prod_short', trL: 'tr_prod_long', trS: 'tr_prod_short', color: '#FF9F1C', desc: 'Miniere, raffinerie, gioiellieri: coprono il rischio di prezzo, di solito corti.' },
  { k: 'swap', label: 'Swap dealer', short: 'Swap', long: 'swap_long', shortK: 'swap_short', spread: 'swap_spread', trL: 'tr_swap_long', trS: 'tr_swap_short', color: '#B388FF', desc: 'Banche che coprono swap e prodotti OTC venduti ai clienti.' },
  { k: 'other', label: 'Altri grandi operatori', short: 'Altri', long: 'other_long', shortK: 'other_short', spread: 'other_spread', trL: 'tr_other_long', trS: 'tr_other_short', color: '#00E5D4', desc: 'Grandi operatori che non rientrano nelle altre categorie (family office, tesorerie…).' },
  { k: 'nr', label: 'Piccoli operatori (non riportabili)', short: 'Piccoli', long: 'nr_long', shortK: 'nr_short', color: '#FF6FB5', desc: 'Posizioni sotto la soglia di segnalazione: spesso la folla retail.' },
];

export const net = (r: CotRow, cat: typeof COT_CATS[number]) => ((r[cat.long] as number) ?? NaN) - ((r[cat.shortK] as number) ?? NaN);

/** Indice COT: dove si trova il netto rispetto al minimo e al massimo delle ultime n settimane (0 - 100). */
export function cotIndex(vals: number[], i: number, n: number): number {
  let lo = Infinity, hi = -Infinity;
  for (let k = Math.max(0, i - n + 1); k <= i; k++) { const v = vals[k]; if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
  return hi > lo ? (100 * (vals[i] - lo)) / (hi - lo) : 50;
}
export function zScore(vals: number[], i: number, n: number): number {
  const w = vals.slice(Math.max(0, i - n + 1), i + 1).filter(isFinite); if (w.length < 5) return NaN;
  const m = w.reduce((a, b) => a + b, 0) / w.length, sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / w.length);
  return sd > 0 ? (vals[i] - m) / sd : 0;
}

/** Offset di New York in millisecondi per un istante (gestisce l'ora legale). */
function nyOffset(t: number): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}
/** Prossima pubblicazione del COT: venerdi' alle 15:30 di New York. */
export function nextCotRelease(now = Date.now()): number {
  for (let d = 0; d < 9; d++) {
    const day = new Date(now + d * 86400_000);
    const ny = new Date(now + d * 86400_000 + nyOffset(now + d * 86400_000));
    if (ny.getUTCDay() !== 5) continue;
    const t = Date.UTC(ny.getUTCFullYear(), ny.getUTCMonth(), ny.getUTCDate(), 15, 30) - nyOffset(day.getTime());
    if (t > now) return t;
  }
  return NaN;
}

/** Lettura del rapporto tra variazione del prezzo e dell'open interest. */
export function oiRegime(dp: number, doi: number): { label: string; color: string; desc: string } {
  if (!isFinite(dp) || !isFinite(doi)) return { label: '—', color: '#8B95A4', desc: '' };
  if (dp >= 0 && doi >= 0) return { label: 'Nuovi long', color: '#2BD99F', desc: 'prezzo e OI salgono: entrano compratori' };
  if (dp >= 0 && doi < 0) return { label: 'Short covering', color: '#8BD94F', desc: 'prezzo sale ma l\'OI scende: chiudono gli short' };
  if (dp < 0 && doi >= 0) return { label: 'Nuovi short', color: '#FF5C6C', desc: 'prezzo scende e l\'OI sale: entrano venditori' };
  return { label: 'Long in uscita', color: '#FF9F1C', desc: 'prezzo e OI scendono: liquidano i long' };
}

/** Valore di una serie [t, v] all'istante t (ultimo noto). */
export function valueAt(series: [number, number][], t: number): number {
  let lo = 0, hi = series.length - 1, best = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (series[m][0] <= t) { best = m; lo = m + 1; } else hi = m - 1; }
  return best >= 0 ? series[best][1] : NaN;
}
