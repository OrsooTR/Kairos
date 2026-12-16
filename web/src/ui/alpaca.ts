/* Collegamento ad Alpaca: chiavi di un conto paper gratuito per la catena delle opzioni GLD. */
import { api } from '../api';
import { el } from '../util';
import { toast } from './overlays';

/** Riquadro con lo stato del collegamento e, se manca, i campi per incollare le chiavi. */
export function alpacaBox(onChange?: () => void): HTMLElement {
  const box = el('div', { class: 'alp' });
  let busy = false;
  const key = el('input', { class: 'inp', type: 'password', placeholder: 'API Key ID', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const sec = el('input', { class: 'inp', type: 'password', placeholder: 'Secret Key', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const draw = async () => {
    let st: { configured: boolean; env: string; key_hint: string } | null = null;
    try { st = await api.alpaca(); } catch { /* server vecchio */ }
    if (st?.configured) {
      box.replaceChildren(
        el('div', { class: 'm' }, `Collegato · conto ${st.env === 'live' ? 'reale' : 'paper'} · chiave ${st.key_hint}…`),
        el('div', { class: 'm' }, 'Le chiavi sono salvate solo su questo PC, in config.json.'),
        el('button', { class: 'btn sm', onclick: async () => { await api.alpacaOff(); toast('Alpaca scollegato', 'Le opzioni usano di nuovo la OCC (solo open interest).'); draw(); onChange?.(); } }, 'Scollega'));
      return;
    }
    const go = async () => {
      if (busy || !key.value.trim() || !sec.value.trim()) return;
      busy = true; btn.textContent = 'Verifica…';
      try {
        const r = await api.alpacaOn(key.value.trim(), sec.value.trim());
        key.value = ''; sec.value = '';
        toast('Alpaca collegato', `Conto ${r.env === 'live' ? 'reale' : 'paper'}: catena GLD con IV e greche attiva.`, 'ok', 6000);
        draw(); onChange?.();
      } catch (e: any) {
        toast('Alpaca non collegato', String(e.message || e).replace(/^\d+ /, '').slice(0, 200), 'err', 9000);
      } finally { busy = false; btn.textContent = 'Collega Alpaca'; }
    };
    const btn = el('button', { class: 'btn primary', onclick: go }, 'Collega Alpaca');
    sec.onkeydown = (e: KeyboardEvent) => { if (e.key === 'Enter') go(); };
    box.replaceChildren(
      el('div', { class: 'm', style: 'font-family:var(--sans);line-height:1.45' },
        '1. Crea un conto paper gratuito su app.alpaca.markets (solo email, nessun deposito).', el('br'),
        '2. Nella dashboard paper: API Keys → Generate New Keys.', el('br'),
        '3. Incolla qui Key ID e Secret e premi Collega. Restano solo su questo PC.'),
      key, sec, btn);
  };
  draw();
  return box;
}
