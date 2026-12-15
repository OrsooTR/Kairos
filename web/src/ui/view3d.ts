/* Superficie 3D su canvas: rotazione col trascinamento, zoom con la rotella, doppio clic per ripristinare,
   valori sotto il mouse. Nessuna libreria esterna: proiezione prospettica e ordinamento per profondita'. */

export interface SurfaceData {
  x: number[]; y: number[];           // assi del piano (es. moneyness, giorni alla scadenza)
  z: (number | null)[][];             // z[iy][ix]
  xLabel: string; yLabel: string; zLabel: string;
  xFmt?: (v: number) => string; yFmt?: (v: number) => string; zFmt?: (v: number) => string;
  diverging?: boolean;                // valori con segno (es. GEX): colori divergenti attorno allo zero
  bars?: boolean;                     // colonne invece di superficie
  marker?: { x: number; label: string }; // piano verticale di riferimento (es. prezzo attuale)
}

type V3 = [number, number, number];

// rampa sequenziale (blu notte -> ciano -> giallo -> bianco) e divergente (magenta <- grigio -> ciano)
const SEQ = [[18, 22, 60], [32, 90, 160], [20, 180, 190], [140, 220, 120], [250, 210, 80], [255, 245, 220]];
const DIV_NEG = [[230, 70, 140], [120, 50, 90]], DIV_POS = [[50, 110, 120], [40, 220, 200]], MID = [70, 74, 82];

function ramp(stops: number[][], t: number): number[] {
  t = Math.max(0, Math.min(1, t));
  const s = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(s)), f = s - i;
  return [0, 1, 2].map(k => stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f);
}

export class Surface3D {
  canvas: HTMLCanvasElement; g: CanvasRenderingContext2D;
  data: SurfaceData | null = null;
  yaw = -0.75; pitch = 0.62; zoom = 1;
  hover: { ix: number; iy: number } | null = null;
  private drag: { x: number; y: number; yaw: number; pitch: number } | null = null;
  private pts: { sx: number; sy: number; ix: number; iy: number }[] = [];
  private zmin = 0; private zmax = 1;
  private ro: ResizeObserver;

