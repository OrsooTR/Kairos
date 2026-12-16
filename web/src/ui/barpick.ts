/* Selettore del tipo di barra: tempo (secondi, minuti, ore, giorni) e barre non temporali (tick, volume, range,
   renko, delta). Ogni valore si puo' fissare tra i preferiti della barra in alto; ogni tipo ha un campo per un
   valore libero. */
import { AGG_HELP, AGG_KINDS, AGG_LABEL, AGG_PRESETS, decodeAgg, encodeAgg, type AggKind } from '../chart/agg';
import { el, parseTf, tfLabel } from '../util';

const TIME_GROUPS: [string, number[]][] = [
  ['Secondi', [1, 5, 10, 15, 30]],
  ['Minuti', [60, 120, 180, 300, 600, 900, 1800]],
  ['Ore', [3600, 7200, 14400, 28800]],
  ['Giorni', [86400, 604800]],
];

const favKey = (futures: boolean) => futures ? 'kairos.tfFav.futures' : 'kairos.tfFav';
const DEF_FAV = { markets: [60, 300, 900, 3600, 14400, 86400], futures: [60, 300, 900, encodeAgg({ kind: 'tick', size: 500 }), encodeAgg({ kind: 'range', size: 8 })] };

export function tfFavorites(futures: boolean): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(favKey(futures)) || 'null');
    if (Array.isArray(v) && v.every(x => typeof x === 'number')) return v;
  } catch { /* */ }
  return futures ? DEF_FAV.futures : DEF_FAV.markets;
}
function setFavorites(futures: boolean, v: number[]) {
  const order = (tf: number) => tf > 0 ? tf : 1e9 + -tf;   // tempo prima, poi i tipi non temporali
  try { localStorage.setItem(favKey(futures), JSON.stringify([...new Set(v)].sort((a, b) => order(a) - order(b)))); } catch { /* */ }
}

export function openBarPicker(anchor: HTMLElement, cur: number, futures: boolean, pick: (tf: number) => void, onFav: () => void) {
  document.querySelectorAll('.bp').forEach(x => x.remove());
  const pop = el('div', { class: 'bp' });
  const close = () => { pop.remove(); removeEventListener('mousedown', off, true); removeEventListener('keydown', esc, true); };
  const off = (e: MouseEvent) => { if (!pop.contains(e.target as Node)) close(); };
  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); e.stopPropagation(); } };

  const draw = () => {
    const fav = new Set(tfFavorites(futures));
    const chip = (tf: number) => {
      const b = el('button', { class: 'bp-v' + (tf === cur ? ' on' : '') + (fav.has(tf) ? ' fav' : ''), title: fav.has(tf) ? 'Fissato nella barra in alto · clic destro per toglierlo' : 'Clic destro per fissarlo nella barra in alto', onclick: () => { close(); pick(tf); } }, tfLabel(tf));
      b.oncontextmenu = (e: MouseEvent) => {
        e.preventDefault();
        const v = tfFavorites(futures);
        setFavorites(futures, fav.has(tf) ? v.filter(x => x !== tf) : [...v, tf]);
        onFav(); draw();
      };
      return b;
    };
    const custom = (ph: string, parse: (s: string) => number | null) => {
      const inp = el('input', { class: 'bp-in', placeholder: ph, spellcheck: 'false' }) as HTMLInputElement;
      inp.onkeydown = (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        const tf = parse(inp.value.trim());
        if (tf) { close(); pick(tf); } else inp.classList.add('bad');
      };
      inp.oninput = () => inp.classList.remove('bad');
      return inp;
    };
    const timeCol = el('div', { class: 'bp-col' },
      el('div', { class: 'bp-h' }, 'Tempo'),
      ...TIME_GROUPS.map(([name, tfs]) => el('div', { class: 'bp-g' }, el('div', { class: 'bp-gl' }, name), el('div', { class: 'bp-vs' }, ...tfs.map(chip)))),
      el('div', { class: 'bp-g' }, el('div', { class: 'bp-gl' }, 'Altro'), custom('7m, 2h, 45s', s => { const t = parseTf(s); return t && t > 0 ? t : null; })));
    const aggCol = el('div', { class: 'bp-col' },
      el('div', { class: 'bp-h' }, 'Non temporali'),
      ...AGG_KINDS.map((k: AggKind) => {
        const cs = decodeAgg(cur), presets = [...AGG_PRESETS[k]];
        if (cs && cs.kind === k && !presets.includes(cs.size)) presets.push(cs.size);
        for (const f of fav) { const d = decodeAgg(f); if (d && d.kind === k && !presets.includes(d.size)) presets.push(d.size); }
        presets.sort((a, b) => a - b);
        return el('div', { class: 'bp-g', title: AGG_HELP[k] },
          el('div', { class: 'bp-gl' }, AGG_LABEL[k], el('span', { class: 'bp-help' }, AGG_HELP[k])),
          el('div', { class: 'bp-vs' }, ...presets.map(size => chip(encodeAgg({ kind: k, size }))),
            custom('N', s => { const n = Math.round(+s); return n > 0 && n < 1e6 ? encodeAgg({ kind: k, size: n }) : null; })));
      }));
    pop.replaceChildren(el('div', { class: 'bp-cols' }, timeCol, aggCol),
      el('div', { class: 'bp-f' }, 'Clic destro su un valore per fissarlo o toglierlo dalla barra in alto (sottolineati quelli fissati). Le barre non temporali si costruiscono dai trade delle ultime ore; più indietro range, renko e volume sono ricostruiti dalle barre a 1 minuto.'));
  };
  draw();
  document.body.append(pop);
  const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pr.width - 8)) + 'px';
  pop.style.top = Math.min(r.bottom + 4, innerHeight - pr.height - 8) + 'px';
  setTimeout(() => { addEventListener('mousedown', off, true); addEventListener('keydown', esc, true); });
}
