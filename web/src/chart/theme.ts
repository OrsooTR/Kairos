export interface ChartTheme {
  bg: string; grid: string; text: string; text2: string; text3: string; axisBg: string; border: string;
  up: string; down: string; upWick: string; downWick: string; neutral: string;
  cross: string; crossLabel: string; crossLabelText: string; accent: string; warn: string;
  volUp: string; volDown: string; sel: string; watermark: boolean;
  palette: string[];
  /** tema neutro: ogni colore di indicatori e zone viene ridotto a una scala di grigi */
  mono?: boolean;
  /** colori delle sole candele (se diversi da up/down, che restano per indicatori e order flow) */
  candleUp?: string; candleDown?: string;
  /** tratteggio della croce del mouse ([] = linea continua) */
  crossDash?: number[];
}

export const THEMES: Record<string, ChartTheme> = {
  // Neutro: come Terminal, ma candele bianche (rialzo) e grigie (ribasso). Indicatori e interfaccia restano a colori (default)
  neutro: {
    bg: '#000000', grid: '#0C0F13', text: '#D9DEE5', text2: '#8B95A4', text3: '#4E5766', axisBg: '#000000', border: '#1A1F27',
    up: '#1FD286', down: '#FF3D57', upWick: '#1FD286', downWick: '#FF3D57', neutral: '#8B95A4',
    cross: 'rgba(139,149,164,0.5)', crossLabel: '#FF9F1C', crossLabelText: '#000000', accent: '#FF9F1C', warn: '#FFB020',
    volUp: 'rgba(31,210,134,0.42)', volDown: 'rgba(255,61,87,0.42)', sel: '#FF9F1C', watermark: false,
    palette: ['#3FA9F5', '#FF9F1C', '#B388FF', '#00E5D4', '#FF6FB5', '#C6F432', '#FF7A3D', '#D9DEE5'],
    candleUp: '#E8EAED', candleDown: '#5E646D',
  },
  // Terminal: nero puro, colori di mercato saturi, accento ambra (default)
  terminal: {
    bg: '#000000', grid: '#0C0F13', text: '#D9DEE5', text2: '#8B95A4', text3: '#4E5766', axisBg: '#000000', border: '#1A1F27',
    up: '#1FD286', down: '#FF3D57', upWick: '#1FD286', downWick: '#FF3D57', neutral: '#8B95A4',
    cross: 'rgba(139,149,164,0.5)', crossLabel: '#FF9F1C', crossLabelText: '#000000', accent: '#FF9F1C', warn: '#FFB020',
    volUp: 'rgba(31,210,134,0.42)', volDown: 'rgba(255,61,87,0.42)', sel: '#FF9F1C', watermark: false,
    palette: ['#3FA9F5', '#FF9F1C', '#B388FF', '#00E5D4', '#FF6FB5', '#C6F432', '#FF7A3D', '#D9DEE5'],
  },
  graphite: {
    bg: '#0B0D10', grid: '#14181D', text: '#E6E8EB', text2: '#9AA3AF', text3: '#5C6573', axisBg: '#0B0D10', border: '#232833',
    up: '#2BB673', down: '#E5484D', upWick: '#2BB673', downWick: '#E5484D', neutral: '#8B95A5',
    cross: 'rgba(154,163,175,0.55)', crossLabel: '#2A303B', crossLabelText: '#E6E8EB', accent: '#5B8CFF', warn: '#F5A524',
    volUp: 'rgba(43,182,115,0.38)', volDown: 'rgba(229,72,77,0.38)', sel: '#5B8CFF', watermark: true,
    palette: ['#5B8CFF', '#F5A524', '#B07CFF', '#22C3D6', '#FF7AB6', '#9BD35A', '#FF8F4A', '#E6E8EB'],
  },
};

export const FONT = '10.5px "Inter", "Segoe UI", system-ui, sans-serif';
export const MONO = '10.5px "JetBrains Mono", "Cascadia Mono", Consolas, monospace';

const cache = new Map<string, string>();
function rgba(c: string): [number, number, number, number] | null {
  if (c.startsWith('#')) {
    const h = c.slice(1), full = h.length === 3 ? h.split('').map(x => x + x).join('') : h.slice(0, 6);
    const n = parseInt(full, 16); if (isNaN(n)) return null;
    const a = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
  }
  const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null;
  const v = m[1].split(',').map(x => parseFloat(x));
  return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1];
}

/** Colore ridotto a grigio con la stessa luminosità (per il tema neutro). */
export function neutral(c: string): string {
  if (typeof c !== 'string') return c;
  let out = cache.get(c);
  if (out) return out;
  const v = rgba(c);
  if (!v) out = c;
  else {
    const L = (0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]) / 255;
    const g = Math.round(96 + Math.pow(L, 0.8) * 144);  // da grigio medio a bianco: leggibile sul nero
    out = v[3] < 1 ? `rgba(${g},${g + 2},${g + 5},${v[3]})` : `rgb(${g},${g + 2},${g + 5})`;
  }
  if (cache.size > 4000) cache.clear();
  cache.set(c, out);
  return out;
}

/** Nero o bianco, quello che si legge meglio sopra il colore dato. */
export function fgOn(bg: string): string {
  const v = rgba(bg); if (!v) return '#fff';
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] > 150 ? '#000' : '#fff';
}

/** Contesto di disegno che converte in grigio ogni colore impostato (usato dagli indicatori nel tema neutro). */
export function monoContext(g: CanvasRenderingContext2D): CanvasRenderingContext2D {
  const fns = new Map<PropertyKey, any>();
  return new Proxy(g, {
    get(t, k) {
      const v = (t as any)[k];
      if (typeof v !== 'function') return v;
      let f = fns.get(k); if (!f) { f = v.bind(t); fns.set(k, f); }
      return f;
    },
    set(t, k, v) {
      (t as any)[k] = (k === 'fillStyle' || k === 'strokeStyle') && typeof v === 'string' ? neutral(v) : v;
      return true;
    },
  });
}
