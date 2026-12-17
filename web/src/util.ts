import { aggLabel, decodeAgg, encodeAgg, type AggKind } from './chart/agg';
import { LANG, LOCALE } from './i18n';
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.setAttribute('style', v);
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) e.append(k as any);
  return e;
}

export function fmtPrice(p: number | undefined | null, digits: number): string {
  if (p === undefined || p === null || !isFinite(p)) return '—';
  return p.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtNum(v: number | undefined | null, d = 2): string {
  if (v === undefined || v === null || !isFinite(v)) return '—';
  return v.toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtVol(v: number | undefined | null): string {
  if (v === undefined || v === null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(1) + 'K';
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

export const TFS: number[] = [1, 5, 15, 30, 60, 180, 300, 900, 1800, 3600, 7200, 14400, 86400, 604800];
export const QUICK_TFS = [60, 300, 900, 3600, 14400, 86400];

export function tfLabel(tf: number): string {
  const a = decodeAgg(tf); if (a) return aggLabel(a);
  if (tf % 604800 === 0) return tf / 604800 + 'W';
  if (tf % 86400 === 0) return tf / 86400 + 'D';
  if (tf % 3600 === 0) return tf / 3600 + 'h';
  if (tf % 60 === 0) return tf / 60 + 'm';
  return tf + 's';
}

/** "15" -> 15m, "1h", "4H", "30s", "1d", "w"; barre non temporali: "500t" tick, "1000v" volume, "8r" range, "10rk" renko, "500dl" delta */
export function parseTf(s: string): number | null {
  const x = s.trim().toLowerCase().replace(/\s+/g, '');
  const SUF = 't|tick|v|vol|r|range|rk|renko|dl|delta|δ';
  const m1 = x.match(new RegExp(`^(\\d+)(${SUF})$`)), m2 = x.match(new RegExp(`^(${SUF})(\\d+)$`));
  if (m1 || m2) {
    const num = m1 ? m1[1] : m2![2], suf = m1 ? m1[2] : m2![1];
    const kind: AggKind = /^(t|tick)$/.test(suf) ? 'tick' : /^(v|vol)$/.test(suf) ? 'vol' : /^(rk|renko)$/.test(suf) ? 'renko' : /^(r|range)$/.test(suf) ? 'range' : 'delta';
    const n = parseInt(num, 10);
    return n > 0 && n < 1e6 ? encodeAgg({ kind, size: n }) : null;
  }
  const m = s.trim().toLowerCase().match(/^(\d+)?\s*([smhdw])?$/);
  if (!m || (!m[1] && !m[2])) return null;
  const n = m[1] ? parseInt(m[1], 10) : 1;
  const u = m[2] || 'm';
  const mult: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
  const tf = n * mult[u];
  return tf > 0 && tf <= 604800 * 4 ? tf : null;
}

let tzMode: 'local' | 'utc' = 'local';
export const setTz = (m: 'local' | 'utc') => { tzMode = m; };
export const getTz = () => tzMode;

function parts(t: number) {
  const d = new Date(t);
  return tzMode === 'utc'
    ? { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay() }
    : { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds(), wd: d.getDay() };
}
const MESI_IT = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
const MESI_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const GG_IT = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const GG_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/* nomi di mesi e giorni nella lingua dell'interfaccia (il catalogo non li vede: sono pezzi di testo composto) */
const mesi = () => (LANG === 'en' ? MESI_EN : MESI_IT);
const p2 = (n: number) => String(n).padStart(2, '0');

export function fmtTime(t: number, withSec = false): string {
  const p = parts(t);
  return `${p2(p.h)}:${p2(p.mi)}${withSec ? ':' + p2(p.s) : ''}`;
}
export function fmtDate(t: number): string { const p = parts(t); return `${p.d} ${mesi()[p.mo]} ${String(p.y).slice(2)}`; }
export function fmtDateTime(t: number, tf: number): string {
  const p = parts(t);
  const day = `${(LANG === 'en' ? GG_EN : GG_IT)[p.wd]} ${p.d} ${mesi()[p.mo]} '${String(p.y).slice(2)}`;
  return tf >= 86400 ? day : `${day}  ${fmtTime(t, tf < 60)}`;
}
export function timeLabel(t: number, step: number): string {
  const p = parts(t);
  if (step >= 86400 * 28) return p.mo === 0 ? String(p.y) : mesi()[p.mo];
  if (step >= 86400) return p.d === 1 ? mesi()[p.mo] : String(p.d);
  if (p.h === 0 && p.mi === 0 && p.s === 0) return `${p.d} ${mesi()[p.mo]}`;
  return fmtTime(t, step < 60);
}
/** Offset (ms) da sommare all'UTC per allineare i tick temporali al fuso scelto. */
export function tzOffsetMs(t: number): number { return tzMode === 'utc' ? 0 : -new Date(t).getTimezoneOffset() * 60000; }

export function niceStep(range: number, target: number): number {
  const raw = range / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  const s = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10;
  return s * mag;
}

export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number): T {
  let h: any;
  return ((...a: any[]) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }) as T;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

export function lowerBound(arr: { t: number }[], t: number): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t < t) lo = m + 1; else hi = m; }
  return lo;
}

