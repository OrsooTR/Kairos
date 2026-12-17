/* Impostazioni di un indicatore: parametri di calcolo, stile di ogni serie, tabella sul grafico, visibilita' per timeframe, preset. */
import type { Chart } from '../chart/Chart';
import { loadPreset, savePreset } from '../chart/Chart';
import type { IndStyle, PlotStyle } from '../chart/plugin';
import { TF_GROUPS } from '../chart/plugin';
import { el } from '../util';
import { closeModals, modal, toast } from './overlays';
import { DEC } from '../i18n';

const SWATCHES = ['#E8EAED', '#9AA3AF', '#5B8CFF', '#22C3D6', '#3FA9F5', '#2BD99F', '#8BD94F', '#FFD166', '#FF9F1C', '#FF6B6B', '#E040FB', '#B388FF'];
const KINDS: [string, string][] = [['line', 'Linea'], ['step', 'Gradini'], ['area', 'Area'], ['hist', 'Istogramma'], ['dots', 'Punti'], ['cross', 'Croci']];
const DASHES: [string, string][] = [['solid', '────'], ['dashed', '─ ─ ─'], ['dotted', '·······']];

export interface SettingsCtx { info?: (c: Chart, uid: string) => void; panel?: (c: Chart, panel: string, uid: string) => void; alert: (c: Chart, uid: string) => void; editor: (id: string) => void; }

