/* Ingresso di Kairos Futures: senza un feed collegato non si entra. Mostra le connessioni salvate (che si
   ricollegano da sole) e il modulo per collegare una piattaforma o una prop. */
import { el } from '../util';
import { connectForm, connList } from './connect';
import { fstore } from './store';

export async function futuresGate(root: HTMLElement, back: () => void): Promise<void> {
  try { await fstore.load(); } catch { /* il server risponde dopo */ }
  if (fstore.live.length) return;
  return new Promise(resolve => {
    const waiting = el('div', { class: 'fg-wait' });
    const formHost = el('div', { class: 'fg-form' });
    const page = el('div', { class: 'fg' },
      el('div', { class: 'fg-head' },
        el('img', { src: '/logo-k.png', class: 'brand-k' }), el('div', { class: 'fg-brand' }, 'KAIROS ', el('span', {}, 'FUTURES')),
        el('span', { class: 'flex1' }), el('button', { class: 'btn', onclick: back }, '← Torna a Kairos')),
      el('div', { class: 'fg-body' },
        el('div', { class: 'fg-side' },
          el('div', { class: 'fg-title' }, 'Collega il tuo data feed'),
          el('div', { class: 'muted fg-sub' }, 'Kairos Futures lavora sul feed della tua prop o del tuo broker: book di livello 2, trade con il lato dell\'aggressore e ordini diretti, senza passare da altre piattaforme. Serve almeno un feed collegato per entrare.'),
          el('div', { class: 'cap', style: 'margin:16px 0 6px' }, 'Connessioni salvate'), connList(), waiting,
          el('div', { class: 'fg-points' },
            ...[['Ordini a zero lag', 'connessioni dirette sempre aperte con la piattaforma: il ritardo resta solo quello di rete verso l\'exchange'],
              ['Tutte le entrate', 'mercato, limite, stop, stop limite, MIT, LIT, trailing, iceberg, OCO e bracket ATM con più target, breakeven e trailing'],
              ['Conti protetti', 'gli ordini sui conti reali e funded restano bloccati finché non li sblocchi tu nelle impostazioni'],
              ['Heatmap sul book L2', 'la heatmap della liquidità costruita sul book del tuo feed, livello per livello']].map(([a, b]) => el('div', {}, el('b', {}, a), el('span', { class: 'muted' }, ' · ' + b))))),
        formHost));
    root.replaceChildren(page);
    connectForm(() => check()).then(f => formHost.append(f));
    const check = () => {
      const saved = fstore.snap.saved || [];
      const pend = saved.filter(c => (fstore.snap.conns.find(x => x.id === c.id)?.state || 'off') === 'connecting').length;
      waiting.textContent = pend ? (pend > 1 ? `Ricollego ${pend} connessioni salvate…` : 'Ricollego la connessione salvata…') : '';
      if (fstore.live.length) { off(); clearInterval(t); resolve(); }
    };
    const off = fstore.on(check);
    const t = setInterval(() => fstore.load().then(check).catch(() => {}), 1500);
    check();
  });
}
