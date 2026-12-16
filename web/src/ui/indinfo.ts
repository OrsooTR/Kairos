/* Scheda informativa di un indicatore: esempio dal vivo sul grafico con i segnali evidenziati e spiegazione tecnica. */
import { Chart } from '../chart/Chart';
import { docFor, type Highlight } from '../chart/inddocs';
import type { IndDef, Out } from '../chart/plugin';
import type { Bar, SymbolInfo } from '../types';
import { el, fmtDateTime, fmtPrice, hexA, tfLabel } from '../util';
import { modal } from './overlays';

export interface Sig { i: number; dir: 1 | -1 | 0; v: number; pane: 'main' | 'sub'; text: string }

const CAT_LABEL: Record<string, string> = { trend: 'Trend', volume: 'Volume e flusso', osc: 'Oscillatori', vol: 'Volatilità', levels: 'Livelli', orderflow: 'Order flow', context: 'Contesto', options: 'Opzioni' };

/** Trova i punti da evidenziare nell'esempio a partire dalle serie calcolate dall'indicatore. */
export function findSignals(hl: Highlight, out: Out | undefined, bars: Bar[], sub: boolean): Sig[] {
  if (!out || hl.k === 'none' || !bars.length) return [];
  const S = (k: string) => (k ? out.s[k] : out.s[out.plots.find(p => p.kind !== 'none')?.key || '']) as ArrayLike<number> | undefined;
  const ok = (v: number) => v !== undefined && isFinite(v);
  const res: Sig[] = [], pane = sub ? 'sub' : 'main';
  const n = bars.length;
  switch (hl.k) {
    case 'price': {
      const s = S(hl.s); if (!s) break;
      for (let i = 1; i < n; i++) {
        if (!ok(s[i]) || !ok(s[i - 1])) continue;
        const a = bars[i - 1].c - s[i - 1], b = bars[i].c - s[i];
        if (a <= 0 && b > 0) res.push({ i, dir: 1, v: s[i], pane: 'main', text: 'chiusura sopra la linea: il prezzo passa al lato rialzista' });
        else if (a >= 0 && b < 0) res.push({ i, dir: -1, v: s[i], pane: 'main', text: 'chiusura sotto la linea: il prezzo passa al lato ribassista' });
      }
      break;
    }
    case 'cross': {
      const a = S(hl.a), b = S(hl.b); if (!a || !b) break;
      for (let i = 1; i < n; i++) {
        if (![a[i], b[i], a[i - 1], b[i - 1]].every(ok)) continue;
        const p = a[i - 1] - b[i - 1], q = a[i] - b[i];
        if (p <= 0 && q > 0) res.push({ i, dir: 1, v: a[i], pane, text: 'incrocio al rialzo' });
        else if (p >= 0 && q < 0) res.push({ i, dir: -1, v: a[i], pane, text: 'incrocio al ribasso' });
      }
      break;
    }
    case 'bands': {
      const up = S(hl.up), dn = S(hl.dn); if (!up || !dn) break;
      for (let i = 1; i < n; i++) {
        const c = bars[i].c, pc = bars[i - 1].c;
        if (ok(up[i]) && ok(up[i - 1]) && c > up[i] && pc <= up[i - 1]) res.push({ i, dir: 1, v: bars[i].h, pane: 'main', text: 'chiusura sopra la banda superiore (estensione o forza)' });
        else if (ok(dn[i]) && ok(dn[i - 1]) && c < dn[i] && pc >= dn[i - 1]) res.push({ i, dir: -1, v: bars[i].l, pane: 'main', text: 'chiusura sotto la banda inferiore (estensione o debolezza)' });
      }
      // nessuna chiusura fuori: mostra i tocchi con l'ombra
      if (!res.length) for (let i = 1; i < n; i++) {
        if (ok(up[i]) && bars[i].h >= up[i] && !(ok(up[i - 1]) && bars[i - 1].h >= up[i - 1])) res.push({ i, dir: -1, v: up[i], pane: 'main', text: 'tocco della banda superiore' });
        else if (ok(dn[i]) && bars[i].l <= dn[i] && !(ok(dn[i - 1]) && bars[i - 1].l <= dn[i - 1])) res.push({ i, dir: 1, v: dn[i], pane: 'main', text: 'tocco della banda inferiore' });
      }
      break;
    }
    case 'levels': {
      const s = S(hl.s); if (!s) break;
      const hi = hl.hi ?? Infinity, lo = hl.lo ?? -Infinity;
      for (let i = 1; i < n; i++) {
        if (!ok(s[i]) || !ok(s[i - 1])) continue;
        if (hi === lo) {
          if (s[i - 1] <= hi && s[i] > hi) res.push({ i, dir: 1, v: s[i], pane, text: `passa sopra ${hi}` });
          else if (s[i - 1] >= hi && s[i] < hi) res.push({ i, dir: -1, v: s[i], pane, text: `passa sotto ${hi}` });
        } else {
          if (s[i - 1] > hi && s[i] <= hi) res.push({ i, dir: -1, v: s[i], pane, text: `rientra sotto ${hi} dalla zona alta` });
          else if (s[i - 1] < lo && s[i] >= lo) res.push({ i, dir: 1, v: s[i], pane, text: `rientra sopra ${lo} dalla zona bassa` });
        }
      }
      break;
    }
    case 'zero': {
      const s = S(hl.s); if (!s) break;
      for (let i = 1; i < n; i++) {
        if (!ok(s[i]) || !ok(s[i - 1])) continue;
        if (s[i - 1] <= 0 && s[i] > 0) res.push({ i, dir: 1, v: s[i], pane, text: 'diventa positivo' });
        else if (s[i - 1] >= 0 && s[i] < 0) res.push({ i, dir: -1, v: s[i], pane, text: 'diventa negativo' });
      }
      break;
    }
    case 'spike': {
      const s = S(hl.s), m = S(hl.ma); if (!s || !m) break;
      for (let i = 1; i < n; i++) {
        if (!ok(s[i]) || !ok(m[i]) || m[i] <= 0) continue;
        if (s[i] > hl.x * m[i] && !(ok(s[i - 1]) && s[i - 1] > hl.x * m[i - 1])) {
          const up = bars[i].c >= bars[i].o;
          res.push({ i, dir: up ? 1 : -1, v: s[i], pane, text: `${(s[i] / m[i]).toFixed(1)}× la media su una barra ${up ? 'rialzista' : 'ribassista'}` });
        }
      }
      break;
    }
    case 'extreme': {
      const s = S(hl.s); if (!s) break;
      const w = 12;
      for (let i = w; i < n - w; i++) {
        if (!ok(s[i])) continue;
        let mx = true, mn = true;
        for (let j = i - w; j <= i + w && (mx || mn); j++) { if (j === i || !ok(s[j])) continue; if (s[j] >= s[i]) mx = false; if (s[j] <= s[i]) mn = false; }
        if (mx) res.push({ i, dir: -1, v: s[i], pane, text: 'massimo locale' });
        else if (mn) res.push({ i, dir: 1, v: s[i], pane, text: 'minimo locale' });
      }
      break;
    }
  }
  return res;
}

