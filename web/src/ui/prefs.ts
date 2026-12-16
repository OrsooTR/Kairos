/* Preferenze dell'interfaccia (aspetto e comportamento), salvate su questo PC e condivise dalle due modalita'. */

export interface Prefs {
  // aspetto
  accent: string; up: string; down: string; candleUp: string; candleDown: string; chartBg: string; gridColor: string; showGrid: boolean;
  density: 'compact' | 'normal' | 'comfy'; monoFont: string; animations: boolean; crosshair: 'dashed' | 'solid' | 'dotted';
  futAccent: string;
  // grafico
  defaultTf: number; defaultType: string; watermark: 'theme' | 'on' | 'off'; volumeOnNew: boolean;
  // trading
  confirmOrders: boolean; confirmLive: boolean; hotkeys: boolean; oneClick: boolean; chartTrade: boolean; defaultQty: number; domRows: number; domAutoCenter: boolean;
  // notifiche
  soundFills: boolean; soundAlerts: boolean; toastFills: boolean; volume: number;
}

export const PREF_DEFAULTS: Prefs = {
  // '' = colore del tema scelto
  accent: '', up: '', down: '', candleUp: '', candleDown: '', chartBg: '', gridColor: '', showGrid: true,
  density: 'normal', monoFont: 'JetBrains Mono', animations: true, crosshair: 'dashed',
  futAccent: '#00C2FF',
  defaultTf: 300, defaultType: 'candles', watermark: 'theme', volumeOnNew: true,
  confirmOrders: false, confirmLive: true, hotkeys: false, oneClick: true, chartTrade: true, defaultQty: 1, domRows: 0, domAutoCenter: true,
  soundFills: true, soundAlerts: true, toastFills: true, volume: 60,
};

const KEY = 'kairos.prefs';
const listeners = new Set<(p: Prefs) => void>();
let cur: Prefs = (() => { try { return { ...PREF_DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...PREF_DEFAULTS }; } })();

export const prefs = {
  get: (): Prefs => cur,
  set(p: Partial<Prefs>) { cur = { ...cur, ...p }; try { localStorage.setItem(KEY, JSON.stringify(cur)); } catch { /* */ } listeners.forEach(f => f(cur)); },
  reset() { cur = { ...PREF_DEFAULTS }; try { localStorage.removeItem(KEY); } catch { /* */ } listeners.forEach(f => f(cur)); },
  on(fn: (p: Prefs) => void) { listeners.add(fn); return () => listeners.delete(fn); },
};

// le altre finestre di Kairos (pannelli staccati) ricevono le modifiche
addEventListener('storage', e => { if (e.key === KEY && e.newValue) { try { cur = { ...PREF_DEFAULTS, ...JSON.parse(e.newValue) }; listeners.forEach(f => f(cur)); } catch { /* */ } } });

let actx: AudioContext | null = null;
/** Suono breve (esecuzioni, alert) al volume delle preferenze. */
export function tone(freq: number, ms = 120, gain = 1) {
  const v = cur.volume / 100; if (v <= 0) return;
  try {
    actx ??= new AudioContext();
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.25 * v * gain, actx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + ms / 1000);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + ms / 1000 + 0.02);
  } catch { /* audio non disponibile */ }
}
