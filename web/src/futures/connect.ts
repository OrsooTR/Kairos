/* Collegamento dei feed futures: piattaforme (Rithmic, Tradovate, ProjectX, IB, Sierra/DTC) e prop firm.
   Le password e le chiavi vanno solo nei campi di Kairos e restano cifrate su questo PC. */
import { el } from '../util';
import { toast } from '../ui/overlays';
import { fstore, fut, type ConnKind, type Prop } from './store';

const LOGO: Record<string, string> = { rithmic: 'R', tradovate: 'T', projectx: 'X', ibkr: 'IB', dtc: 'SC', demo: 'D', cqg: 'C' };

/** Elenco delle connessioni salvate con stato, latenza e comandi. */
export function connList(onChange?: () => void): HTMLElement {
  const box = el('div', { class: 'fc-list' });
  const draw = () => {
    const s = fstore.snap, saved = s.saved || [];
    const rows = saved.map(c => {
      const live = s.conns.find(x => x.id === c.id);
      const st = live?.state || 'off';
      return el('div', { class: 'fc-row' },
        el('span', { class: 'fc-logo k-' + c.kind }, LOGO[c.kind] || '?'),
        el('div', { class: 'fc-main' },
          el('div', {}, el('b', {}, c.label || c.kind), el('span', { class: 'fc-kind' }, ' · ' + c.kind.toUpperCase())),
          el('div', { class: 'meta' }, el('span', { class: 'dot ' + st }), st === 'live' ? `collegato${live?.latency_ms != null ? ` · ${Math.round(live.latency_ms)} ms` : ''}${live?.depth ? ' · book L2' : ''}${live?.trade ? ' · ordini' : ' · solo dati'}` :
            st === 'connecting' ? 'collegamento…' : (live?.message || 'non collegato'))),
        el('button', { class: 'btn sm', title: 'Ricollega', onclick: async () => { await fut.reconnect(c.id); draw(); onChange?.(); } }, '↻'),
        el('button', { class: 'btn sm', title: 'Rimuovi la connessione (le credenziali salvate vengono cancellate)', onclick: async () => {
          if (!confirm(`Rimuovere la connessione ${c.label || c.kind}? Le credenziali salvate su questo PC vengono cancellate.`)) return;
          await fut.disconnect(c.id); draw(); onChange?.();
        } }, '✕'));
    });
    box.replaceChildren(...(rows.length ? rows : [el('div', { class: 'muted', style: 'padding:6px 2px' }, 'Nessun feed collegato.')]));
  };
  draw();
  const off = fstore.on(draw);
  new MutationObserver(() => { if (!box.isConnected) off(); }).observe(document.body, { childList: true, subtree: true });
  return box;
}