export interface InfoOpts { def: IndDef; inputs?: Record<string, any>; style?: any; sym: SymbolInfo | null; tf: number; theme: string; onAdd?: () => void; onSettings?: () => void; }

export function indInfo(o: InfoOpts) {
  const { def } = o, doc = docFor(def.id, def.desc, def.pane);
  const inputs: Record<string, any> = { ...Object.fromEntries(def.inputs.map(x => [x.key, (x as any).def])), ...(o.inputs || {}) };
  const sub = def.pane === 'sub';

  const chartBox = el('div', { class: 'ii-chart' });
  const sigList = el('div', { class: 'ii-sigs' });
  const what = doc.hl.k === 'none' ? doc.hl.look : (doc.hl as any).what || '';
  const sec = (t: string, body: string, cls = '') => el('div', { class: 'ii-sec ' + cls }, el('div', { class: 'ii-h' }, t), el('div', { class: 'ii-p' }, body));
  const params = def.inputs.filter(x => (x as any).type !== 'color' && !(x as any).hidden).map(x => {
    const v = inputs[x.key];
    const shown = typeof v === 'boolean' ? (v ? 'sì' : 'no') : v === '' || v === undefined ? '—' : String(v);
    return el('div', { class: 'ii-par' }, el('span', { class: 'k' }, (x as any).label || x.key), el('span', { class: 'v num' }, shown), (x as any).hint ? el('span', { class: 'hint' }, (x as any).hint) : null);
  });
  const text = el('div', { class: 'ii-text' },
    sec('Come funziona', doc.how),
    sec('Come usarlo', doc.use),
    sec('Attenzione', doc.care, 'warn'),
    params.length ? el('div', { class: 'ii-sec' }, el('div', { class: 'ii-h' }, 'Parametri'), el('div', { class: 'ii-pars' }, ...params)) : null);

  const head = el('div', { class: 'modal-h pk-h' },
    el('span', { class: 'ii-badge' }, 'i'), el('span', {}, def.name),
    el('span', { class: 'pk-sub' }, [CAT_LABEL[def.cat] || def.cat, sub ? 'riquadro sotto il grafico' : 'sul grafico dei prezzi'].filter(Boolean).join(' · ')),
    el('span', { class: 'flex1' }),
    o.onAdd ? el('button', { class: 'btn sm primary', onclick: () => { bg.remove(); o.onAdd!(); } }, '+ Aggiungi al grafico') : null,
    o.onSettings ? el('button', { class: 'btn sm', onclick: () => { bg.remove(); o.onSettings!(); } }, '⚙ Impostazioni') : null,
    el('button', { class: 'x', title: 'Chiudi', onclick: () => bg.remove() }, '✕'));
  const caption = el('div', { class: 'ii-cap' },
    el('span', { class: 'ii-dot' }), el('span', {}, doc.hl.k === 'none' ? 'Cosa osservare: ' + what : `Evidenziato: ${what}`),
    el('span', { class: 'flex1' }), el('span', { class: 'muted' }, `${o.sym?.name || ''} · ${tfLabel(o.tf)} · dati reali`));
  const left = el('div', { class: 'ii-left' }, caption, chartBox, sigList);
  const box = el('div', { class: 'ii' }, left, text);
  const bg = modal(head, box, undefined, 1260);
  bg.querySelector('.modal')!.classList.add('xl', 'ii-modal');

  if (!o.sym) { chartBox.append(el('div', { class: 'muted', style: 'padding:30px' }, 'Apri un simbolo per vedere l\'esempio.')); return; }
  let sigs: Sig[] = [], lastN = -1, lastLen = -1;
  const chart: Chart = new Chart(chartBox, {
    onChange: () => {}, onActivate: () => {}, onAlertCreate: () => {}, onAlertMove: () => {}, onIndSettings: () => {}, onToolDone: () => {},
    drawingsFor: () => [], getMagnet: () => false,
    onOverlay: (c, g) => {
      const ind = c.inds[0]; if (!ind?.out) return;
      if (c.bars.length !== lastLen || ind.out !== (chart as any)._lastOut) {
        (chart as any)._lastOut = ind.out; lastLen = c.bars.length;
        sigs = findSignals(doc.hl, ind.out, c.bars, sub);
        if (sigs.length !== lastN) { lastN = sigs.length; listSigs(); }
      }
      const th = c.theme, from = Math.max(0, Math.floor(c.from)), to = Math.min(c.bars.length - 1, Math.ceil(c.to));
      const vis = sigs.filter(s => s.i >= from && s.i <= to);
      const sp = c.panes.find(p => p.id === ind.pane) || c.main;
      const bottom = c.h - c.timeH;
      const shown = vis.slice(-12);
      shown.forEach((s, k) => {
        const x = c.xi(s.i), col = s.dir > 0 ? th.up : s.dir < 0 ? th.down : th.accent;
        // colonna verticale su tutti i riquadri
        g.fillStyle = hexA(col, 0.09); g.fillRect(x - Math.max(3, c.bs / 2), 0, Math.max(6, c.bs), bottom);
        // punto sulla serie
        const p = s.pane === 'sub' ? sp : c.main;
        const y = c.py(p, s.v);
        if (isFinite(y)) {
          g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.stroke();
          g.fillStyle = hexA(col, 0.25); g.fill();
        }
        // numero sul grafico dei prezzi, sopra o sotto la candela
        const b = c.bars[s.i], up = s.dir >= 0;
        const by = up ? c.ym(b.l) + 16 : c.ym(b.h) - 16;
        const num = String(shown.length - k);
        g.fillStyle = col; g.beginPath(); g.arc(x, by, 8, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#000'; g.font = '700 10px Inter, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, x, by + 0.5);
        g.beginPath(); g.moveTo(x, up ? by - 8 : by + 8); g.lineTo(x - 4, up ? by - 12 : by + 12); g.lineTo(x + 4, up ? by - 12 : by + 12); g.closePath(); g.fill();
      });
      if (!vis.length && doc.hl.k !== 'none') {
        g.fillStyle = hexA(th.text3, 0.9); g.font = '600 11px Inter, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
        g.fillText('Nessun segnale nell\'intervallo visibile: trascina il grafico o scegli un segnale dall\'elenco', 12, c.main.top + c.main.height - 24);
      }
    },
  });
  chart.setTheme(o.theme);
  chart.restore({ sym: o.sym.key, tf: o.tf, type: 'candles', paneRatios: { p_info: 0.6 }, inds: [{ uid: 'info', id: def.id, inputs, pane: sub ? 'p_info' : 'main', hidden: false, style: o.style || {} }] } as any, o.sym);
  chart.legend.style.pointerEvents = 'none';
  // gli indicatori disegnati (profili, sessioni, mappe) si leggono meglio con piu' contesto
  if (doc.hl.k === 'none') chart.bs = 4;
  const obs = new MutationObserver(() => { if (!document.body.contains(bg)) { chart.destroy(); obs.disconnect(); } });
  obs.observe(document.body, { childList: true });

  function focusBar(i: number) {
    const visible = chart.plotW / chart.bs;
    chart.ro = Math.max(-visible * 0.9, chart.bars.length - 1 - i - visible * 0.35);
    chart.invalidate();
  }
  function listSigs() {
    const dig = o.sym?.digits ?? 2;
    const recent = sigs.slice(-8).reverse();
    sigList.replaceChildren(
      el('div', { class: 'ii-sh' }, el('span', {}, doc.hl.k === 'none' ? 'Indicatore disegnato' : `Ultimi segnali (${sigs.length} nello storico caricato)`), el('span', { class: 'flex1' }), doc.hl.k === 'none' ? null : el('span', { class: 'muted' }, 'clic per andare alla barra')),
      ...(doc.hl.k === 'none'
        ? [el('div', { class: 'ii-empty' }, 'Questo indicatore disegna zone e livelli invece di serie con segnali: osservali direttamente sul grafico qui sopra.')]
        : recent.length ? recent.map(s => el('div', { class: 'ii-sig', onclick: () => focusBar(s.i) },
          el('span', { class: 'ii-arrow ' + (s.dir > 0 ? 'up' : s.dir < 0 ? 'down' : '') }, s.dir > 0 ? '▲' : s.dir < 0 ? '▼' : '●'),
          el('span', { class: 'num muted' }, fmtDateTime(chart.bars[s.i].t, chart.tf)),
          el('span', { class: 'num' }, fmtPrice(chart.bars[s.i].c, dig)),
          el('span', { class: 'ii-st' }, s.text)))
          : [el('div', { class: 'ii-empty' }, 'Nessun segnale nello storico caricato con i parametri attuali.')]));
  }
  listSigs();
}