export function hexA(hex: string, a: number): string {
  if (hex.startsWith('hsl(')) return hex.replace('hsl(', 'hsla(').replace(/\)\s*$/, `,${a})`);
  if (hex.startsWith('rgb(')) return hex.replace('rgb(', 'rgba(').replace(/\)\s*$/, `,${a})`);
  if (hex.startsWith('rgba') || hex.startsWith('hsla')) return hex;
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

let audio: AudioContext | null = null;
export function beep(freq = 880, ms = 180) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = freq; o.type = 'sine';
    g.gain.setValueAtTime(0.0001, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, audio.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + ms / 1000 + 0.02);
  } catch { /* audio non disponibile */ }
}

export const ICON: Record<string, string> = {
  heat: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h7M13 9h8M3 14h4M10 14h11" stroke-width="2.2"/><circle cx="15" cy="17.5" r="1.4" fill="currentColor"/>',
  cursor: '<path d="M5 3l14 7-6 2-2 6z"/>',
  cross: '<path d="M12 3v18M3 12h18"/>',
  trend: '<path d="M4 19L20 5"/><circle cx="4" cy="19" r="1.6"/><circle cx="20" cy="5" r="1.6"/>',
  ray: '<path d="M4 18L21 6"/><circle cx="4" cy="18" r="1.6"/>',
  hline: '<path d="M2 12h20"/><circle cx="8" cy="12" r="1.6"/>',
  hray: '<path d="M7 12h15"/><circle cx="7" cy="12" r="1.6"/>',
  vline: '<path d="M12 2v20"/><circle cx="12" cy="9" r="1.6"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  fib: '<path d="M3 5h18M3 9.5h18M3 13h18M3 19h18"/>',
  long: '<rect x="4" y="4" width="16" height="8" opacity=".5"/><rect x="4" y="12" width="16" height="7" opacity=".2"/><path d="M4 12h16"/>',
  short: '<rect x="4" y="12" width="16" height="8" opacity=".5"/><rect x="4" y="5" width="16" height="7" opacity=".2"/><path d="M4 12h16"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  prange: '<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4M4 4h16M4 20h16"/>',
  drange: '<path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4M4 4v16M20 4v16"/>',
  avwap: '<path d="M3 17c4-1 6-9 9-9s5 6 9 4"/><circle cx="3" cy="17" r="1.6"/>',
  vprofile: '<path d="M4 4v16"/><path d="M4 6h6M4 9h10M4 12h15M4 15h9M4 18h5"/>',
  magnet: '<path d="M6 4v8a6 6 0 0012 0V4h-4v8a2 2 0 01-4 0V4z"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  ind: '<path d="M3 17l5-6 4 3 5-8 4 5"/>',
  grid1: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
  grid2: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  grid4: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M3 12h18"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/>',
  moon: '<path d="M20 14.5A8 8 0 119.5 4a6.5 6.5 0 0010.5 10.5z"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  book: '<path d="M4 5h7v6H4zM13 13h7v6h-7zM4 13h5v6H4zM15 5h5v6h-5z"/>',
  tape: '<path d="M4 6h16M4 10h12M4 14h16M4 18h10"/>',
  bell: '<path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 20a2 2 0 004 0"/>',
  db: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  candles: '<path d="M7 3v18M17 3v18"/><rect x="5" y="7" width="4" height="8" fill="currentColor"/><rect x="15" y="9" width="4" height="6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  cmd: '<path d="M9 6a3 3 0 10-3 3h12a3 3 0 10-3-3v12a3 3 0 103-3H6a3 3 0 103 3z"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1011.4 0"/>',
  cal: '<rect x="4" y="5" width="16" height="15" rx="1"/><path d="M4 9h16M8 3v4M16 3v4M8 13h2M12 13h2M8 16h2"/>',
  corr: '<path d="M4 18c3-6 5-10 8-10s5 4 8 0"/><path d="M4 8c3 6 5 10 8 10s5-4 8 0" opacity=".45"/>',
  trade: '<path d="M7 20V9M7 9l-3 3M7 9l3 3M17 4v11M17 15l-3-3M17 15l3-3"/>',
  journal: '<path d="M6 3h11a1 1 0 011 1v16a1 1 0 01-1 1H6z"/><path d="M9 3v18M12 8h4M12 12h4"/>',
  code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5M13 5l-2 14"/>',
  stats: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  cube: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  layout: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9h18M10 9v11"/>',
  replay: '<path d="M4 12a8 8 0 108-8H8M8 1L5 4l3 3"/><path d="M10 9l5 3-5 3z"/>',
};

export function icon(name: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICON[name] || ''}</svg>`;
}
