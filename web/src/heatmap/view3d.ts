/* Paesaggio 3D della liquidita': tempo, prezzo e quantita' nel book come rilievo, con le bolle dei volumi come sfere,
   best bid/ask che corrono sul terreno e rotazione libera. Nessuna libreria: proiezione prospettica e pittore. */
import type { HeatData } from './data';
import { BUY, SELL, fmtQ, lut, sphere } from './render';

interface Scene {
  nt: number; np: number; z: Float32Array; top: number; t0: number; dt: number; p0: number; dp: number;
  bid: Float64Array; ask: Float64Array; trades: { i: number; j: number; b: number; s: number }[]; digits: number;
}
type P = { x: number; y: number; d: number };

export class Heat3D {
  host: HTMLElement; cv: HTMLCanvasElement; g: CanvasRenderingContext2D;
  data: HeatData;
  yaw = -0.62; pitch = 0.78; zoom = 1.05; spin = false;
  scene: Scene | null = null;
  palette = 'bookmap'; gamma = 0.9; heightK = 1; bubbles = true;
  private ro: ResizeObserver; private raf = 0; private dirty = true;
  private drag: { x: number; y: number; yaw: number; pitch: number } | null = null;
  private w = 0; private h = 0;
  private hover: { x: number; y: number } | null = null;

