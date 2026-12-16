/* Vista 2D della heatmap: liquidita' nel tempo, bolle dei volumi in 3D, best bid/ask, eventi, DOM e profilo a destra,
   sottopannelli di volume/CVD, imbalance del book e liquidita' ritirata. Disegno a celle su ImageData: veloce anche
   con migliaia di colonne. */
import { EV_ICE, EV_LIQ, EV_PULL, EV_WALL, HeatData, type HCol, pickRes } from './data';
import { BUY, SELL, fmtQ, lut, sphere } from './render';

export interface HeatOpts {
  palette: string; gamma: number; cut: number; floor: number; auto: boolean; fixedMax: number; smooth: boolean; cellW: number;
  bubbles: boolean; bubbleMin: number; bubbleScale: number; bubbleLabels: boolean; bbo: boolean; ice: boolean; liq: boolean; spoof: boolean; walls: boolean;
  dom: boolean; profile: boolean; subVol: boolean; subImb: boolean; subPull: boolean; shift: number; cumDom: boolean;
  bubbleStyle: 'flat' | '3d'; v: number; levelsOnly: boolean; levelMult: number;
}
/** Impostazioni predefinite: pulita, solo liquidita', bolle piatte, best bid/ask, iceberg e un sottopannello. */
export const HM_OPTS_VERSION = 2;
export const DEFAULT_OPTS: HeatOpts = {
  palette: 'pro', gamma: 0.95, cut: 99.3, floor: 7, auto: true, fixedMax: 0, smooth: false, cellW: 2,
  bubbles: true, bubbleMin: 80, bubbleScale: 0.85, bubbleLabels: false, bbo: true, ice: false, liq: false, spoof: false, walls: false,
  dom: true, profile: false, subVol: true, subImb: false, subPull: false, shift: 0, cumDom: false,
  bubbleStyle: 'flat', v: HM_OPTS_VERSION, levelsOnly: true, levelMult: 3,
};
const UP = 'rgba(38,208,150,', DN = 'rgba(255,77,94,';
const LBL = '600 9px Inter, sans-serif', LBL_C = '#5b6472';

export interface HeatStats {
  bid: number; ask: number; spread: number; depB: number; depA: number; imb: number; buy: number; sell: number; cvd: number;
  ice: number; liqL: number; liqS: number; pulls: number; walls: number; maxBidWall: [number, number] | null; maxAskWall: [number, number] | null; trades: number;
}
export interface HeatEvent { t: number; p: number; k: number; s: number; q: number }

const AXIS_W = 70, DOM_W = 104, PROF_W = 80, TIME_H = 20, SUB_H = 64;
const FONT = '10px "JetBrains Mono", Consolas, monospace';