/** Scelta della piattaforma o della prop e modulo di accesso. */
export async function connectForm(onDone?: () => void): Promise<HTMLElement> {
  const root = el('div', { class: 'fc' });
  let data: { kinds: ConnKind[]; props: Prop[]; pending: { kind: string; label: string; desc: string; via: string }[] };
  try { data = await fut.kinds(); } catch { root.append(el('div', { class: 'muted' }, 'Server Kairos non raggiungibile.')); return root; }
  const formBox = el('div', { class: 'fc-form' });
  const propSel = el('select', { class: 'inp' }, el('option', { value: '' }, 'Prop firm o broker…'), ...data.props.map((p, i) => el('option', { value: String(i) }, p.name))) as HTMLSelectElement;
  const cards = el('div', { class: 'fc-cards' });
  let cur: ConnKind | null = null;
  const pick = (k: ConnKind, preset: Record<string, string> = {}, note = '', label = '') => {
    cur = k;
    cards.querySelectorAll('.fc-card').forEach(c => c.classList.toggle('on', (c as HTMLElement).dataset.k === k.kind));
    const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
    const mk = (f: any) => {
      let inp: HTMLInputElement | HTMLSelectElement;
      if (f.opts) inp = el('select', { class: 'inp' }, ...f.opts.map(([v, l]: [string, string]) => el('option', { value: v }, l))) as HTMLSelectElement;
      else inp = el('input', { class: 'inp', type: f.secret ? 'password' : 'text', autocomplete: 'off', spellcheck: 'false', placeholder: f.def || '' }) as HTMLInputElement;
      inp.value = preset[f.k] ?? f.def ?? '';
      inputs.set(f.k, inp);
      return el('label', { class: 'field' }, el('span', {}, f.l), inp);
    };
    const main = k.fields.filter(f => !f.adv), adv = k.fields.filter(f => f.adv);
    const nameInp = el('input', { class: 'inp', type: 'text', value: label || k.label, placeholder: 'Nome della connessione' }) as HTMLInputElement;
    const auto = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
    const err = el('div', { class: 'fc-err' });
    const go = el('button', { class: 'btn primary' }, 'Collega') as HTMLButtonElement;
    go.onclick = async () => {
      const params: Record<string, string> = {};
      inputs.forEach((v, key) => { if (v.value.trim()) params[key] = v.value.trim(); });
      const missing = main.filter(f => !f.opts && !params[f.k] && !f.l.includes('se richiest'));
      if (missing.length) { err.textContent = 'Mancano: ' + missing.map(f => f.l).join(', '); return; }
      go.disabled = true; go.textContent = 'Collegamento…'; err.textContent = '';
      try {
        await fut.connect(k.kind, params, nameInp.value.trim() || k.label, auto.checked);
        toast('Feed collegato', nameInp.value || k.label, 'ok', 3000);
        inputs.forEach((v, key) => { if ((v as HTMLInputElement).type === 'password') v.value = ''; else if (key) { /* resta */ } });
        onDone?.();
      } catch (e: any) { err.textContent = String(e.message || e); }
      go.disabled = false; go.textContent = 'Collega';
    };
    formBox.replaceChildren(
      el('div', { class: 'fc-desc' }, el('b', {}, k.label), el('div', { class: 'muted' }, k.desc)),
      note ? el('div', { class: 'fc-note' }, note) : el('span'),
      el('div', { class: 'fc-fields' }, el('label', { class: 'field' }, el('span', {}, 'Nome'), nameInp), ...main.map(mk)),
      adv.length ? el('details', { class: 'fc-adv' }, el('summary', {}, 'Avanzate'), el('div', { class: 'fc-fields' }, ...adv.map(mk))) : el('span'),
      k.note ? el('div', { class: 'muted fc-hint' }, k.note) : el('span'),
      el('label', { class: 'fc-check' }, auto, ' Ricollega all\'avvio di Kairos'),
      el('div', { class: 'fc-sec muted' }, '🔒 Le credenziali restano su questo PC, cifrate con Windows (DPAPI). Kairos non le invia a nessun altro.'),
      err, el('div', { class: 'fc-go' }, go));
  };
  for (const k of data.kinds) cards.append(el('button', { class: 'fc-card', 'data-k': k.kind, onclick: () => { propSel.value = ''; pick(k); } },
    el('span', { class: 'fc-logo k-' + k.kind }, LOGO[k.kind] || '?'), el('b', {}, k.label), el('span', { class: 'muted' }, k.desc)));
  for (const p of data.pending) cards.append(el('div', { class: 'fc-card off', title: p.desc }, el('span', { class: 'fc-logo k-' + p.kind }, LOGO[p.kind] || '?'), el('b', {}, p.label), el('span', { class: 'muted' }, p.desc)));
  propSel.onchange = () => {
    const p = data.props[Number(propSel.value)]; if (!p) return;
    const k = data.kinds.find(x => x.kind === p.kind); if (k) pick(k, p.preset || {}, p.note || '', p.name);
  };
  root.append(el('div', { class: 'fc-top' }, el('div', { class: 'cap' }, 'Piattaforma dati e ordini'), el('span', { class: 'flex1' }), propSel), cards, formBox);
  const first = data.kinds.find(k => k.kind === 'rithmic') || data.kinds[0];
  if (first) pick(first);
  return root;
}