  constructor(host: HTMLElement, data: HeatData) {
    this.host = host; this.data = data;
    this.cv = host.appendChild(document.createElement('canvas')); this.cv.className = 'hm-3d';
    this.g = this.cv.getContext('2d')!;
    this.ro = new ResizeObserver(() => { this.dirty = true; }); this.ro.observe(host);
    const c = this.cv;
    c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); this.drag = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch }; });
    c.addEventListener('pointermove', e => {
      const r = c.getBoundingClientRect(); this.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (!this.drag) { this.dirty = true; return; }
      this.yaw = this.drag.yaw + (e.clientX - this.drag.x) * 0.007;
      this.pitch = Math.max(0.12, Math.min(1.45, this.drag.pitch + (e.clientY - this.drag.y) * 0.005));
      this.dirty = true;
    });
    c.addEventListener('pointerup', () => { this.drag = null; });
    c.addEventListener('pointerleave', () => { this.hover = null; this.dirty = true; });
    c.addEventListener('wheel', e => { e.preventDefault(); this.zoom = Math.max(0.5, Math.min(3, this.zoom * Math.exp(-e.deltaY * 0.0012))); this.dirty = true; }, { passive: false });
    c.addEventListener('dblclick', () => { this.yaw = -0.62; this.pitch = 0.78; this.zoom = 1.05; this.dirty = true; });
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      if (this.spin && !this.drag) { this.yaw += 0.003; this.dirty = true; }
      if (this.dirty) { this.dirty = false; this.draw(); }
    };
    this.raf = requestAnimationFrame(loop);
  }
  destroy() { cancelAnimationFrame(this.raf); this.ro.disconnect(); this.cv.remove(); }
  invalidate() { this.dirty = true; }

  /** Ricostruisce la scena dalla finestra visibile della vista 2D. */
  build(t0: number, t1: number, pLo: number, pHi: number, digits: number) {
    const srcs = this.data.srcs.filter(s => s.on && s.bucket); if (!srcs.length) { this.scene = null; return; }
    const nt = 120, np = 72, dt = (t1 - t0) / nt, dp = (pHi - pLo) / np;
    const z = new Float32Array(nt * np), bid = new Float64Array(nt).fill(NaN), ask = new Float64Array(nt).fill(NaN);
    const tr = new Map<number, { i: number; j: number; b: number; s: number }>();
    for (const s of srcs) {
      const tmp = new Float32Array(nt * np), cnt = new Float32Array(nt), bucket = s.bucket;
      for (const c of s.cols(t0, t1)) {
        const i = Math.floor((c.t - t0) / dt); if (i < 0 || i >= nt) continue;
        cnt[i]++;
        for (let k = 0; k < c.lv.length; k++) {
          const q = c.lv[k]; if (!q) continue;
          const j = Math.floor(((c.base + k) * bucket - pLo) / dp); if (j < 0 || j >= np) continue;
          tmp[i * np + j] += q;
        }
        bid[i] = isNaN(bid[i]) ? c.bid : Math.max(bid[i], c.bid); ask[i] = isNaN(ask[i]) ? c.ask : Math.min(ask[i], c.ask);
        for (let k = 0; k < c.ti.length; k++) {
          const j = Math.floor((c.ti[k] * bucket - pLo) / dp); if (j < 0 || j >= np) continue;
          const key = i * 1000 + j, a = tr.get(key); if (a) { a.b += c.tb[k]; a.s += c.ts[k]; } else tr.set(key, { i, j, b: c.tb[k], s: c.ts[k] });
        }
      }
      for (let i = 0; i < nt; i++) if (cnt[i]) for (let j = 0; j < np; j++) z[i * np + j] += tmp[i * np + j] / cnt[i];
    }
    // riempi le colonne vuote con la precedente (il book resta finche' non cambia)
    for (let i = 1; i < nt; i++) {
      let empty = true; for (let j = 0; j < np; j++) if (z[i * np + j]) { empty = false; break; }
      if (empty) { z.copyWithin(i * np, (i - 1) * np, i * np); if (isNaN(bid[i])) { bid[i] = bid[i - 1]; ask[i] = ask[i - 1]; } }
    }
    const vals = Array.from(z).filter(v => v > 0).sort((a, b) => a - b);
    const top = vals[Math.floor((vals.length - 1) * 0.997)] || 1;
    this.scene = { nt, np, z, top, t0, dt, p0: pLo, dp, bid, ask, trades: [...tr.values()], digits };
    this.dirty = true;
  }

  private h01(v: number) { const s = this.scene!; return Math.pow(Math.min(1, v / s.top), this.gamma * 0.8); }

  private proj(x: number, y: number, z: number): P {
    const ca = Math.cos(this.yaw), sa = Math.sin(this.yaw), cb = Math.cos(this.pitch), sb = Math.sin(this.pitch);
    const x1 = x * ca - y * sa, y1 = x * sa + y * ca;
    const z0 = z - 0.25;
    const y2 = y1 * cb - z0 * sb, z2 = y1 * sb + z0 * cb;
    const f = 4.2 / (4.2 + y2), s = Math.min(this.w, this.h * 1.4) * 0.42 * this.zoom;
    return { x: this.w / 2 + x1 * s * f, y: this.h / 2 + 30 - z2 * s * f, d: y2 };
  }

  draw() {
    const c = this.cv, dpr = devicePixelRatio || 1, r = this.host.getBoundingClientRect();
    this.w = Math.max(50, Math.floor(r.width)); this.h = Math.max(50, Math.floor(r.height));
    if (c.width !== this.w * dpr || c.height !== this.h * dpr) { c.width = this.w * dpr; c.height = this.h * dpr; c.style.width = this.w + 'px'; c.style.height = this.h + 'px'; }
    const g = this.g; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = g.createLinearGradient(0, 0, 0, this.h); bg.addColorStop(0, '#070a12'); bg.addColorStop(1, '#020305');
    g.fillStyle = bg; g.fillRect(0, 0, this.w, this.h);
    const s = this.scene;
    if (!s) { g.fillStyle = '#8b93a1'; g.font = '12px Inter, sans-serif'; g.textAlign = 'center'; g.fillText('In attesa dei dati del book…', this.w / 2, this.h / 2); return; }
    const L = lut(this.palette), H = 0.75 * this.heightK;
    const X = (i: number) => (i / (s.nt - 1)) * 2 - 1, Y = (j: number) => ((j / (s.np - 1)) * 2 - 1) * 0.72;
    // vertici proiettati
    const pts: P[] = new Array(s.nt * s.np);
    const hz = new Float32Array(s.nt * s.np);
    for (let i = 0; i < s.nt; i++) for (let j = 0; j < s.np; j++) { const k = i * s.np + j; hz[k] = this.h01(s.z[k]) * H; pts[k] = this.proj(X(i), Y(j), hz[k]); }
    // pavimento e cornice
    const corner = [this.proj(-1, -0.72, 0), this.proj(1, -0.72, 0), this.proj(1, 0.72, 0), this.proj(-1, 0.72, 0)];
    g.fillStyle = 'rgba(30,40,60,0.25)'; g.strokeStyle = 'rgba(140,160,190,0.25)'; g.lineWidth = 1;
    g.beginPath(); corner.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); g.fill(); g.stroke();
    // quadrilateri ordinati dal piu' lontano
    const quads: { d: number; k: number }[] = [];
    for (let i = 0; i < s.nt - 1; i++) for (let j = 0; j < s.np - 1; j++) {
      const k = i * s.np + j;
      const v = Math.max(hz[k], hz[k + 1], hz[k + s.np], hz[k + s.np + 1]);
      if (v < 0.004) continue;
      quads.push({ d: (pts[k].d + pts[k + s.np + 1].d) / 2, k });
    }
    quads.sort((a, b) => b.d - a.d);
    for (const { k } of quads) {
      const a = pts[k], b = pts[k + s.np], cc = pts[k + s.np + 1], d = pts[k + 1];
      const v = (hz[k] + hz[k + 1] + hz[k + s.np] + hz[k + s.np + 1]) / 4 / H;
      // ombreggiatura dalla pendenza (luce da sinistra in alto)
      const gx = (hz[k + s.np] - hz[k]) * 40, gy = (hz[k + 1] - hz[k]) * 40;
      const shade = Math.max(0.45, Math.min(1.25, 0.95 - gx * 0.5 + gy * 0.35));
      const li = Math.max(1, Math.round(Math.min(1, v) * 255)) * 4;
      g.fillStyle = `rgb(${Math.min(255, L[li] * shade)},${Math.min(255, L[li + 1] * shade)},${Math.min(255, L[li + 2] * shade)})`;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(cc.x, cc.y); g.lineTo(d.x, d.y); g.closePath(); g.fill();
    }
    // best bid / ask sul terreno
    const surf = (i: number, p: number) => {
      const j = Math.max(0, Math.min(s.np - 1, (p - s.p0) / s.dp));
      const j0 = Math.floor(j), k = i * s.np + j0;
      return hz[k] || 0;
    };
    for (const [arr, col] of [[s.bid, '#2EE59D'], [s.ask, '#FF5D6C']] as const) {
      g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); let on = false;
      for (let i = 0; i < s.nt; i++) {
        const p = arr[i]; if (!(p > 0)) { on = false; continue; }
        const jj = ((p - s.p0) / s.dp / (s.np - 1)) * 2 - 1;
        const q = this.proj(X(i), jj * 0.72, surf(i, p) + 0.01);
        if (!on) { g.moveTo(q.x, q.y); on = true; } else g.lineTo(q.x, q.y);
      }
      g.stroke();
    }
    // sfere dei volumi
    if (this.bubbles && s.trades.length) {
      const vols = s.trades.map(t => t.b + t.s).sort((a, b) => a - b);
      const thr = vols[Math.floor((vols.length - 1) * 0.6)], vmax = vols[Math.floor((vols.length - 1) * 0.995)] || 1;
      const sp = s.trades.filter(t => t.b + t.s >= thr).map(t => {
        const x = X(t.i + 0.5), y = ((t.j + 0.5) / (s.np - 1) * 2 - 1) * 0.72, v = t.b + t.s;
        const rr = 0.012 + 0.05 * Math.sqrt(Math.min(1.5, v / vmax));
        const p = this.proj(x, y, (hz[t.i * s.np + t.j] || 0) + rr * 1.2);
        const e = this.proj(x + rr, y, (hz[t.i * s.np + t.j] || 0) + rr * 1.2);
        return { p, r: Math.max(2, Math.abs(e.x - p.x)), t, v };
      }).sort((a, b) => b.p.d - a.p.d);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const b of sp) {
        const col = b.t.b >= b.t.s ? BUY : SELL;
        g.fillStyle = 'rgba(0,0,0,0.3)'; g.beginPath(); g.ellipse(b.p.x + b.r * 0.2, b.p.y + b.r * 0.9, b.r * 0.8, b.r * 0.25, 0, 0, Math.PI * 2); g.fill();
        g.drawImage(sphere(col), b.p.x - b.r, b.p.y - b.r, b.r * 2, b.r * 2);
        if (b.r > 12) { g.font = `700 ${Math.min(12, b.r * 0.5)}px Inter, sans-serif`; g.fillStyle = '#fff'; g.fillText(fmtQ(b.v), b.p.x, b.p.y); }
      }
    }
    // etichette degli assi
    g.font = '10px "JetBrains Mono", Consolas, monospace'; g.fillStyle = '#8b93a1'; g.textAlign = 'center';
    for (let k = 0; k <= 4; k++) {
      const j = k / 4, p = s.p0 + j * (s.np - 1) * s.dp, q = this.proj(1.08, (j * 2 - 1) * 0.72, 0);
      g.fillText(p.toFixed(s.digits), q.x, q.y);
    }
    for (let k = 0; k <= 4; k++) {
      const i = k / 4, t = s.t0 + i * s.nt * s.dt, q = this.proj(i * 2 - 1, -0.86, 0), d = new Date(t);
      g.fillText(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`, q.x, q.y);
    }
    g.textAlign = 'left'; g.fillStyle = '#6b7380'; g.font = '700 9px Inter, sans-serif';
    g.fillText('TRASCINA PER RUOTARE · ROTELLA PER LO ZOOM · DOPPIO CLIC PER RIPRISTINARE', 12, this.h - 12);
  }
}
