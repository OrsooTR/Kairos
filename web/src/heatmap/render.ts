/* Palette della heatmap e sprite delle bolle 3D. */

export const PALETTES: Record<string, { name: string; stops: [number, number, number, number][] }> = {
  // predefinita: liquidita' bassa quasi nera, poi blu e ciano fino al bianco sui livelli piu' grandi
  pro: { name: 'Professionale (blu)', stops: [[0, 0, 0, 0], [0.06, 5, 9, 20], [0.2, 10, 30, 70], [0.42, 18, 82, 158], [0.64, 36, 156, 214], [0.84, 140, 220, 246], [1, 250, 253, 255]] },
  bookmap: { name: 'Classica a spettro', stops: [[0, 0, 0, 0], [0.04, 8, 14, 40], [0.15, 10, 40, 110], [0.3, 0, 110, 190], [0.45, 0, 200, 210], [0.6, 60, 220, 110], [0.72, 230, 230, 40], [0.84, 255, 150, 20], [0.94, 240, 40, 30], [1, 255, 255, 255]] },
  thermal: { name: 'Termica', stops: [[0, 0, 0, 0], [0.05, 20, 6, 40], [0.25, 90, 10, 110], [0.5, 200, 40, 60], [0.72, 250, 140, 20], [0.9, 255, 230, 90], [1, 255, 255, 240]] },
  ice: { name: 'Ghiaccio', stops: [[0, 0, 0, 0], [0.06, 8, 16, 30], [0.3, 20, 70, 120], [0.6, 60, 170, 220], [0.85, 180, 235, 255], [1, 255, 255, 255]] },
  mono: { name: 'Monocromatica', stops: [[0, 0, 0, 0], [0.05, 16, 16, 18], [0.5, 120, 124, 132], [1, 255, 255, 255]] },
  gold: { name: 'Oro', stops: [[0, 0, 0, 0], [0.05, 20, 14, 4], [0.35, 110, 70, 10], [0.65, 220, 160, 40], [0.88, 255, 225, 120], [1, 255, 255, 230]] },
};

/** Tabella di 256 colori RGBA per la palette. */
export function lut(name: string): Uint8ClampedArray {
  const st = (PALETTES[name] || PALETTES.pro).stops, out = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0; while (k < st.length - 2 && st[k + 1][0] < t) k++;
    const a = st[k], b = st[k + 1], f = Math.max(0, Math.min(1, (t - a[0]) / Math.max(1e-9, b[0] - a[0])));
    out[i * 4] = a[1] + (b[1] - a[1]) * f; out[i * 4 + 1] = a[2] + (b[2] - a[2]) * f; out[i * 4 + 2] = a[3] + (b[3] - a[3]) * f;
    out[i * 4 + 3] = i === 0 ? 0 : 255;
  }
  return out;
}

export function cssOf(l: Uint8ClampedArray, t: number) {
  const i = Math.max(1, Math.min(255, Math.round(t * 255))) * 4;
  return `rgb(${l[i]},${l[i + 1]},${l[i + 2]})`;
}

const spriteCache = new Map<string, HTMLCanvasElement>();
/** Sfera ombreggiata (luce in alto a sinistra, riflesso, bordo scuro) per le bolle dei volumi. */
export function sphere(color: [number, number, number], size = 96): HTMLCanvasElement {
  const key = color.join(',') + '|' + size;
  const hit = spriteCache.get(key); if (hit) return hit;
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d')!, r = size / 2 - 1, [R, G, B] = color;
  const mix = (k: number, a = 1) => `rgba(${Math.round(R * k)},${Math.round(G * k)},${Math.round(B * k)},${a})`;
  const lite = (k: number) => `rgb(${Math.round(R + (255 - R) * k)},${Math.round(G + (255 - G) * k)},${Math.round(B + (255 - B) * k)})`;
  // corpo
  const body = g.createRadialGradient(size * 0.36, size * 0.32, r * 0.05, size / 2, size / 2, r);
  body.addColorStop(0, lite(0.75)); body.addColorStop(0.25, lite(0.25)); body.addColorStop(0.65, mix(0.85)); body.addColorStop(1, mix(0.35));
  g.fillStyle = body; g.beginPath(); g.arc(size / 2, size / 2, r, 0, Math.PI * 2); g.fill();
  // luce riflessa in basso a destra
  const rim = g.createRadialGradient(size * 0.68, size * 0.74, 0, size * 0.68, size * 0.74, r * 0.55);
  rim.addColorStop(0, lite(0.35).replace('rgb', 'rgba').replace(')', ',0.35)')); rim.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rim; g.beginPath(); g.arc(size / 2, size / 2, r, 0, Math.PI * 2); g.fill();
  // riflesso speculare
  const spec = g.createRadialGradient(size * 0.34, size * 0.28, 0, size * 0.34, size * 0.28, r * 0.32);
  spec.addColorStop(0, 'rgba(255,255,255,0.95)'); spec.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = spec; g.beginPath(); g.arc(size / 2, size / 2, r, 0, Math.PI * 2); g.fill();
  // bordo
  g.strokeStyle = mix(0.3, 0.9); g.lineWidth = Math.max(1, size / 48); g.beginPath(); g.arc(size / 2, size / 2, r - g.lineWidth / 2, 0, Math.PI * 2); g.stroke();
  spriteCache.set(key, c);
  return c;
}

export const BUY: [number, number, number] = [22, 200, 120];
export const SELL: [number, number, number] = [235, 60, 72];
export const MIXC: [number, number, number] = [150, 150, 160];

export function fmtQ(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(1) + 'G';
  if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(0) + 'K';
  if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(2);
}