export function indSettings(c: Chart, u: string, ctx: SettingsCtx) {
  const ind = c.inds.find(i => i.uid === u); if (!ind) return;
  const def = ind.def;
  let tab = 'par';
  const body = el('div', { class: 'iset' });
  const tabs = el('div', { class: 'vol-tabs iset-tabs' });
  const view = el('div', { class: 'iset-view' });
  const T: [string, string][] = [['par', 'Parametri'], ['sty', 'Stile'], ['tbl', 'Tabella'], ['vis', 'Visibilità']];
  const drawTabs = () => {
    tabs.innerHTML = '';
    for (const [k, l] of T) tabs.append(el('button', { class: 'vt' + (tab === k ? ' on' : ''), onclick: () => { tab = k; drawTabs(); draw(); } }, l));
  };
  const st = (): IndStyle => c.inds.find(i => i.uid === u)?.style || {};
  const setSt = (p: Partial<IndStyle>) => { c.setIndStyle(u, p); };

  const colorPick = (val: string, on: (v: string) => void) => {
    const wrap = el('div', { class: 'cpick' });
    const nat = el('input', { class: 'color-inp', type: 'color', value: /^#[0-9a-f]{6}$/i.test(val) ? val : '#5B8CFF', oninput: (e: any) => { on(e.target.value); mark(e.target.value); } });
    const sw = SWATCHES.map(col => el('button', { class: 'sw', style: `background:${col}`, title: col, onclick: () => { on(col); (nat as HTMLInputElement).value = col; mark(col); } }));
    const mark = (v: string) => sw.forEach(b => b.classList.toggle('on', b.title.toLowerCase() === v.toLowerCase()));
    mark(val);
    wrap.append(nat, ...sw);
    return wrap;
  };

  const draw = () => {
    view.innerHTML = '';
    const inst = c.inds.find(i => i.uid === u); if (!inst) return;
    if (tab === 'par') {
      if (!def.inputs.length) { view.append(el('div', { class: 'muted pad' }, 'Questo indicatore non ha parametri di calcolo. Lo aspetto si cambia in "Stile".')); return; }
      let lastGroup = '';
      const grid = el('div', { class: 'iset-grid' });
      for (const inp of def.inputs) {
        if (inp.group && inp.group !== lastGroup) { grid.append(el('div', { class: 'iset-sec' }, inp.group)); lastGroup = inp.group; }
        const v = inst.inputs[inp.key];
        const apply = (val: any) => c.updateIndicator(u, { [inp.key]: val });
        let field: HTMLElement;
        if (inp.type === 'bool') field = el('label', { class: 'chk iset-full' }, el('input', { type: 'checkbox', checked: v, onchange: (e: any) => apply(e.target.checked) }), inp.label);
        else if (inp.type === 'select') {
          if (inp.options!.length <= 4 && inp.options!.every(o => o.length <= 22)) {
            const seg = el('div', { class: 'seg' });
            const mk = () => { seg.innerHTML = ''; for (const o of inp.options!) seg.append(el('button', { class: o === (c.inds.find(i => i.uid === u)?.inputs[inp.key]) ? 'on' : '', onclick: () => { apply(o); mk(); } }, o)); };
            mk();
            field = el('div', { class: 'field iset-full' }, el('span', {}, inp.label), seg);
          } else field = el('label', { class: 'field iset-full' }, el('span', {}, inp.label), el('select', { class: 'inp', onchange: (e: any) => apply(e.target.value) }, ...inp.options!.map(o => el('option', { value: o, selected: o === v }, o))));
        } else if (inp.type === 'color') field = el('div', { class: 'field iset-full' }, el('span', {}, inp.label), colorPick(v, apply));
        else {
          const range = inp.min !== undefined && inp.max !== undefined && (inp.max - inp.min) / (inp.step || 1) <= 400;
          const n = el('input', { class: 'inp num', type: 'number', value: v, step: inp.step ?? (inp.type === 'int' ? 1 : 'any'), min: inp.min, max: inp.max });
          const r = range ? el('input', { type: 'range', class: 'rng', value: v, step: inp.step ?? 1, min: inp.min, max: inp.max }) as HTMLInputElement : null;
          const set = (x: string) => { const f = parseFloat(x); if (isFinite(f)) { const val = inp.type === 'int' ? Math.round(f) : f; apply(val); (n as HTMLInputElement).value = String(val); if (r) r.value = String(val); } };
          n.addEventListener('change', (e: any) => set(e.target.value));
          r?.addEventListener('input', () => set(r.value));
          field = el('label', { class: 'field' + (r ? ' iset-full' : '') }, el('span', {}, inp.label), r ? el('div', { class: 'rng-row' }, r, n) : n);
        }
        if (inp.hint) field.append(el('div', { class: 'hint' }, inp.hint));
        grid.append(field);
      }
      view.append(grid);
    } else if (tab === 'sty') {
      const s = st();
      const plots = inst.out?.plots || [];
      if (plots.length) {
        view.append(el('div', { class: 'iset-sec' }, 'Serie'));
        const tbl = el('div', { class: 'iset-plots' });
        for (const pl of plots) {
          const o: PlotStyle = s.plots?.[pl.key] || {};
          const setP = (p: Partial<PlotStyle>) => { c.setPlotStyle(u, pl.key, p); };
          const row = el('div', { class: 'ip-row' + (o.hide ? ' off' : '') },
            el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: !o.hide, onchange: (e: any) => { setP({ hide: !e.target.checked }); row.classList.toggle('off', !e.target.checked); } }), el('span', { class: 'ip-name' }, pl.label || pl.key)),
            colorPick(o.color || (/^#/.test(pl.color) ? pl.color : '#9AA3AF'), v => setP({ color: v })),
            el('select', { class: 'inp sm', title: 'Tipo', onchange: (e: any) => setP({ kind: e.target.value }) }, ...KINDS.map(([k, l]) => el('option', { value: k, selected: (o.kind || pl.kind) === k }, l))),
            (() => { const W = [0.5, 1, 1.5, 2, 2.5, 3, 4], cur = o.width ?? pl.width ?? 1.5, best = W.reduce((a, b) => (Math.abs(b - cur) < Math.abs(a - cur) ? b : a));
              return el('select', { class: 'inp sm', title: 'Spessore', onchange: (e: any) => setP({ width: parseFloat(e.target.value) }) }, ...W.map(w => el('option', { value: w, selected: best === w }, String(w).replace('.', DEC) + ' px'))); })(),
            el('select', { class: 'inp sm', title: 'Tratto', onchange: (e: any) => setP({ dash: e.target.value }) }, ...DASHES.map(([k, l]) => el('option', { value: k, selected: (o.dash || (pl.dash?.length ? (pl.dash[0] < 2 ? 'dotted' : 'dashed') : 'solid')) === k }, l))),
          );
          tbl.append(row);
        }
        view.append(tbl);
      }
      view.append(el('div', { class: 'iset-sec' }, 'Aspetto generale'));
      const op = el('input', { type: 'range', class: 'rng', min: 10, max: 100, step: 5, value: Math.round((s.opacity ?? 1) * 100) }) as HTMLInputElement;
      const opv = el('span', { class: 'num muted' }, op.value + '%');
      op.oninput = () => { opv.textContent = op.value + '%'; setSt({ opacity: +op.value / 100 }); };
      const fa = el('input', { type: 'range', class: 'rng', min: 0, max: 300, step: 10, value: Math.round((s.fillAlpha ?? 1) * 100) }) as HTMLInputElement;
      const fav = el('span', { class: 'num muted' }, fa.value + '%');
      fa.oninput = () => { fav.textContent = fa.value + '%'; setSt({ fillAlpha: +fa.value / 100 }); };
      const out = inst.out;
      const g = el('div', { class: 'iset-grid' },
        el('div', { class: 'field iset-full' }, el('span', {}, 'Opacità'), el('div', { class: 'rng-row' }, op, opv)),
        out?.fills?.length ? el('div', { class: 'field iset-full' }, el('span', {}, 'Intensità dei riempimenti'), el('div', { class: 'rng-row' }, fa, fav)) : null,
        out?.fills?.length ? chk('Riempimenti tra le serie', s.fills !== false, v => setSt({ fills: v })) : null,
        out?.levels?.length ? chk('Livelli orizzontali', s.levels !== false, v => setSt({ levels: v })) : null,
        out?.bands?.length ? chk('Fasce (zone estreme)', s.bands !== false, v => setSt({ bands: v })) : null,
        plots.some(p => p.kind === 'hist') ? chk('Istogramma a 4 colori (crescente / calante)', !!s.hist4, v => setSt({ hist4: v })) : null,
        chk('Valori sull\'asse dei prezzi', s.axis !== false, v => setSt({ axis: v })),
        chk('Valori nella legenda', s.legendVals !== false, v => setSt({ legendVals: v })),
        el('label', { class: 'field' }, el('span', {}, 'Decimali'), el('select', { class: 'inp', onchange: (e: any) => setSt({ prec: +e.target.value }) },
          ...[-1, 0, 1, 2, 3, 4, 5].map(d => el('option', { value: d, selected: (s.prec ?? -1) === d }, d < 0 ? 'Automatici' : String(d))))),
      );
      view.append(g);
      view.append(el('div', { class: 'iset-actions' }, el('button', { class: 'btn', onclick: () => { c.setIndStyle(u, { plots: {}, opacity: 1, fills: true, fillAlpha: 1, levels: true, bands: true, hist4: false, axis: true, legendVals: true, prec: -1 }); draw(); } }, 'Stile originale')));
    } else if (tab === 'tbl') {
      const s = st(), pos = s.table ?? def.tableDefault ?? 'off';
      view.append(el('div', { class: 'muted pad' }, def.table ? 'Tabella con le informazioni principali di questo indicatore, disegnata sul grafico e aggiornata in tempo reale.' : 'Tabella con l\'ultimo valore di ogni serie e la variazione rispetto alla barra precedente.'));
      const corner = el('div', { class: 'corner-pick' });
      const opts: [string, string][] = [['tl', 'In alto a sinistra'], ['tr', 'In alto a destra'], ['bl', 'In basso a sinistra'], ['br', 'In basso a destra']];
      for (const [k, l] of opts) corner.append(el('button', { class: 'cp-' + k + (pos === k ? ' on' : ''), title: l, onclick: () => { setSt({ table: k as any }); draw(); } }, el('i')));
      view.append(el('div', { class: 'iset-grid' },
        el('div', { class: 'field iset-full' }, el('span', {}, 'Posizione'), el('div', { class: 'tbl-pos' }, corner,
          el('button', { class: 'btn' + (pos === 'off' ? ' primary' : ''), onclick: () => { setSt({ table: 'off' }); draw(); } }, pos === 'off' ? 'Tabella spenta' : 'Spegni tabella'))),
        el('div', { class: 'field iset-full' }, el('span', {}, 'Dimensione'), seg3([['s', 'Piccola'], ['m', 'Media'], ['l', 'Grande']], s.tableSize || 'm', v => setSt({ tableSize: v as any }))),
      ));
    } else {
      const s = st(), hid = new Set(s.tfs || []);
      view.append(el('div', { class: 'muted pad' }, 'Scegli su quali timeframe mostrare l\'indicatore. Sugli altri resta nella legenda ma non viene calcolato né disegnato.'));
      const g = el('div', { class: 'iset-grid' });
      for (const gr of TF_GROUPS) g.append(chk(gr.label, !hid.has(gr.k), v => { if (v) hid.delete(gr.k); else hid.add(gr.k); setSt({ tfs: [...hid] }); }, true));
      view.append(g);
    }
  };

  const head = el('div', { class: 'iset-head' },
    el('div', { class: 'iset-cat' }, def.cat),
    def.desc ? el('div', { class: 'iset-desc' }, def.desc) : null);
  body.append(head, tabs, view);
  drawTabs(); draw();

  const presetMenu = el('div', { class: 'preset-btns' },
    el('button', { class: 'btn', title: 'Usa parametri e stile attuali ogni volta che aggiungi questo indicatore', onclick: () => { const i = c.inds.find(x => x.uid === u)!; savePreset(def.id, { inputs: { ...i.inputs }, style: JSON.parse(JSON.stringify(i.style || {})) }); toast('Predefinito salvato', def.short || def.name, 'ok', 1800); } }, 'Salva come predefinito'),
    el('button', { class: 'btn', title: 'Torna ai valori di fabbrica', onclick: () => {
      const fresh: Record<string, any> = {}; def.inputs.forEach(x => { fresh[x.key] = x.def; });
      if (loadPreset(def.id)) savePreset(def.id, null);
      c.updateIndicator(u, fresh); c.setIndStyle(u, { plots: {}, opacity: 1, fills: true, fillAlpha: 1, levels: true, bands: true, hist4: false, axis: true, legendVals: true, prec: -1, table: undefined, tableSize: undefined, tfs: [] });
      draw(); toast('Valori di fabbrica ripristinati', def.short || def.name, '', 1800);
    } }, 'Valori di fabbrica'));

  modal(def.name, body, el('div', { class: 'modal-f' }, presetMenu, el('span', { style: 'flex:1' }),
    el('button', { class: 'btn', onclick: () => { c.removeIndicator(u); closeModals(); } }, 'Rimuovi'),
    def.id.startsWith('u_') ? el('button', { class: 'btn', onclick: () => { closeModals(); ctx.editor(def.id.slice(2)); } }, 'Modifica codice') : null,
    def.panel ? el('button', { class: 'btn', onclick: () => { closeModals(); ctx.panel?.(c, def.panel!, u); } }, '▦ Pannello dedicato') : null,
    ctx.info ? el('button', { class: 'btn', title: 'Come funziona e come si usa', onclick: () => { closeModals(); ctx.info!(c, u); } }, 'ⓘ Guida') : null,
    el('button', { class: 'btn', onclick: () => { closeModals(); ctx.alert(c, u); } }, 'Crea alert'),
    el('button', { class: 'btn primary', onclick: () => closeModals() }, 'Fatto')), 720);
}

function chk(label: string, on: boolean, set: (v: boolean) => void, full = true) {
  return el('label', { class: 'chk' + (full ? ' iset-full' : '') }, el('input', { type: 'checkbox', checked: on, onchange: (e: any) => set(e.target.checked) }), label);
}
function seg3(opts: [string, string][], cur: string, set: (v: string) => void) {
  const seg = el('div', { class: 'seg' });
  const mk = (v: string) => { seg.innerHTML = ''; for (const [k, l] of opts) seg.append(el('button', { class: k === v ? 'on' : '', onclick: () => { set(k); mk(k); } }, l)); };
  mk(cur); return seg;
}
