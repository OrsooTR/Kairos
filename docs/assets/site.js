/* Sito di Kairos: heatmap della liquidità simulata nell'apertura, cambio di modalità degli screenshot, lingua, versione attuale. */
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ------------------------------------------------------------ heatmap dell'apertura (dati inventati, solo illustrazione)
  const cv = document.getElementById('hm');
  if (cv) {
    const g = cv.getContext('2d', { alpha: false });
    const COLW = 3, ROWS = 120, TICK = 0.25;
    // rampa Bookmap: blu notte, blu, ciano, giallo, arancio
    const stops = [[4, 8, 26], [10, 42, 110], [0, 140, 210], [0, 200, 220], [255, 224, 64], [255, 106, 26]];
    const lut = Array.from({ length: 256 }, (_, i) => {
      const t = i / 255 * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(t)), f = t - k, a = stops[k], b = stops[k + 1];
      return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)})`;
    });
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const gauss = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    let mid = 21480, drift = 0;
    const walls = new Map();            // livello di prezzo -> forza del muro
    const off = document.createElement('canvas'), og = off.getContext('2d', { alpha: false });
    let W = 0, H = 0, dpr = 1, rowH = 6, base = 0, cols = 0;
    const trail = [];                   // ultimi prezzi per la linea
    const bubbles = [];

    const resize = () => {
      dpr = Math.min(2, devicePixelRatio || 1);
      const r = cv.getBoundingClientRect(); W = Math.max(200, Math.round(r.width)); H = Math.max(200, Math.round(r.height));
      cv.width = W * dpr; cv.height = H * dpr; off.width = W; off.height = H;
      rowH = H / ROWS; base = Math.round(mid / TICK) * TICK + (ROWS / 2) * TICK;
      og.fillStyle = '#04081a'; og.fillRect(0, 0, W, H);
      cols = 0; trail.length = 0; bubbles.length = 0;
      const n = Math.ceil((W - 90) / COLW);
      for (let i = 0; i < n; i++) step(false);
      draw();
    };
    const yOf = p => (base - p) / TICK * rowH;
    const step = (live = true) => {
      // prezzo: passeggiata con un po' di inerzia, rimbalza sui muri
      // ritorno lento verso il centro della scala: il prezzo resta nella finestra
      const ctr = base - (ROWS / 2) * TICK;
      drift = drift * 0.96 + gauss() * 0.05 + (ctr - mid) / TICK * 0.0025;
      let mv = Math.round(drift + gauss() * 0.7) * TICK;
      for (const [p, s] of walls) if (s > 0.8 && Math.abs(mid + mv - p) < TICK / 2) mv = 0;
      mid += mv;
      if (yOf(mid) < H * 0.08) mid += TICK; else if (yOf(mid) > H * 0.92) mid -= TICK;
      if (rnd() < 0.05) walls.set(Math.round((mid + (rnd() < 0.5 ? -1 : 1) * (8 + rnd() * 30) * TICK) / TICK) * TICK, 0.6 + rnd() * 0.6);
      for (const [p, s] of walls) { const ns = s * (Math.abs(p - mid) < TICK ? 0.8 : 0.996); if (ns < 0.15) walls.delete(p); else walls.set(p, ns); }
      // nuova colonna a destra
      const x = W - 90 - COLW;
      og.drawImage(off, COLW, 0, W - 90 - COLW, H, 0, 0, W - 90 - COLW, H);
      for (let r = 0; r < ROWS; r++) {
        const p = base - r * TICK, d = Math.abs(p - mid) / TICK;
        let q = 0.07 + 0.36 * Math.exp(-d / 20) + 0.08 * rnd() * rnd();
        const w = walls.get(Math.round(p / TICK) * TICK); if (w) q += w;
        if (d < 1) q *= 0.4;
        og.fillStyle = lut[Math.min(255, Math.max(0, Math.round(Math.pow(Math.min(1, q), 1.15) * 255)))];
        og.fillRect(x, r * rowH, COLW, Math.ceil(rowH));
      }
      trail.push(mid); if (trail.length > (W - 90) * 0.55 / COLW) trail.shift();
      for (const b of bubbles) b.x -= COLW;
      if (rnd() < 0.22) bubbles.push({ x: x + COLW / 2, p: mid + (rnd() < 0.5 ? 0 : TICK), q: Math.pow(rnd(), 3) * 12 + 1.5, buy: mv > 0 || (mv === 0 && rnd() < 0.5) });
      while (bubbles.length && bubbles[0].x < -20) bubbles.shift();
      cols++;
    };
    const draw = () => {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.drawImage(off, 0, 0);
      // linea del prezzo
      g.strokeStyle = 'rgba(255,255,255,.92)'; g.lineWidth = 1.4; g.beginPath();
      const x0 = W - 90 - COLW * trail.length;
      trail.forEach((p, i) => { const xx = x0 + i * COLW + COLW / 2, yy = yOf(p); i ? g.lineTo(xx, yy) : g.moveTo(xx, yy); });
      g.stroke();
      for (const b of bubbles) {
        const r = b.q, y = yOf(b.p);
        g.fillStyle = b.buy ? 'rgba(31,210,134,.55)' : 'rgba(255,61,87,.55)'; g.strokeStyle = b.buy ? '#1fd286' : '#ff3d57'; g.lineWidth = 1;
        g.beginPath(); g.arc(b.x, y, r, 0, Math.PI * 2); g.fill(); g.stroke();
      }
      // book attuale a destra
      g.fillStyle = '#000'; g.fillRect(W - 90, 0, 90, H);
      for (let r = 0; r < ROWS; r++) {
        const p = base - r * TICK, d = (p - mid) / TICK; if (Math.abs(d) < 0.5) continue;
        let q = 0.08 + 0.4 * Math.exp(-Math.abs(d) / 16); const w = walls.get(Math.round(p / TICK) * TICK); if (w) q += w;
        g.fillStyle = d > 0 ? 'rgba(255,61,87,.38)' : 'rgba(31,210,134,.38)';
        g.fillRect(W - 88, r * rowH + 0.5, Math.min(80, q * 60), Math.max(1, rowH - 1));
      }
      const y = yOf(mid);
      g.fillStyle = '#e8eaed'; g.fillRect(W - 90, y - 9, 90, 18);
      g.fillStyle = '#000'; g.font = '600 11px "JetBrains Mono", monospace'; g.textBaseline = 'middle'; g.fillText(mid.toFixed(2), W - 84, y + 0.5);
    };
    let last = 0, visible = true;
    new IntersectionObserver(e => { visible = e[0].isIntersecting; }).observe(cv);
    const loop = t => {
      if (visible && !document.hidden && t - last > 90) { last = t; step(); draw(); }
      requestAnimationFrame(loop);
    };
    resize();
    addEventListener('resize', () => { clearTimeout(resize.t); resize.t = setTimeout(resize, 150); });
    if (!reduce) requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------ mercati / futures / heatmap
  const seg = document.querySelector('.seg');
  if (seg) {
    const img = document.getElementById('shot-img'), caps = document.querySelectorAll('[data-cap]'), root = document.querySelector('.modes');
    const pre = {};
    seg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      for (const x of seg.querySelectorAll('button')) x.setAttribute('aria-selected', String(x === b));
      const k = b.dataset.k;
      img.src = img.src.replace(/[^/]+\.webp$/, `${k}.webp`); img.alt = b.dataset.alt;
      root.style.setProperty('--accent', k === 'markets' ? 'var(--amber)' : 'var(--cyan)');
      caps.forEach(c => { c.hidden = c.dataset.cap !== k; });
    });
    seg.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const bs = [...seg.querySelectorAll('button')], i = bs.indexOf(document.activeElement);
      const n = bs[(i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length]; n.focus(); n.click();
    });
    // precarica gli altri screenshot quando la pagina e' ferma
    addEventListener('load', () => setTimeout(() => ['futures', 'heatmap', 'intermarket'].forEach(k => { pre[k] = new Image(); pre[k].src = img.src.replace(/[^/]+\.webp$/, `${k}.webp`); }), 800));
  }

  // ------------------------------------------------------------ lingua scelta a mano: vale anche alle prossime visite
  document.querySelectorAll('.lang a[data-lang]').forEach(a => a.addEventListener('click', () => {
    try { localStorage.setItem('kairos.lang', a.dataset.lang); } catch { /* storage bloccato: vale solo il link */ }
  }));

  // ------------------------------------------------------------ versione pubblicata sul repo (la stessa che legge il launcher)
  fetch('https://raw.githubusercontent.com/OrsooTR/Kairos/main/VERSION', { cache: 'no-store' })
    .then(r => (r.ok ? r.text() : Promise.reject()))
    .then(v => { v = v.trim(); if (/^\d+\.\d+\.\d+$/.test(v)) document.querySelectorAll('[data-version]').forEach(el => { el.textContent = v; }); })
    .catch(() => {});
  document.querySelectorAll('[data-year]').forEach(el => { el.textContent = String(new Date().getFullYear()); });
})();