  constructor(parent: HTMLElement) {
    this.canvas = parent.appendChild(document.createElement('canvas'));
    this.canvas.className = 'v3d';
    this.g = this.canvas.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.canvas);
    const c = this.canvas;
    c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); this.drag = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch }; });
    c.addEventListener('pointermove', e => {
      if (this.drag) {
        this.yaw = this.drag.yaw + (e.clientX - this.drag.x) * 0.008;
        this.pitch = Math.max(0.05, Math.min(1.45, this.drag.pitch + (e.clientY - this.drag.y) * 0.006));
        this.draw(); return;
      }
      const r = c.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      let best: any = null, bd = 196;
      for (const p of this.pts) { const d = (p.sx - mx) ** 2 + (p.sy - my) ** 2; if (d < bd) { bd = d; best = p; } }
      const h = best ? { ix: best.ix, iy: best.iy } : null;
      if (h?.ix !== this.hover?.ix || h?.iy !== this.hover?.iy) { this.hover = h; this.draw(); }
    });
    c.addEventListener('pointerup', () => { this.drag = null; });
    c.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    c.addEventListener('wheel', e => { e.preventDefault(); this.zoom = Math.max(0.5, Math.min(2.6, this.zoom * Math.exp(-e.deltaY * 0.0012))); this.draw(); }, { passive: false });
    c.addEventListener('dblclick', () => { this.yaw = -0.75; this.pitch = 0.62; this.zoom = 1; this.draw(); });
  }

  set(d: SurfaceData) {
    this.data = d;
    const vals = d.z.flat().filter((v): v is number => v !== null && isFinite(v));
    this.zmin = vals.length ? Math.min(...vals) : 0; this.zmax = vals.length ? Math.max(...vals) : 1;
    if (d.diverging) { const m = Math.max(Math.abs(this.zmin), Math.abs(this.zmax)) || 1; this.zmin = -m; this.zmax = m; }
    if (this.zmax === this.zmin) this.zmax = this.zmin + 1;
    this.draw();
  }

  destroy() { this.ro.disconnect(); this.canvas.remove(); }

  private color(v: number, shade: number): string {
    const d = this.data!;
    let c: number[];
    if (d.diverging) {
      const t = v / this.zmax;
      c = t >= 0 ? ramp([MID, ...DIV_POS], t) : ramp([MID, ...DIV_NEG], -t);
    } else c = ramp(SEQ, (v - this.zmin) / (this.zmax - this.zmin));
    return `rgb(${Math.round(c[0] * shade)},${Math.round(c[1] * shade)},${Math.round(c[2] * shade)})`;
  }

  private world(ix: number, iy: number, z: number): V3 {
    const d = this.data!, nx = d.x.length - 1 || 1, ny = d.y.length - 1 || 1;
    const zn = d.diverging ? z / this.zmax * 0.5 + 0.5 : (z - this.zmin) / (this.zmax - this.zmin);
    return [ix / nx * 2 - 1, iy / ny * 2 - 1, zn * 1.1];
  }

  private project(p: V3, W: number, H: number): { sx: number; sy: number; depth: number } {
    const [x, y, z] = [p[0], p[1], p[2] - 0.5];
    const ca = Math.cos(this.yaw), sa = Math.sin(this.yaw), cb = Math.cos(this.pitch), sb = Math.sin(this.pitch);
    const x1 = x * ca - y * sa, y1 = x * sa + y * ca;
    const y2 = y1 * cb - z * sb, z2 = y1 * sb + z * cb;
    const f = 5 / (5 + y2), s = Math.min(W, H) * 0.32 * this.zoom;
    return { sx: W / 2 + x1 * s * f, sy: H / 2 + 20 - z2 * s * f, depth: y2 };
  }

  draw() {
    const c = this.canvas, dpr = devicePixelRatio || 1, r = c.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const g = this.g, W = r.width, H = r.height;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const d = this.data;
    if (!d || !d.x.length || !d.y.length) { g.fillStyle = '#4E5766'; g.font = '12px Inter, sans-serif'; g.fillText('In attesa dei dati…', 20, 30); return; }
    const P = (ix: number, iy: number, z: number) => this.project(this.world(ix, iy, z), W, H);
    const zBase = d.diverging ? 0 : this.zmin;
    g.font = '10.5px Inter, sans-serif';

    // pavimento con griglia
    const nx = d.x.length, ny = d.y.length;
    const floorZ = d.diverging ? -this.zmax : this.zmin;
    const corner = (ix: number, iy: number) => P(ix, iy, floorZ);
    g.strokeStyle = 'rgba(140,150,165,0.14)'; g.lineWidth = 1;
    const stepX = Math.max(1, Math.round(nx / 8)), stepY = Math.max(1, Math.round(ny / 8));
    g.beginPath();
    for (let ix = 0; ix < nx; ix += stepX) { const a = corner(ix, 0), b = corner(ix, ny - 1); g.moveTo(a.sx, a.sy); g.lineTo(b.sx, b.sy); }
    for (let iy = 0; iy < ny; iy += stepY) { const a = corner(0, iy), b = corner(nx - 1, iy); g.moveTo(a.sx, a.sy); g.lineTo(b.sx, b.sy); }
    g.stroke();
    // asse verticale con valori
    const fmtZ = d.zFmt || ((v: number) => v.toFixed(2));
    const ax = corner(0, ny - 1);
    g.strokeStyle = 'rgba(140,150,165,0.35)'; g.beginPath(); g.moveTo(ax.sx, ax.sy); const axTop = P(0, ny - 1, this.zmax); g.lineTo(axTop.sx, axTop.sy); g.stroke();
    g.fillStyle = '#8B95A4'; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let k = 0; k <= 4; k++) { const v = this.zmin + (this.zmax - this.zmin) * k / 4, p = P(0, ny - 1, v); g.fillText(fmtZ(v), p.sx - 6, p.sy); }

    // poligoni ordinati dal piu' lontano
    const polys: { pts: { sx: number; sy: number }[]; depth: number; fill: string; stroke: string }[] = [];
    const light: V3 = [0.35, -0.55, 0.76];
    const shadeOf = (a: V3, b: V3, c2: V3) => {
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c2[0] - a[0], c2[1] - a[1], c2[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const L = Math.hypot(n[0], n[1], n[2]) || 1;
      return 0.55 + 0.45 * Math.abs((n[0] * light[0] + n[1] * light[1] + n[2] * light[2]) / L);
    };
    if (d.bars) {
      const hw = 0.42;
      for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
        const v = d.z[iy]?.[ix]; if (v === null || v === undefined || !isFinite(v) || Math.abs(v) < this.zmax * 0.03) continue;
        const faces: [number, number][][] = [[[-hw, -hw], [hw, -hw]], [[hw, -hw], [hw, hw]], [[hw, hw], [-hw, hw]], [[-hw, hw], [-hw, -hw]]];
        const base = this.world(ix, iy, zBase), top = this.world(ix, iy, v);
        const sx = 1 / Math.max(1, nx - 1), sy = 1 / Math.max(1, ny - 1);
        const col = (dx: number, dy: number, z: number): V3 => [base[0] + dx * 2 * sx, base[1] + dy * 2 * sy, z];
        for (const [[ax1, ay1], [bx1, by1]] of faces) {
          const q = [col(ax1, ay1, base[2]), col(bx1, by1, base[2]), col(bx1, by1, top[2]), col(ax1, ay1, top[2])];
          const pp = q.map(p => this.project(p, W, H));
          polys.push({ pts: pp, depth: pp.reduce((s, p) => s + p.depth, 0) / 4, fill: this.color(v, shadeOf(q[0], q[1], q[2]) * 0.8), stroke: 'rgba(0,0,0,0.35)' });
        }
        const tq = [col(-hw, -hw, top[2]), col(hw, -hw, top[2]), col(hw, hw, top[2]), col(-hw, hw, top[2])].map(p => this.project(p, W, H));
        polys.push({ pts: tq, depth: tq.reduce((s, p) => s + p.depth, 0) / 4 - 0.001, fill: this.color(v, 1), stroke: 'rgba(0,0,0,0.35)' });
      }
    } else {
      for (let iy = 0; iy < ny - 1; iy++) for (let ix = 0; ix < nx - 1; ix++) {
        const zs = [d.z[iy]?.[ix], d.z[iy]?.[ix + 1], d.z[iy + 1]?.[ix + 1], d.z[iy + 1]?.[ix]];
        if (zs.some(v => v === null || v === undefined || !isFinite(v as number))) continue;
        const w = [this.world(ix, iy, zs[0]!), this.world(ix + 1, iy, zs[1]!), this.world(ix + 1, iy + 1, zs[2]!), this.world(ix, iy + 1, zs[3]!)];
        const pp = w.map(p => this.project(p, W, H));
        const avg = (zs[0]! + zs[1]! + zs[2]! + zs[3]!) / 4;
        polys.push({ pts: pp, depth: pp.reduce((s, p) => s + p.depth, 0) / 4, fill: this.color(avg, shadeOf(w[0], w[1], w[3])), stroke: 'rgba(0,0,0,0.28)' });
      }
    }
    // piano del prezzo attuale
    if (d.marker) {
      let mi = 0; for (let i = 1; i < nx; i++) if (Math.abs(d.x[i] - d.marker.x) < Math.abs(d.x[mi] - d.marker.x)) mi = i;
      const lo = d.diverging ? -this.zmax : this.zmin, hi = this.zmax;
      const q = [this.world(mi, 0, lo), this.world(mi, ny - 1, lo), this.world(mi, ny - 1, hi), this.world(mi, 0, hi)].map(p => this.project(p, W, H));
      polys.push({ pts: q, depth: q.reduce((s, p) => s + p.depth, 0) / 4, fill: 'rgba(255,159,28,0.08)', stroke: 'rgba(255,159,28,0.55)' });
    }
    polys.sort((a, b) => b.depth - a.depth);
    for (const p of polys) {
      g.beginPath(); p.pts.forEach((q, i) => (i ? g.lineTo(q.sx, q.sy) : g.moveTo(q.sx, q.sy))); g.closePath();
      g.fillStyle = p.fill; g.fill(); g.strokeStyle = p.stroke; g.lineWidth = 0.6; g.stroke();
    }

    // punti per il passaggio del mouse
    this.pts = [];
    for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
      const v = d.z[iy]?.[ix]; if (v === null || v === undefined || !isFinite(v)) continue;
      const p = P(ix, iy, v); this.pts.push({ sx: p.sx, sy: p.sy, ix, iy });
    }
    // etichette degli assi
    const fx = d.xFmt || ((v: number) => String(v)), fy = d.yFmt || ((v: number) => String(v));
    g.fillStyle = '#8B95A4'; g.textBaseline = 'top';
    for (let ix = 0; ix < nx; ix += stepX) { const p = corner(ix, 0); g.textAlign = 'center'; g.fillText(fx(d.x[ix]), p.sx, p.sy + 6); }
    for (let iy = 0; iy < ny; iy += stepY) { const p = corner(nx - 1, iy); g.textAlign = 'left'; g.fillText(fy(d.y[iy]), p.sx + 8, p.sy - 4); }
    g.fillStyle = '#D9DEE5'; g.font = '600 10.5px Inter, sans-serif';
    const lx = corner(Math.floor(nx / 2), 0), ly = corner(nx - 1, Math.floor(ny / 2));
    g.textAlign = 'center'; g.fillText(d.xLabel, lx.sx, lx.sy + 22);
    g.textAlign = 'left'; g.fillText(d.yLabel, ly.sx + 8, ly.sy + 12);
    g.textAlign = 'right'; g.fillText(d.zLabel, axTop.sx - 6, axTop.sy - 14);
    if (d.marker) { const p = P(Math.max(0, d.x.findIndex(v => v >= d.marker!.x)), 0, this.zmax); g.fillStyle = '#FF9F1C'; g.textAlign = 'center'; g.fillText(d.marker.label, p.sx, p.sy - 12); }

    // valore sotto il mouse
    if (this.hover) {
      const { ix, iy } = this.hover, v = d.z[iy]?.[ix];
      if (v !== null && v !== undefined) {
        const p = P(ix, iy, v);
        g.fillStyle = '#fff'; g.beginPath(); g.arc(p.sx, p.sy, 4, 0, Math.PI * 2); g.fill();
        const txt = [`${d.xLabel}: ${fx(d.x[ix])}`, `${d.yLabel}: ${fy(d.y[iy])}`, `${d.zLabel}: ${fmtZ(v)}`];
        g.font = '11px "JetBrains Mono", monospace';
        const w = Math.max(...txt.map(t => g.measureText(t).width)) + 16, bx = Math.min(W - w - 6, p.sx + 12), by = Math.max(6, p.sy - 64);
        g.fillStyle = 'rgba(5,7,10,0.94)'; g.strokeStyle = '#222934'; g.fillRect(bx, by, w, 56); g.strokeRect(bx + 0.5, by + 0.5, w - 1, 55);
        g.fillStyle = '#D9DEE5'; g.textAlign = 'left'; g.textBaseline = 'top';
        txt.forEach((t, k) => g.fillText(t, bx + 8, by + 7 + k * 15));
      }
    }
    g.fillStyle = '#4E5766'; g.font = '10px Inter, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'bottom';
    g.fillText('Trascina per ruotare · rotella per lo zoom · doppio clic per ripristinare', 10, H - 8);
  }
}