function niceStep(range: number, n: number) {
  const raw = range / Math.max(1, n), e = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= raw) return m * e;
  return 10 * e;
}
const pad2 = (n: number) => String(n).padStart(2, '0');
function tLabel(t: number, step: number) {
  const d = new Date(t);
  if (step >= 86400_000) return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
  if (step >= 60_000) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export class HeatView {
  host: HTMLElement; cv: HTMLCanvasElement; ov: HTMLCanvasElement; g: CanvasRenderingContext2D; o: CanvasRenderingContext2D;
  data: HeatData; opts: HeatOpts;
  w = 0; h = 0; dpr = 1;
  tEnd = Date.now(); tpp = 250; follow = true;      // tempo: ms per pixel
  winMs = 15 * 60_000; private winSet = false;
  pMid = NaN; ppp = 0.02; autoP = true;              // prezzo per pixel
  dirty = true; raf = 0; ro: ResizeObserver; tick: any;
  digits = 2;
  stats: HeatStats | null = null;
  events: HeatEvent[] = [];
  onStats: (s: HeatStats, ev: HeatEvent[]) => void = () => {};
  onView: () => void = () => {};
  private lutA = lut('bookmap'); private lutName = 'bookmap';
  private off = document.createElement('canvas');
  private grid = new Float32Array(0); private cnt = new Float32Array(0);
  private geo: any = null;
  private mouse: { x: number; y: number } | null = null;
  private drag: { x: number; y: number; tEnd: number; pMid: number; zone: string; ppp: number } | null = null;
  private loadT: any;

  constructor(host: HTMLElement, data: HeatData, opts: HeatOpts) {
    this.host = host; this.data = data; this.opts = opts;
    host.classList.add('hm-view');
    this.cv = host.appendChild(document.createElement('canvas'));
    this.ov = host.appendChild(document.createElement('canvas')); this.ov.className = 'hm-ov';
    this.g = this.cv.getContext('2d')!; this.o = this.ov.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    this.bind();
    const loop = () => { this.raf = requestAnimationFrame(loop); if (this.dirty) { this.dirty = false; this.render(); } };
    this.raf = requestAnimationFrame(loop);
    this.tick = setInterval(() => { if (this.follow) { this.tEnd = Date.now() + 40 * this.tpp; this.dirty = true; } }, 250);
  }

  destroy() { cancelAnimationFrame(this.raf); clearInterval(this.tick); this.ro.disconnect(); this.host.innerHTML = ''; }
  invalidate() { this.dirty = true; }

  resize() {
    const r = this.host.getBoundingClientRect(); this.dpr = devicePixelRatio || 1;
    if (r.width < 20 || r.height < 20) return;   // scheda nascosta: tengo le misure di prima
    this.w = Math.max(100, Math.floor(r.width)); this.h = Math.max(100, Math.floor(r.height));
    // all'apertura la finestra copre gli ultimi minuti gia' registrati, non solo da adesso
    if (!this.winSet) { this.winSet = true; this.tpp = Math.max(20, this.winMs / Math.max(60, this.layout().heatW)); this.onView(); }
    for (const c of [this.cv, this.ov]) { c.width = this.w * this.dpr; c.height = this.h * this.dpr; c.style.width = this.w + 'px'; c.style.height = this.h + 'px'; }
    this.dirty = true;
  }

  // --------------------------------------------------------------- geometria
  layout() {
    const o = this.opts;
    const right = AXIS_W + (o.dom ? DOM_W : 0) + (o.profile ? PROF_W : 0);
    let subs = [o.subVol && 'vol', o.subImb && 'imb', o.subPull && 'pull'].filter(Boolean) as string[];
    // riquadri piccoli: prima la heatmap
    if (this.h < 300) subs = []; else if (this.h < 460) subs = subs.slice(0, 1);
    const narrow = this.w < 700;
    if (narrow) { const right0 = AXIS_W + (o.dom ? 70 : 0); const heatW0 = Math.max(60, this.w - right0); const mainH0 = Math.max(80, this.h - TIME_H - subs.length * SUB_H); return { heatW: heatW0, mainH: mainH0, right: right0, subs, axisX: heatW0, domX: heatW0 + AXIS_W, profX: this.w + 10, domW: 70 }; }
    const heatW = Math.max(60, this.w - right), mainH = Math.max(80, this.h - TIME_H - subs.length * SUB_H);
    return { heatW, mainH, right, subs, axisX: heatW, domX: heatW + AXIS_W, profX: heatW + AXIS_W + (o.dom ? DOM_W : 0), domW: DOM_W };
  }
  xOf(t: number, L = this.layout()) { return L.heatW - (this.tEnd - t) / this.tpp; }
  tOf(x: number, L = this.layout()) { return this.tEnd - (L.heatW - x) * this.tpp; }
  yOf(p: number, L = this.layout()) { return L.mainH / 2 - (p - this.pMid) / this.ppp; }
  pOf(y: number, L = this.layout()) { return this.pMid + (L.mainH / 2 - y) * this.ppp; }

  get bucket() { return this.data.srcs.find(s => s.on)?.bucket || this.data.srcs[0]?.bucket || 0.01; }

  private requestData(L: ReturnType<HeatView['layout']>) {
    clearTimeout(this.loadT);
    this.loadT = setTimeout(() => {
      const t0 = this.tOf(0, L), t1 = this.tOf(L.heatW, L), res = pickRes(this.tpp * this.opts.cellW);
      this.data.ensure(t0, t1, res, this.pOf(L.mainH, L), this.pOf(0, L));
    }, 120);
  }

  // --------------------------------------------------------------- disegno
  render() {
    const g = this.g, L = this.layout(), o = this.opts;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = '#000'; g.fillRect(0, 0, this.w, this.h);
    const srcs = this.data.srcs.filter(s => s.on && s.bucket);
    if (!srcs.length) { this.msg('In attesa del book…'); return; }
    const latest = srcs.map(s => s.latest()).filter(Boolean) as HCol[];
    if (!latest.length) { this.msg('Ricostruisco il book completo: la heatmap si riempie da adesso (le sorgenti sempre attive hanno anche la storia).'); return; }
    const bucket = this.bucket;
    const lastP = latest[0].last === latest[0].last ? latest[0].last : (latest[0].bid + latest[0].ask) / 2;
    this.digits = Math.max(0, Math.min(8, ((String(+(srcs[0].meta.tick || 0.01).toFixed(10)).split('.')[1] || '').length)));
    if (!isFinite(this.pMid)) { this.pMid = lastP; this.ppp = Math.max(bucket / 4, lastP * 0.0035 / L.mainH); }
    if (this.follow) this.tEnd = Date.now() + 40 * this.tpp;
    if (this.autoP && this.follow) {
      const y = this.yOf(lastP, L);
      if (y < L.mainH * 0.25 || y > L.mainH * 0.75) this.pMid += (lastP - this.pMid) * 0.35;
    }
    if (o.palette !== this.lutName) { this.lutA = lut(o.palette); this.lutName = o.palette; }

    const cellW = Math.max(1, o.cellW), dt = this.tpp * cellW;
    const t0 = this.tOf(0, L), t1 = this.tOf(L.heatW, L);
    const nc = Math.ceil(L.heatW / cellW) + 1;
    const m = Math.max(1, Math.ceil(this.ppp / bucket - 1e-9));     // fasce per riga (almeno 1 px per riga)
    const rowP = bucket * m;
    const pLo = this.pOf(L.mainH, L), pHi = this.pOf(0, L);
    const r0 = Math.floor(pLo / rowP) - 1, nr = Math.ceil((pHi - pLo) / rowP) + 3;
    const N = nc * nr;
    if (this.grid.length < N) { this.grid = new Float32Array(N); this.cnt = new Float32Array(N); }
    const grid = this.grid; grid.fill(0, 0, N);

    // per cella di tempo: bid/ask, profondita', aggiunte/ritiri, trade per riga
    const bidC = new Float64Array(nc).fill(NaN), askC = new Float64Array(nc).fill(NaN), lastT = new Float64Array(nc).fill(-Infinity);
    const depB = new Float64Array(nc), depA = new Float64Array(nc), depN = new Float64Array(nc), pullB = new Float64Array(nc), pullA = new Float64Array(nc);
    const evs: HeatEvent[] = [];
    const tr: { c: number; p: number; b: number; s: number }[] = [];
    for (const s of srcs) {
      const primary = s === srcs[0];   // best bid/ask dalla prima venue: venue diverse hanno prezzi leggermente diversi
      const cols = s.cols(t0 - s.res, t1);
      const res = s.res, cnt = this.cnt; cnt.fill(0, 0, nc);
      const tmp = new Float32Array(N);
      for (let ci = 0; ci < cols.length; ci++) {
        const c = cols[ci];
        // ogni colonna copre fino alla successiva (lo storico vecchio e' a 5 s o 30 s), senza scavalcare i buchi lunghi
        const nx = cols[ci + 1]?.t ?? c.t + res, span = Math.max(res, Math.min(nx - c.t, 61_000));
        let c0 = Math.floor((c.t - t0) / dt), c1 = Math.floor((c.t + span - 1 - t0) / dt);
        if (c1 < 0 || c0 >= nc) continue;
        c0 = Math.max(0, c0); c1 = Math.min(nc - 1, Math.max(c0, c1));
        // liquidita'
        const base = c.base, lv = c.lv;
        for (let j = 0; j < lv.length; j++) {
          const q = lv[j]; if (!q) continue;
          const r = Math.floor((base + j) / m) - r0; if (r < 0 || r >= nr) continue;
          for (let cc = c0; cc <= c1; cc++) tmp[cc * nr + r] += q;
        }
        for (let cc = c0; cc <= c1; cc++) {
          cnt[cc] += 1;
          if (primary && c.t >= lastT[cc]) { lastT[cc] = c.t; bidC[cc] = c.bid; askC[cc] = c.ask; }
        }
        depB[c0] += c.depB; depA[c0] += c.depA; depN[c0] += 1; pullB[c0] += c.pullB; pullA[c0] += c.pullA;
        for (let j = 0; j < c.ti.length; j++) tr.push({ c: c0, p: c.ti[j] * bucket, b: c.tb[j], s: c.ts[j] });
        for (const e of c.ev) evs.push({ t: c.t, p: e.i * bucket, k: e.k, s: e.s, q: e.q });
      }
      for (let cc = 0; cc < nc; cc++) {
        const n = cnt[cc]; if (!n) continue;
        const k = cc * nr;
        for (let r = 0; r < nr; r++) if (tmp[k + r]) grid[k + r] += tmp[k + r] / n;
      }
    }

    // normalizzazione: saturazione sul percentile scelto delle celle non vuote
    let top = o.fixedMax;
    if (o.auto || !top) {
      const sample: number[] = []; const stepS = Math.max(1, Math.floor(N / 30000));
      for (let i = 0; i < N; i += stepS) if (grid[i] > 0) sample.push(grid[i]);
      sample.sort((a, b) => a - b);
      top = sample.length ? sample[Math.min(sample.length - 1, Math.floor(sample.length * o.cut / 100))] : 1;
      if (!o.auto) o.fixedMax = top;
    }
    top = Math.max(top, 1e-12);
    const floor = o.floor / 100, gam = o.gamma, LUT = this.lutA;
    if (this.off.width !== nc || this.off.height !== nr) { this.off.width = nc; this.off.height = nr; }
    const oc = this.off.getContext('2d')!, img = oc.createImageData(nc, nr), px = img.data;
    // solo livelli: in ogni colonna di tempo restano le celle che superano N volte la liquidita' tipica (mediana)
    // di quella colonna; il resto del book, il "rumore" intorno al prezzo, non si disegna. Un livello deve anche
    // restare in piedi per un po' (almeno ~2 s o 2 colonne): gli ordini lampo non contano come livelli.
    const lv = o.levelsOnly, mult = Math.max(1, o.levelMult || 3);
    let keep: Uint8Array | null = null;
    const thrC = new Float32Array(nc);
    if (lv) {
      const col = new Float32Array(nr);
      for (let c = 0; c < nc; c++) {
        const k = c * nr; let n = 0;
        for (let r = 0; r < nr; r++) { const v = grid[k + r]; if (v > 0) col[n++] = v; }
        if (!n) { thrC[c] = Infinity; continue; }
        const sub = col.subarray(0, n); sub.sort();
        thrC[c] = Math.max(sub[n >> 1] * mult, top * floor);
      }
      keep = new Uint8Array(N);
      const minCols = Math.max(2, Math.ceil(2000 / dt));
      for (let r = 0; r < nr; r++) {
        let run = 0;
        for (let c = 0; c <= nc; c++) {
          const on = c < nc && grid[c * nr + r] >= thrC[c] && grid[c * nr + r] > 0;
          if (on) { run++; continue; }
          // la serie che arriva al bordo destro (tempo reale) si tiene anche se ancora corta
          if (run && (run >= minCols || c === nc)) for (let q = c - run; q < c; q++) keep[q * nr + r] = 1;
          run = 0;
        }
      }
    }
    for (let c = 0; c < nc; c++) {
      const k = c * nr, thr = thrC[c];
      for (let r = 0; r < nr; r++) {
        const v = grid[k + r]; if (!v) continue;
        let t: number;
        if (keep) {
          if (!keep[k + r]) continue;
          // i livelli partono gia' visibili: scala dalla soglia al massimo
          t = 0.32 + 0.68 * Math.pow(Math.min(1, (v - thr) / Math.max(1e-12, top - thr)), gam);
        } else {
          t = v / top; if (t > 1) t = 1;
          t = Math.pow(t, gam); if (t < floor) continue;
        }
        const li = Math.max(1, Math.round(t * 255)) * 4, pi = ((nr - 1 - r) * nc + c) * 4;
        px[pi] = LUT[li]; px[pi + 1] = LUT[li + 1]; px[pi + 2] = LUT[li + 2]; px[pi + 3] = 255;
      }
    }
    oc.putImageData(img, 0, 0);
    const x0 = this.xOf(t0, L) - ((t0 - Math.floor(t0 / dt) * dt) / this.tpp) * 0;
    const rowPx = rowP / this.ppp, yTop = this.yOf((r0 + nr) * rowP, L);
    g.save(); g.beginPath(); g.rect(0, 0, L.heatW, L.mainH); g.clip();
    g.imageSmoothingEnabled = o.smooth;
    g.drawImage(this.off, 0, 0, nc, nr, x0, yTop, nc * cellW, nr * rowPx);

    // griglia leggera
    const pStep = niceStep(pHi - pLo, Math.max(3, L.mainH / 56));
    g.strokeStyle = 'rgba(255,255,255,0.035)'; g.lineWidth = 1; g.beginPath();
    for (let p = Math.ceil(pLo / pStep) * pStep; p <= pHi; p += pStep) { const y = Math.round(this.yOf(p, L)) + 0.5; g.moveTo(0, y); g.lineTo(L.heatW, y); }
    g.stroke();

    // best bid / best ask
    if (o.bbo) {
      for (const [arr, col] of [[bidC, UP + '0.9)'], [askC, DN + '0.9)']] as const) {
        g.strokeStyle = col; g.lineWidth = 1; g.beginPath(); let on = false;
        for (let c = 0; c < nc; c++) {
          const v = arr[c]; if (!(v > 0)) { on = false; continue; }
          const x = x0 + c * cellW, y = this.yOf(v, L);
          if (!on) { g.moveTo(x, y); on = true; } else g.lineTo(x, y);
          g.lineTo(x + cellW, y);
        }
        g.stroke();
      }
    }

    // bolle dei volumi: celle piu' larghe per non sovrapporle
    const bw = Math.max(cellW, Math.round(8 / cellW) * cellW), bk = Math.max(1, Math.round(bw / cellW));
    const bRow = Math.max(rowP, Math.ceil((this.ppp * 6) / rowP) * rowP);
    const bmap = new Map<number, { c: number; r: number; b: number; s: number }>();
    for (const x of tr) {
      const bc = Math.floor(x.c / bk), br = Math.floor(x.p / bRow), key = bc * 1e7 + br;
      const a = bmap.get(key); if (a) { a.b += x.b; a.s += x.s; } else bmap.set(key, { c: bc, r: br, b: x.b, s: x.s });
    }
    const bubbles = [...bmap.values()];
    let totB = 0, totS = 0;
    for (const b of bubbles) { totB += b.b; totS += b.s; }
    if (o.bubbles && bubbles.length) {
      const vols = bubbles.map(b => b.b + b.s).sort((a, b) => a - b);
      const thr = vols[Math.floor((vols.length - 1) * o.bubbleMin / 100)] || 0;
      const vmax = vols[Math.floor((vols.length - 1) * 0.995)] || vols[vols.length - 1] || 1;
      const maxR = Math.min(34, Math.max(8, bw * 2.2)) * o.bubbleScale;
      const lab = vols[Math.floor((vols.length - 1) * 0.96)] || Infinity;
      bubbles.sort((a, b) => a.b + a.s - (b.b + b.s));
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const b of bubbles) {
        const v = b.b + b.s; if (v < thr || v <= 0) continue;
        const rad = Math.max(2.2, maxR * Math.sqrt(Math.min(1.6, v / vmax)));
        const x = x0 + (b.c * bk + bk / 2) * cellW, y = this.yOf((b.r + 0.5) * bRow, L);
        if (x < -rad || x > L.heatW + rad || y < -rad || y > L.mainH + rad) continue;
        const fb = b.b / v, col = fb >= 0.5 ? BUY : SELL;
        if (o.bubbleStyle !== '3d') {
          // piatte: riempimento leggero del lato prevalente, bordo sottile, spicchio degli acquisti sulle bolle grandi
          const [R, G2, B2] = col;
          g.fillStyle = `rgba(${R},${G2},${B2},${0.16 + 0.22 * Math.abs(fb - 0.5) * 2})`; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
          g.lineWidth = 1; g.strokeStyle = `rgba(${R},${G2},${B2},0.95)`; g.stroke();
          if (rad >= 9) { g.strokeStyle = UP + '0.95)'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, rad + 2, -Math.PI / 2, -Math.PI / 2 + fb * Math.PI * 2); g.stroke(); }
          if (o.bubbleLabels && v >= lab && rad >= 11) { g.font = `600 ${Math.min(11, Math.max(9, rad * 0.5))}px "JetBrains Mono", monospace`; g.fillStyle = '#e9eef5'; g.fillText(fmtQ(v), x, y); }
          continue;
        }
        // ombra a terra
        g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.ellipse(x + rad * 0.18, y + rad * 0.82, rad * 0.8, rad * 0.24, 0, 0, Math.PI * 2); g.fill();
        g.drawImage(sphere(col), x - rad, y - rad, rad * 2, rad * 2);
        // anello: quota di acquisti (verde) e vendite (rosso)
        if (rad >= 6) {
          g.lineWidth = Math.max(1.5, rad * 0.14);
          g.strokeStyle = 'rgba(22,200,120,0.95)'; g.beginPath(); g.arc(x, y, rad + g.lineWidth / 2 + 0.5, -Math.PI / 2, -Math.PI / 2 + fb * Math.PI * 2); g.stroke();
          g.strokeStyle = 'rgba(235,60,72,0.95)'; g.beginPath(); g.arc(x, y, rad + g.lineWidth / 2 + 0.5, -Math.PI / 2 + fb * Math.PI * 2, Math.PI * 1.5); g.stroke();
        }
        if (o.bubbleLabels && v >= lab && rad >= 11) {
          g.font = `700 ${Math.min(12, Math.max(9, rad * 0.55))}px Inter, sans-serif`;
          g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillText(fmtQ(v), x + 0.6, y + 0.8);
          g.fillStyle = '#fff'; g.fillText(fmtQ(v), x, y);
        }
      }
    }

    // eventi: iceberg, liquidazioni, ritiri (spoofing), muri nuovi
    let evIn = evs.filter(e => e.t >= t0 && e.t <= t1);
    // muri comparsi o ritirati: solo i piu' grandi, per non coprire la heatmap
    for (const k of [EV_PULL, EV_WALL]) {
      const xs = evIn.filter(e => e.k === k);
      if (xs.length > 20) {
        const qs = xs.map(e => e.q).sort((a, b) => a - b), thr = qs[Math.floor(qs.length * 0.9)];
        const keep = new Set(xs.filter(e => e.q >= thr).sort((a, b) => b.q - a.q).slice(0, 25));
        evIn = evIn.filter(e => e.k !== k || keep.has(e));
      }
    }
    const marker = (e: HeatEvent) => {
      const x = this.xOf(e.t, L), y = this.yOf(e.p + bucket / 2, L);
      if (e.k === EV_ICE && o.ice) {
        g.strokeStyle = '#7fe3ff'; g.fillStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.closePath(); g.fill(); g.stroke();
      } else if (e.k === EV_LIQ && o.liq) {
        const col = e.s < 0 ? '#FF4D5E' : '#2EE59D', r = Math.min(10, 3 + Math.sqrt(e.q) * 1.4);
        g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); g.stroke();
        g.fillStyle = col; g.beginPath(); g.arc(x, y, 2, 0, Math.PI * 2); g.fill();
      } else if (e.k === EV_PULL && o.spoof) {
        g.strokeStyle = '#E879F9'; g.lineWidth = 1.4; g.strokeRect(x - 4, y - 4, 8, 8);
        g.beginPath(); g.moveTo(x - 2.5, y); g.lineTo(x + 2.5, y); g.stroke();
      } else if (e.k === EV_WALL && o.walls) {
        g.strokeStyle = '#FFD166'; g.lineWidth = 1.4; g.strokeRect(x - 4, y - 4, 8, 8);
        g.beginPath(); g.moveTo(x - 2.5, y); g.lineTo(x + 2.5, y); g.moveTo(x, y - 2.5); g.lineTo(x, y + 2.5); g.stroke();
      }
    };
    for (const e of evIn) marker(e);

    // linea del prezzo corrente
    const ly = Math.round(this.yOf(lastP, L)) + 0.5;
    g.strokeStyle = 'rgba(255,255,255,0.32)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, ly); g.lineTo(L.heatW, ly); g.stroke();
    g.restore();

    // ---------------------------------------------------------- colonna dei prezzi
    g.fillStyle = '#000'; g.fillRect(L.axisX, 0, this.w - L.axisX, L.mainH);
    g.fillStyle = 'rgba(255,255,255,0.09)'; g.fillRect(L.axisX, 0, 1, this.h);
    g.font = FONT; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = '#6d7684';
    const dg = pStep >= 1 ? 0 : Math.min(this.digits, Math.max(0, Math.ceil(-Math.log10(pStep))));
    for (let p = Math.ceil(pLo / pStep) * pStep; p <= pHi; p += pStep) {
      const y = this.yOf(p, L); if (y < 8 || y > L.mainH - 8) continue;
      g.fillText((p + o.shift).toFixed(dg), L.axisX + 8, y);
    }
    const tag = (p: number, bg: string, fg: string, solid: boolean) => {
      const y = Math.max(8, Math.min(L.mainH - 8, this.yOf(p, L)));
      if (solid) { g.fillStyle = bg; g.fillRect(L.axisX + 1, y - 8, AXIS_W - 2, 16); }
      else { g.fillStyle = '#000'; g.fillRect(L.axisX + 1, y - 7, AXIS_W - 2, 14); g.fillStyle = bg; g.fillRect(L.axisX + 1, y - 7, 2, 14); }
      g.fillStyle = fg; g.font = '600 10px "JetBrains Mono", Consolas, monospace'; g.fillText((p + o.shift).toFixed(this.digits), L.axisX + 7, y + 0.5);
    };
    const bid = latest[0].bid, ask = latest[0].ask;
    if (o.bbo) { tag(bid, UP + '1)', UP + '1)', false); tag(ask, DN + '1)', DN + '1)', false); }
    tag(lastP, '#E8ECF2', '#000', true);

    // ---------------------------------------------------------- DOM: book attuale per riga
    const domRows = new Map<number, number>();
    let domMax = 0;
    if (o.dom || o.walls) {
      for (const c of latest) for (let j = 0; j < c.lv.length; j++) {
        const q = c.lv[j]; if (!q) continue;
        const r = Math.floor((c.base + j) / m); domRows.set(r, (domRows.get(r) || 0) + q);
      }
      for (const [r, q] of domRows) { const p = r * rowP; if (p >= pLo && p <= pHi) domMax = Math.max(domMax, q); }
    }
    if (o.dom) {
      const x = L.domX, W = L.domW;
      g.fillStyle = '#000'; g.fillRect(x, 0, W, L.mainH);
      g.fillStyle = 'rgba(255,255,255,0.07)'; g.fillRect(x, 0, 1, L.mainH);
      let cumB = 0, cumA = 0;
      const rowsSorted = [...domRows.entries()].sort((a, b) => a[0] - b[0]);
      const cum = new Map<number, number>();
      if (o.cumDom) {
        for (let k = rowsSorted.length - 1; k >= 0; k--) { const [r, q] = rowsSorted[k]; if ((r + 1) * rowP <= bid + 1e-9) { cumB += q; cum.set(r, cumB); } }
        for (const [r, q] of rowsSorted) if (r * rowP >= ask - 1e-9) { cumA += q; cum.set(r, cumA); }
      }
      const ref = o.cumDom ? Math.max(cumB, cumA, 1e-12) : Math.max(domMax, 1e-12);
      for (const [r, q0] of rowsSorted) {
        const p = r * rowP; if (p < pLo - rowP || p > pHi) continue;
        const q = o.cumDom ? (cum.get(r) ?? q0) : q0;
        const isBid = p + rowP <= bid + bucket * 0.5;
        const yT = this.yOf(p + rowP, L), yB = this.yOf(p, L), hh = Math.max(1, yB - yT - (rowPx > 3 ? 1 : 0));
        const len = Math.min(1, q / ref) * (W - 8);
        g.fillStyle = (isBid ? UP : DN) + (q0 >= domMax * 0.6 ? '0.75)' : '0.38)');
        g.fillRect(x + 2, yT, len, hh);
        if (rowPx >= 11) { g.fillStyle = q0 >= domMax * 0.6 ? '#e9eef5' : '#9aa3b0'; g.font = '9.5px "JetBrains Mono", Consolas, monospace'; g.textAlign = 'right'; g.fillText(fmtQ(q), x + W - 4, (yT + yB) / 2); g.textAlign = 'left'; }
      }
      g.fillStyle = LBL_C; g.font = LBL; g.fillText(o.cumDom ? 'Book cumulato' : 'Book', x + 6, 10);
    }

    // ---------------------------------------------------------- profilo dei volumi scambiati nella vista
    const prof = new Map<number, [number, number]>();
    for (const x of tr) { const r = Math.floor(x.p / rowP + 1e-9); const a = prof.get(r) || [0, 0]; a[0] += x.b; a[1] += x.s; prof.set(r, a); }
    if (o.profile && L.profX < this.w) {
      const x = L.profX, W = PROF_W;
      g.fillStyle = '#000'; g.fillRect(x, 0, W, L.mainH);
      g.fillStyle = 'rgba(255,255,255,0.07)'; g.fillRect(x, 0, 1, L.mainH);
      let pm = 0, poc = 0; for (const [r, [b, s]] of prof) if (b + s > pm) { pm = b + s; poc = r; }
      for (const [r, [b, s]] of prof) {
        const p = r * rowP; if (p < pLo - rowP || p > pHi) continue;
        const yT = this.yOf(p + rowP, L), yB = this.yOf(p, L), hh = Math.max(1, yB - yT - (rowPx > 3 ? 1 : 0));
        const lb = (b / pm) * (W - 8), ls = (s / pm) * (W - 8);
        g.fillStyle = r === poc ? 'rgba(232,236,242,0.85)' : UP + '0.45)'; g.fillRect(x + 2, yT, lb, hh);
        g.fillStyle = r === poc ? 'rgba(232,236,242,0.6)' : DN + '0.45)'; g.fillRect(x + 2 + lb, yT, ls, hh);
      }
      g.fillStyle = LBL_C; g.font = LBL; g.textAlign = 'left'; g.fillText('Volume nella vista', x + 6, 10);
    }

    // muri attuali sul bordo destro della heatmap
    if (o.walls && domMax > 0) {
      const big = [...domRows.entries()].filter(([r, q]) => q >= domMax * 0.55 && r * rowP >= pLo && r * rowP <= pHi).sort((a, b) => b[1] - a[1]).slice(0, 8);
      g.font = '700 9px "JetBrains Mono", Consolas, monospace'; g.textAlign = 'right';
      const used: number[] = [];
      for (const [r, q] of big) {
        const y = this.yOf(r * rowP + rowP / 2, L), isBid = (r + 1) * rowP <= bid + bucket * 0.5;
        if (used.some(u => Math.abs(u - y) < 12)) continue;
        used.push(y);
        g.fillStyle = isBid ? 'rgba(46,229,157,0.9)' : 'rgba(255,93,108,0.9)';
        g.fillRect(L.heatW - 3, y - 1, 3, 2);
        g.fillText(fmtQ(q), L.heatW - 6, y);
      }
      g.textAlign = 'left';
    }

    // ---------------------------------------------------------- asse dei tempi
    const ty = L.mainH;
    g.fillStyle = '#000'; g.fillRect(0, ty, L.heatW, TIME_H);
    g.fillStyle = 'rgba(255,255,255,0.09)'; g.fillRect(0, ty, this.w, 1);
    const steps = [1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000, 1800000, 3600000, 7200000, 14400000, 43200000, 86400000];
    const tStep = steps.find(s => s / this.tpp >= 90) || 86400000;
    g.fillStyle = '#6d7684'; g.font = FONT; g.textAlign = 'center';
    for (let t = Math.ceil(t0 / tStep) * tStep; t <= t1; t += tStep) {
      const x = this.xOf(t, L); g.fillText(tLabel(t, tStep), x, ty + 11);
      g.fillStyle = 'rgba(255,255,255,0.035)'; g.fillRect(Math.round(x), 0, 1, L.mainH); g.fillStyle = '#6d7684';
    }

    // ---------------------------------------------------------- sottopannelli
    let sy = ty + TIME_H;
    const nb = Math.ceil(nc / bk);
    const volB = new Float64Array(nb), volS = new Float64Array(nb);
    for (const x of tr) { const k = Math.floor(x.c / bk); if (k >= 0 && k < nb) { volB[k] += x.b; volS[k] += x.s; } }
    for (const sub of L.subs) {
      g.fillStyle = '#000'; g.fillRect(0, sy, this.w, SUB_H);
      g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(0, sy, this.w, 1);
      g.save(); g.beginPath(); g.rect(0, sy, L.heatW, SUB_H); g.clip();
      const mid = sy + SUB_H / 2;
      g.font = LBL; g.textAlign = 'left'; g.fillStyle = LBL_C;
      if (sub === 'vol') {
        let mx = 0; for (let k = 0; k < nb; k++) mx = Math.max(mx, volB[k], volS[k]);
        mx = mx || 1;
        for (let k = 0; k < nb; k++) {
          const x = x0 + k * bk * cellW, w = Math.max(1, bk * cellW - 1);
          if (volB[k]) { const hh = (volB[k] / mx) * (SUB_H / 2 - 6); g.fillStyle = UP + '0.7)'; g.fillRect(x, mid - hh, w, hh); }
          if (volS[k]) { const hh = (volS[k] / mx) * (SUB_H / 2 - 6); g.fillStyle = DN + '0.7)'; g.fillRect(x, mid, w, hh); }
        }
        // CVD della vista
        let cv = 0, cmin = 0, cmaxv = 0; const cvd = new Float64Array(nb);
        for (let k = 0; k < nb; k++) { cv += volB[k] - volS[k]; cvd[k] = cv; cmin = Math.min(cmin, cv); cmaxv = Math.max(cmaxv, cv); }
        const span = Math.max(1e-9, cmaxv - cmin);
        g.strokeStyle = '#e8ecf2'; g.lineWidth = 1.2; g.beginPath();
        for (let k = 0; k < nb; k++) { const x = x0 + (k + 0.5) * bk * cellW, y = sy + SUB_H - 6 - ((cvd[k] - cmin) / span) * (SUB_H - 12); k ? g.lineTo(x, y) : g.moveTo(x, y); }
        g.stroke();
        g.fillStyle = LBL_C; g.fillText('Volume aggressivo e CVD', 6, sy + 10);
      } else if (sub === 'imb') {
        g.strokeStyle = 'rgba(255,255,255,0.12)'; g.beginPath(); g.moveTo(0, mid + 0.5); g.lineTo(L.heatW, mid + 0.5); g.stroke();
        for (let c = 0; c < nc; c++) {
          if (!depN[c]) continue;
          const b = depB[c] / depN[c], a = depA[c] / depN[c], v = (b - a) / Math.max(1e-12, b + a);
          const hh = v * (SUB_H / 2 - 5);
          g.fillStyle = v >= 0 ? 'rgba(20,200,138,0.75)' : 'rgba(240,80,95,0.75)';
          g.fillRect(x0 + c * cellW, hh >= 0 ? mid - hh : mid, cellW, Math.abs(hh));
        }
        g.fillStyle = LBL_C; g.fillText('Imbalance del book entro ±0,25%', 6, sy + 10);
      } else if (sub === 'pull') {
        let mx = 0; for (let c = 0; c < nc; c++) mx = Math.max(mx, pullB[c], pullA[c]); mx = mx || 1;
        for (let c = 0; c < nc; c++) {
          if (pullA[c]) { const hh = (pullA[c] / mx) * (SUB_H / 2 - 6); g.fillStyle = 'rgba(240,80,95,0.7)'; g.fillRect(x0 + c * cellW, mid - hh, cellW, hh); }
          if (pullB[c]) { const hh = (pullB[c] / mx) * (SUB_H / 2 - 6); g.fillStyle = 'rgba(20,200,138,0.7)'; g.fillRect(x0 + c * cellW, mid, cellW, hh); }
        }
        g.fillStyle = LBL_C; g.fillText('Liquidità ritirata: ask sopra, bid sotto', 6, sy + 10);
      }
      g.restore();
      sy += SUB_H;
    }

    // statistiche per l'intestazione
    const lc = latest;
    const dB = lc.reduce((s, c) => s + c.depB, 0), dA = lc.reduce((s, c) => s + c.depA, 0);
    let maxBid: [number, number] | null = null, maxAsk: [number, number] | null = null;
    for (const [r, q] of domRows) { const p = r * rowP; if (p < bid) { if (!maxBid || q > maxBid[1]) maxBid = [p, q]; } else if (p >= ask - 1e-9) { if (!maxAsk || q > maxAsk[1]) maxAsk = [p, q]; } }
    this.events = evIn.slice(-400);
    this.stats = {
      bid, ask, spread: ask - bid, depB: dB, depA: dA, imb: (dB - dA) / Math.max(1e-12, dB + dA), buy: totB, sell: totS, cvd: totB - totS,
      ice: evIn.filter(e => e.k === EV_ICE).length, liqL: evIn.filter(e => e.k === EV_LIQ && e.s < 0).reduce((s, e) => s + e.q, 0),
      liqS: evIn.filter(e => e.k === EV_LIQ && e.s > 0).reduce((s, e) => s + e.q, 0), pulls: evIn.filter(e => e.k === EV_PULL).length, walls: evIn.filter(e => e.k === EV_WALL).length,
      maxBidWall: maxBid, maxAskWall: maxAsk, trades: tr.length,
    };
    this.onStats(this.stats, this.events);
    this.geo = { L, t0, dt, nc, nr, r0, rowP, grid, x0, cellW, bk, bRow, bmap, bucket, prof, domRows };
    this.requestData(L);
    this.drawOverlay();
  }

  private msg(t: string) {
    const g = this.g; g.fillStyle = '#8b93a1'; g.font = '12px Inter, sans-serif'; g.textAlign = 'center'; g.fillText(t, this.w / 2, this.h / 2);
    this.o.clearRect(0, 0, this.ov.width, this.ov.height);
  }

  // --------------------------------------------------------------- mirino e tooltip
  drawOverlay() {
    const o = this.o; o.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); o.clearRect(0, 0, this.w, this.h);
    const m = this.mouse, G = this.geo; if (!m || !G) return;
    const L = G.L;
    if (m.x > L.heatW || m.y > L.mainH) {
      if (m.x > L.heatW && m.y < L.mainH) {
        o.strokeStyle = 'rgba(255,255,255,0.35)'; o.setLineDash([3, 3]); o.beginPath(); o.moveTo(0, m.y + 0.5); o.lineTo(this.w, m.y + 0.5); o.stroke(); o.setLineDash([]);
        const p = this.pOf(m.y, L), r = Math.floor(p / G.rowP + 1e-9), q = G.domRows.get(r) || 0, pr = G.prof.get(r) || [0, 0];
        this.tip(m.x - 200, m.y, [[`Prezzo`, (p + this.opts.shift).toFixed(this.digits)], ['Book ora', fmtQ(q)], ['Scambiato nella vista', `${fmtQ(pr[0])} acq · ${fmtQ(pr[1])} ven`]]);
      }
      return;
    }
    o.strokeStyle = 'rgba(255,255,255,0.22)'; o.setLineDash([]); o.lineWidth = 1; o.beginPath();
    o.moveTo(m.x + 0.5, 0); o.lineTo(m.x + 0.5, this.h); o.moveTo(0, m.y + 0.5); o.lineTo(this.w, m.y + 0.5); o.stroke(); o.setLineDash([]);
    const t = this.tOf(m.x, L), p = this.pOf(m.y, L);
    const c = Math.floor((t - G.t0) / G.dt), r = Math.floor(p / G.rowP) - G.r0;
    const liq = c >= 0 && c < G.nc && r >= 0 && r < G.nr ? G.grid[c * G.nr + r] : 0;
    const bc = Math.floor(c / G.bk), br = Math.floor(p / G.bRow), b = G.bmap.get(bc * 1e7 + br);
    const d = new Date(t);
    const rows: [string, string][] = [
      ['Ora', `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`],
      ['Prezzo', (p + this.opts.shift).toFixed(this.digits)],
      ['Liquidità', fmtQ(liq)],
    ];
    if (b) rows.push(['Scambiato', `${fmtQ(b.b)} acq · ${fmtQ(b.s)} ven`], ['Delta', fmtQ(b.b - b.s)]);
    const near = this.events.filter(e => Math.abs(this.xOf(e.t, L) - m.x) < 9 && Math.abs(this.yOf(e.p, L) - m.y) < 9);
    for (const e of near.slice(0, 3)) rows.push([['', 'Iceberg', 'Liquidazione', 'Muro ritirato', 'Muro nuovo'][e.k] || 'Evento', `${fmtQ(e.q)} ${e.k === EV_LIQ ? (e.s < 0 ? 'long' : 'short') : e.s > 0 ? 'bid' : 'ask'}`]);
    // etichette sugli assi
    o.fillStyle = '#2a313c'; o.fillRect(L.axisX + 1, m.y - 8, AXIS_W - 2, 16);
    o.fillStyle = '#e8ecf2'; o.font = '600 10px "JetBrains Mono", Consolas, monospace'; o.textBaseline = 'middle'; o.textAlign = 'left';
    o.fillText((p + this.opts.shift).toFixed(this.digits), L.axisX + 6, m.y + 0.5);
    this.tip(m.x, m.y, rows);
  }

  private tip(x: number, y: number, rows: [string, string][]) {
    const o = this.o; o.font = '11px Inter, sans-serif';
    const w = Math.max(...rows.map(([k, v]) => o.measureText(k).width + o.measureText(v).width)) + 34, h = rows.length * 16 + 10;
    let tx = x + 16, ty = y + 16; if (tx + w > this.w - 4) tx = x - w - 16; if (ty + h > this.h - 4) ty = y - h - 16;
    o.fillStyle = 'rgba(6,8,11,0.96)'; o.strokeStyle = 'rgba(255,255,255,0.12)'; o.beginPath(); o.rect(tx + 0.5, ty + 0.5, w, h); o.fill(); o.stroke();
    o.textBaseline = 'middle';
    rows.forEach(([k, v], i) => {
      const yy = ty + 13 + i * 16;
      o.textAlign = 'left'; o.fillStyle = '#8b93a1'; o.fillText(k, tx + 10, yy);
      o.textAlign = 'right'; o.fillStyle = '#E8ECF2'; o.fillText(v, tx + w - 10, yy);
    });
  }

  // --------------------------------------------------------------- interazione
  private bind() {
    const el = this.ov;
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      if (this.drag) {
        const L = this.layout(), dx = x - this.drag.x, dy = y - this.drag.y;
        if (this.drag.zone === 'axis') {
          this.ppp = Math.max(this.bucket / 40, this.drag.ppp * Math.exp(dy * 0.008)); this.autoP = false;
        } else {
          this.tEnd = this.drag.tEnd - dx * this.tpp;
          this.pMid = this.drag.pMid + dy * this.ppp;
          if (Math.abs(dy) > 3) this.autoP = false;
          if (dx > 4) this.follow = false;
          if (this.tEnd >= Date.now() + 30 * this.tpp) { this.follow = true; }
        }
        this.dirty = true; this.onView(); void L;
        return;
      }
      this.mouse = { x, y }; this.drawOverlay();
    });
    el.addEventListener('pointerleave', () => { this.mouse = null; this.drawOverlay(); });
    el.addEventListener('pointerdown', e => {
      const r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, L = this.layout();
      el.setPointerCapture(e.pointerId);
      this.drag = { x, y, tEnd: this.tEnd, pMid: this.pMid, ppp: this.ppp, zone: x > L.heatW ? 'axis' : 'heat' };
    });
    el.addEventListener('pointerup', () => { this.drag = null; });
    el.addEventListener('dblclick', () => this.reset());
    el.addEventListener('wheel', e => {
      e.preventDefault();
      const r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, L = this.layout();
      const k = Math.exp(e.deltaY * 0.0015);
      if (x > L.heatW || e.shiftKey || e.ctrlKey) {
        const p = this.pOf(y, L);
        this.ppp = Math.max(this.bucket / 40, Math.min(this.ppp * k, 1e6)); this.autoP = false;
        this.pMid = p - (L.mainH / 2 - y) * this.ppp;
      } else {
        const t = this.tOf(x, L);
        this.tpp = Math.max(20, Math.min(this.tpp * k, 3600_000));
        if (!this.follow) this.tEnd = t + (L.heatW - x) * this.tpp;
      }
      this.dirty = true; this.onView();
    }, { passive: false });
  }

  reset() { this.follow = true; this.autoP = true; this.pMid = NaN; this.dirty = true; this.onView(); }
  setWindow(ms: number) { const L = this.layout(); this.tpp = Math.max(20, ms / L.heatW); this.follow = true; this.dirty = true; this.onView(); }
  jump(t: number, p: number) {
    const L = this.layout(); this.follow = false; this.tEnd = t + (L.heatW * 0.4) * this.tpp; this.pMid = p; this.autoP = false; this.dirty = true; this.onView();
  }
}