/** Grafico 2D semplice a linee/barre per smile, term structure e GEX per strike. */
export function plot2d(canvas: HTMLCanvasElement, series: { pts: [number, number][]; color: string; label?: string; bars?: boolean; width?: number }[],
  o: { xFmt?: (v: number) => string; yFmt?: (v: number) => string; vline?: { x: number; label: string; color?: string }[]; title?: string; zero?: boolean }) {
  const dpr = devicePixelRatio || 1, r = canvas.getBoundingClientRect(); if (!r.width) return;
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  const g = canvas.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height, L = 56, Rr = 12, T = o.title ? 26 : 12, B = 26;
  g.clearRect(0, 0, W, H);
  const all = series.flatMap(s => s.pts).filter(p => isFinite(p[0]) && isFinite(p[1]));
  if (!all.length) { g.fillStyle = '#4E5766'; g.font = '12px Inter'; g.fillText('Nessun dato', 20, 30); return; }
  let x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0])), y0 = Math.min(...all.map(p => p[1])), y1 = Math.max(...all.map(p => p[1]));
  if (o.zero) { y0 = Math.min(y0, 0); y1 = Math.max(y1, 0); }
  const py = (y1 - y0) * 0.08 || 1; y0 -= py; y1 += py; if (x1 === x0) x1 = x0 + 1;
  const X = (v: number) => L + (v - x0) / (x1 - x0) * (W - L - Rr), Y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  g.font = '10.5px Inter, sans-serif'; g.strokeStyle = '#11151C'; g.fillStyle = '#8B95A4';
  for (let k = 0; k <= 4; k++) {
    const v = y0 + (y1 - y0) * k / 4, y = Y(v);
    g.beginPath(); g.moveTo(L, y); g.lineTo(W - Rr, y); g.stroke();
    g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText((o.yFmt || String)(v), L - 6, y);
  }
  for (let k = 0; k <= 5; k++) { const v = x0 + (x1 - x0) * k / 5; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText((o.xFmt || String)(v), X(v), H - B + 6); }
  if (o.zero) { g.strokeStyle = '#2B323E'; g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(W - Rr, Y(0)); g.stroke(); }
  for (const s of series) {
    if (s.bars) {
      const bw = Math.max(1, (W - L - Rr) / Math.max(1, s.pts.length) * 0.7);
      for (const [x, y] of s.pts) { g.fillStyle = y >= 0 ? s.color : s.color; g.globalAlpha = 0.85; g.fillRect(X(x) - bw / 2, Math.min(Y(y), Y(0)), bw, Math.abs(Y(y) - Y(0))); }
      g.globalAlpha = 1; continue;
    }
    g.strokeStyle = s.color; g.lineWidth = s.width || 1.6; g.beginPath();
    s.pts.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); g.stroke();
  }
  const vl = [...(o.vline || [])].filter(v => v.x >= x0 && v.x <= x1).sort((a, b) => a.x - b.x);
  let lastX = -1e9, row = 0;
  for (const v of vl) {
    g.strokeStyle = v.color || '#FF9F1C'; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(X(v.x), T); g.lineTo(X(v.x), H - B); g.stroke(); g.setLineDash([]);
    row = X(v.x) - lastX < 70 ? row + 1 : 0; lastX = X(v.x);
    g.fillStyle = v.color || '#FF9F1C'; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(v.label, X(v.x) + 3, T + 12 + row * 12);
  }
  if (o.title) { g.fillStyle = '#D9DEE5'; g.font = '600 11px Inter, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(o.title, L, 6); }
  let lx = W - Rr; g.textAlign = 'right'; g.textBaseline = 'top'; g.font = '10.5px Inter, sans-serif';
  for (const s of [...series].reverse()) if (s.label) { g.fillStyle = s.color; g.fillText(s.label, lx, 6); lx -= g.measureText(s.label).width + 14; }
}
