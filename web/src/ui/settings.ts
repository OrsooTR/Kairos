/* Impostazioni di Kairos: aspetto, grafico, trading, notifiche, feed e broker, scorciatoie, avanzate.
   Le preferenze dell'interfaccia restano su questo PC; quelle di trading e i collegamenti sono sul server locale. */
import { api } from '../api';
import { THEMES, type ChartTheme } from '../chart/theme';
import { connectForm, connList } from '../futures/connect';
import { fsel, fstore, fut } from '../futures/store';
import { el, tfLabel, TFS } from '../util';
import { closeModals, toast } from './overlays';
import { PREF_DEFAULTS, prefs, type Prefs } from './prefs';
import { LANGS, setLang } from '../i18n';

const BASE: Record<string, ChartTheme> = Object.fromEntries(Object.entries(THEMES).map(([k, v]) => [k, { ...v, palette: [...v.palette] }]));

function rgba(hex: string, a: number) {
  const h = hex.replace('#', ''), f = h.length === 3 ? h.split('').map(x => x + x).join('') : h.slice(0, 6), n = parseInt(f, 16);
  return isNaN(n) ? hex : `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Applica le preferenze a variabili CSS e temi dei grafici. 'futures' usa l'accento di Kairos Futures. */
export function applyPrefs(p: Prefs, futures: boolean) {
  const root = document.body.style;      // sul body: vince sui colori del tema e della modalita' futures
  const accent = futures ? p.futAccent : p.accent;
  for (const [k, v] of [['--accent', accent], ['--up', p.up], ['--down', p.down]] as const) { if (v) root.setProperty(k, v); else root.removeProperty(k); }
  if (accent) root.setProperty('--accent-soft', rgba(accent, 0.13)); else root.removeProperty('--accent-soft');
  root.setProperty('--mono', `"${p.monoFont}", "Cascadia Mono", Consolas, ui-monospace, monospace`);
  document.body.classList.toggle('dens-compact', p.density === 'compact');
  document.body.classList.toggle('dens-comfy', p.density === 'comfy');
  document.body.classList.toggle('no-anim', !p.animations);
  for (const [name, base] of Object.entries(BASE)) {
    const t: ChartTheme = { ...base, palette: [...base.palette] };
    if (accent) { t.accent = accent; t.sel = accent; if (name !== 'graphite') t.crossLabel = accent; }
    if (p.up) { t.up = t.upWick = p.up; t.volUp = rgba(p.up, 0.42); }
    if (p.down) { t.down = t.downWick = p.down; t.volDown = rgba(p.down, 0.42); }
    if (p.candleUp) t.candleUp = p.candleUp;
    if (p.candleDown) t.candleDown = p.candleDown;
    if (p.chartBg) { t.bg = p.chartBg; t.axisBg = p.chartBg; }
    t.grid = !p.showGrid ? 'rgba(0,0,0,0)' : p.gridColor || base.grid;
    if (p.watermark !== 'theme') t.watermark = p.watermark === 'on';
    t.crossDash = p.crosshair === 'solid' ? [] : p.crosshair === 'dotted' ? [1, 3] : [4, 4];
    THEMES[name] = t;
  }
}

type Row = HTMLElement;
const row = (label: string, ctrl: HTMLElement, hint = ''): Row => el('div', { class: 'st-row' }, el('div', { class: 'st-l' }, el('div', {}, label), hint ? el('div', { class: 'muted st-h' }, hint) : null), el('div', { class: 'st-c' }, ctrl));
const sect = (title: string, ...rows: (HTMLElement | null)[]) => el('div', { class: 'st-sec' }, el('div', { class: 'list-cat' }, title), ...rows.filter(Boolean) as HTMLElement[]);

function color(key: keyof Prefs, fallback: string) {
  const p = prefs.get(), v = (p[key] as string) || '';
  const inp = el('input', { type: 'color', class: 'st-color', value: v || fallback }) as HTMLInputElement;
  const reset = el('button', { class: 'btn sm', title: 'Colore del tema', onclick: () => { prefs.set({ [key]: '' } as any); inp.value = fallback; reset.style.visibility = 'hidden'; } }, '↺');
  reset.style.visibility = v ? 'visible' : 'hidden';
  inp.oninput = () => { prefs.set({ [key]: inp.value } as any); reset.style.visibility = 'visible'; };
  return el('span', { class: 'st-colbox' }, inp, reset);
}
function toggle(key: keyof Prefs, on?: (v: boolean) => void) {
  const c = el('input', { type: 'checkbox', class: 'st-tog', checked: !!prefs.get()[key] }) as HTMLInputElement;
  c.onchange = () => { prefs.set({ [key]: c.checked } as any); on?.(c.checked); };
  return c;
}
function select(key: keyof Prefs, opts: [string | number, string][], num = false) {
  const s = el('select', { class: 'inp' }, ...opts.map(([v, l]) => el('option', { value: String(v) }, l))) as HTMLSelectElement;
  s.value = String(prefs.get()[key]);
  s.onchange = () => prefs.set({ [key]: num ? Number(s.value) : s.value } as any);
  return s;
}
function range(key: keyof Prefs, min: number, max: number, step = 1, unit = '') {
  const lab = el('span', { class: 'num st-rv' });
  const r = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(prefs.get()[key]) }) as HTMLInputElement;
  const upd = () => { lab.textContent = r.value + unit; };
  r.oninput = () => { prefs.set({ [key]: Number(r.value) } as any); upd(); }; upd();
  return el('span', { class: 'st-range' }, r, lab);
}
function numBox(val: number, on: (v: number) => void, min = 0, step = 1, width = 90) {
  const i = el('input', { class: 'inp num', type: 'number', min: String(min), step: String(step), value: String(val), style: `width:${width}px` }) as HTMLInputElement;
  i.onchange = () => on(Number(i.value));
  return i;
}

export interface SettingsCtx {
  futures: boolean;
  theme: () => string; setTheme: (t: string) => void;
  magnet: () => boolean; setMagnet: (v: boolean) => void;
  tz: () => string; toggleTz: () => void;
  sync: () => { cross: boolean; symbol: boolean; tf: boolean }; setSync: (s: { cross: boolean; symbol: boolean; tf: boolean }) => void;
  resetLayout: () => void;
  openOanda: () => void;
  version: string;
}

const SECTIONS = [['look', 'Aspetto'], ['chart', 'Grafico'], ['trade', 'Trading'], ['notif', 'Notifiche'], ['feeds', 'Feed e broker'], ['keys', 'Scorciatoie'], ['adv', 'Avanzate']] as const;

export function openSettings(ctx: SettingsCtx, start: string = 'look') {
  closeModals();
  const nav = el('div', { class: 'st-nav' });
  const pane = el('div', { class: 'st-pane' });
  let cur = start;
  const show = async (id: string) => {
    cur = id;
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('on', (b as HTMLElement).dataset.id === id));
    pane.replaceChildren(el('div', { class: 'muted', style: 'padding:20px' }, 'Carico…'));
    pane.replaceChildren(...await build(id, ctx));
    pane.scrollTop = 0;
  };
  for (const [id, l] of SECTIONS) nav.append(el('button', { class: 'st-tab', 'data-id': id, onclick: () => show(id) }, l));
  const box = el('div', { class: 'st' }, nav, pane);
  const bg = el('div', { class: 'modal-bg', onmousedown: (e: MouseEvent) => { if (e.target === bg) bg.remove(); } },
    el('div', { class: 'modal st-modal' }, el('div', { class: 'modal-h' }, el('span', {}, 'Impostazioni'), el('span', { class: 'flex1' }), el('button', { class: 'x', onclick: () => bg.remove() }, '✕')), box));
  bg.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); bg.remove(); } });
  document.body.append(bg);
  show(cur);
}

async function build(id: string, ctx: SettingsCtx): Promise<HTMLElement[]> {
  const p = prefs.get();
  if (id === 'look') {
    const th = el('select', { class: 'inp' }, ...[['neutro', 'Neutro · candele bianche e grigie'], ['terminal', 'Terminal · verde e rosso'], ['graphite', 'Graphite · blu']].map(([v, l]) => el('option', { value: v }, l))) as HTMLSelectElement;
    th.value = ctx.theme(); th.onchange = () => ctx.setTheme(th.value);
    const base = BASE[ctx.theme()] || BASE.neutro;
    // lingua: nomi delle lingue sempre nella loro lingua (data-no-i18n), "automatica" segue Windows
    const lg = el('select', { class: 'inp', 'data-no-i18n': '' }, el('option', { value: '' }, 'Windows'), ...LANGS.map(l => el('option', { value: l.code }, l.name))) as HTMLSelectElement;
    fetch('/api/lang').then(r => r.json()).then(r => { lg.value = r.chosen || ''; lg.options[0].textContent = `Windows · ${LANGS.find(l => l.code === r.system)?.name || r.system}`; }).catch(() => { /* */ });
    lg.onchange = () => setLang(lg.value);
    return [
      sect('Lingua', row('Lingua dell\'interfaccia', lg, '«Windows» segue la lingua del sistema. Si cambia anche dal menu ••• del launcher')),
      sect('Tema', row('Tema di base', th, 'Colori di partenza: quelli qui sotto li sovrascrivono'),
        row('Colore d\'accento (mercati)', color('accent', '#FF9F1C')),
        row('Colore d\'accento (Kairos Futures)', color('futAccent', '#00C2FF'), 'Distingue a colpo d\'occhio la modalità futures'),
        row('Rialzo / acquisti', color('up', base.up), 'Interfaccia, volumi, order flow'), row('Ribasso / vendite', color('down', base.down))),
      sect('Grafico', row('Candele in rialzo', color('candleUp', base.candleUp || base.up)), row('Candele in ribasso', color('candleDown', base.candleDown || base.down)),
        row('Sfondo', color('chartBg', base.bg)), row('Griglia visibile', toggle('showGrid')), row('Colore della griglia', color('gridColor', base.grid)),
        row('Croce del mouse', select('crosshair', [['dashed', 'Tratteggiata'], ['dotted', 'Puntini'], ['solid', 'Continua']])),
        row('Filigrana del simbolo', select('watermark', [['theme', 'Come il tema'], ['on', 'Sì'], ['off', 'No']]))),
      sect('Interfaccia', row('Densità', select('density', [['compact', 'Compatta'], ['normal', 'Normale'], ['comfy', 'Ariosa']]), 'Altezza di righe e pulsanti'),
        row('Carattere dei numeri', select('monoFont', [['JetBrains Mono', 'JetBrains Mono'], ['Cascadia Mono', 'Cascadia Mono'], ['Consolas', 'Consolas'], ['Roboto Mono', 'Roboto Mono'], ['IBM Plex Mono', 'IBM Plex Mono']])),
        row('Animazioni e lampeggi dei prezzi', toggle('animations'))),
    ];
  }
  if (id === 'chart') {
    const mag = el('input', { type: 'checkbox', class: 'st-tog', checked: ctx.magnet() }) as HTMLInputElement; mag.onchange = () => ctx.setMagnet(mag.checked);
    const sy = ctx.sync();
    const sc = (k: 'cross' | 'symbol' | 'tf') => { const c = el('input', { type: 'checkbox', class: 'st-tog', checked: sy[k] }) as HTMLInputElement; c.onchange = () => { sy[k] = c.checked; ctx.setSync(sy); }; return c; };
    const tz = el('button', { class: 'btn sm', onclick: () => { ctx.toggleTz(); tz.textContent = ctx.tz() === 'utc' ? 'UTC' : 'Ora locale'; } }, ctx.tz() === 'utc' ? 'UTC' : 'Ora locale');
    return [
      sect('Nuovi grafici', row('Timeframe predefinito', select('defaultTf', TFS.map(t => [t, tfLabel(t)] as [number, string]), true)),
        row('Tipo di grafico', select('defaultType', [['candles', 'Candele'], ['hollow', 'Candele vuote'], ['bars', 'Barre OHLC'], ['heikin', 'Heikin Ashi'], ['line', 'Linea'], ['area', 'Area'], ['footprint', 'Footprint']])),
        row('Volume e CVD sui nuovi grafici', toggle('volumeOnNew'))),
      sect('Comportamento', row('Magnete su OHLC per i disegni', mag), row('Orari del grafico', tz),
        row('Croce sincronizzata tra i grafici', sc('cross')), row('Stesso simbolo su tutti i grafici', sc('symbol'))),
    ];
  }
  if (id === 'trade') {
    await fstore.load().catch(() => null);
    const s = fstore.snap;
    const liveF = el('input', { type: 'checkbox', class: 'st-tog danger', checked: s.allow_live }) as HTMLInputElement;
    liveF.onchange = async () => {
      if (liveF.checked) {
        const ok = prompt('Stai per permettere a Kairos di inviare ordini sui conti FUTURES reali e funded.\nOgni ordine sarà eseguito con denaro vero.\n\nScrivi REALE per confermare:') === 'REALE';
        if (!ok) { liveF.checked = false; return; }
      }
      await fut.settings({ allow_live: liveF.checked });
    };
    const b = await api.broker().catch(() => null) as any;
    const liveM = el('input', { type: 'checkbox', class: 'st-tog danger', checked: !!b?.allow_live }) as HTMLInputElement;
    liveM.onchange = async () => {
      if (liveM.checked && prompt('Ordini sui conti reali OANDA / Interactive Brokers della modalità mercati.\n\nScrivi REALE per confermare:') !== 'REALE') { liveM.checked = false; return; }
      await api.brokerLive(liveM.checked); toast(liveM.checked ? 'Conti reali sbloccati' : 'Conti reali bloccati', 'Modalità mercati', liveM.checked ? 'warn' : 'ok');
    };
    return [
      sect('Esecuzione', row('Click trading con un clic', toggle('oneClick'), 'Spento: ogni ordine dal DOM, dal grafico e dal ticket chiede conferma'),
        row('Conferma ogni ordine', toggle('confirmOrders')), row('Conferma sempre sui conti reali e funded', toggle('confirmLive'), 'Consigliato'),
        row('Trading dal grafico', toggle('chartTrade'), 'Pulsanti B e S sul mirino, Ctrl+clic compra e Ctrl+Maiusc+clic vende al prezzo: limit dalla parte favorevole, stop dalla parte opposta'),
        row('Scorciatoie di trading', toggle('hotkeys'), 'Shift+B compra, Shift+S vende a mercato, Shift+F chiude, Shift+X annulla gli ordini del contratto')),
      sect('Kairos Futures', row('Ordini sui conti reali e funded', liveF, 'Spento: ordini solo su conti simulati, demo e di valutazione'),
        row('Quantità predefinita', numBox(fsel.qty, v => { fsel.qty = v; }, 1)),
        row('Massimo contratti per ordine', numBox(s.risk.max_qty, v => fut.settings({ max_qty: v }), 1)),
        row('Limite di perdita giornaliera ($)', numBox(s.risk.daily_loss_limit, v => fut.settings({ daily_loss_limit: v }), 0, 50, 110), 'Raggiunto il limite Kairos blocca i nuovi ingressi del conto (0 = nessun limite)'),
        row('Saldo iniziale del conto simulato', numBox(50000, v => fut.settings({ sim_balance: v }), 1000, 1000, 110)),
        row('Commissione simulata per contratto ($)', numBox(0.62, v => fut.settings({ sim_commission: v }), 0, 0.01)),
        row('Righe del SuperDOM', range('domRows', 0, 80, 2), '0 = in base alla densità'), row('Centra il SuperDOM sul prezzo', toggle('domAutoCenter'))),
      sect('Modalità mercati', row('Ordini sui conti reali (OANDA, IB)', liveM, 'Spento: solo conti demo e paper')),
    ];
  }
  if (id === 'notif') {
    const perm = el('button', { class: 'btn sm', onclick: async () => { if ('Notification' in window) { const r = await Notification.requestPermission(); toast('Notifiche di Windows', r === 'granted' ? 'attive' : 'non concesse', r === 'granted' ? 'ok' : 'warn'); } } }, 'Attiva');
    return [sect('Suoni e avvisi', row('Suono alle esecuzioni', toggle('soundFills')), row('Suono degli alert', toggle('soundAlerts')),
      row('Avviso a ogni esecuzione', toggle('toastFills')), row('Volume', range('volume', 0, 100, 5, '%')),
      row('Notifiche di Windows per gli alert', perm))];
  }
  if (id === 'feeds') {
    await fstore.load().catch(() => null);
    const fbox = el('div', { class: 'st-feed' });
    const formHost = el('div');
    const addBtn = el('button', { class: 'btn', onclick: async () => { formHost.replaceChildren(await connectForm(() => formHost.replaceChildren())); } }, '+ Collega un feed futures');
    fbox.append(connList(), el('div', { style: 'margin:8px 0' }, addBtn), formHost);
    return [sect('Feed e prop futures', fbox), await brokerSection(ctx)];
  }
  if (id === 'keys') {
    const rows: [string, string][] = [
      ['Ctrl+K', 'Comandi e ricerca'], ['lettere', 'Cerca simbolo / contratto'], ['numeri + Invio', 'Timeframe (15 = 15m, 1h, 4h, 1d)'], ['Ctrl+I', 'Indicatori del grafico'], ['/', 'Tutti gli indicatori'],
      ['Ctrl+,', 'Impostazioni'], ['Ctrl+Shift+F', 'Passa da Kairos a Kairos Futures e ritorno'], ['Alt+T / H / V / R / F', 'Trend, orizzontale, verticale, rettangolo, Fibonacci'],
      ['Shift+B / Shift+S', 'Compra / vendi a mercato (scorciatoie di trading attive)'], ['Shift+F', 'Chiudi posizione e ordini del contratto'], ['Shift+X', 'Annulla gli ordini del contratto'],
      ['Clic sul SuperDOM', 'BUY/BID: limite sotto il prezzo, stop sopra · SELL/ASK al contrario'], ['Ctrl / Alt + clic sul DOM', 'Stop limite / MIT'], ['Trascina un ordine', 'Sposta l\'ordine (DOM e grafico)'],
      ['Shift + trascina', 'Righello'], ['Alt + clic', 'Alert al prezzo'], ['Ctrl+Shift+S', 'Screenshot'], ['Ctrl+Z', 'Annulla ultimo disegno'],
    ];
    return [sect('Tastiera', el('div', { class: 'form' }, ...rows.map(([k, d]) => el('div', { style: 'display:flex;gap:12px;align-items:center' }, el('kbd', { style: 'min-width:170px;text-align:center' }, k), d))))];
  }
  // avanzate
  const exp = el('button', { class: 'btn sm', onclick: () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(prefs.get(), null, 1)], { type: 'application/json' })); a.download = 'kairos-preferenze.json'; a.click(); } }, 'Esporta');
  const imp = el('button', { class: 'btn sm', onclick: () => {
    const i = el('input', { type: 'file', accept: '.json' }) as HTMLInputElement;
    i.onchange = async () => { try { const d = JSON.parse(await i.files![0].text()); prefs.set(Object.fromEntries(Object.entries(d).filter(([k]) => k in PREF_DEFAULTS)) as any); toast('Preferenze importate', '', 'ok'); } catch { toast('File non valido', '', 'err'); } };
    i.click();
  } }, 'Importa');
  return [sect('Ripristino', row('Preferenze di aspetto e comportamento', el('span', { class: 'st-btns' }, exp, imp, el('button', { class: 'btn sm', onclick: () => { if (confirm('Ripristinare tutte le preferenze ai valori iniziali?')) { prefs.reset(); toast('Preferenze ripristinate', '', 'ok'); } } }, 'Ripristina'))),
    row('Disposizione dei pannelli', el('button', { class: 'btn sm', onclick: () => ctx.resetLayout() }, 'Ripristina'), ctx.futures ? 'SuperDOM e ticket a destra, posizioni sotto' : 'Watchlist e DOM a destra')),
    sect('Informazioni', row('Versione', el('span', { class: 'num' }, ctx.version || '—')), row('Dati e configurazione', el('span', { class: 'muted' }, 'cartella data e config.json accanto a Kairos (le credenziali sono cifrate)')))];
}

/** Broker della modalita' mercati: OANDA (gia' presente) o Interactive Brokers. */
async function brokerSection(ctx: SettingsCtx): Promise<HTMLElement> {
  const box = el('div', { class: 'st-sec' }, el('div', { class: 'list-cat' }, 'Broker della modalità mercati'));
  const draw = async () => {
    const b = await api.broker().catch(() => null) as any;
    if (!b) { box.append(el('div', { class: 'muted' }, 'Server non raggiungibile.')); return; }
    const pick = (id: string, label: string, desc: string, status: HTMLElement) => el('label', { class: 'br-card' + (b.broker === id ? ' on' : '') },
      el('input', { type: 'radio', name: 'broker', checked: b.broker === id, onchange: async () => { await api.brokerSelect(id); toast('Broker per i mercati', label, 'ok', 2000); refresh(); } }),
      el('div', {}, el('b', {}, label), el('div', { class: 'muted' }, desc), status));
    const ib = b.ibkr;
    const host = el('input', { class: 'inp', value: ib.host }) as HTMLInputElement, port = el('input', { class: 'inp num', value: String(ib.port) }) as HTMLInputElement;
    const cid = el('input', { class: 'inp num', value: String(ib.client_id) }) as HTMLInputElement;
    const err = el('div', { class: 'fc-err' });
    const go = el('button', { class: 'btn primary', onclick: async () => {
      err.textContent = ''; (go as HTMLButtonElement).disabled = true;
      try { const r: any = await api.brokerIb({ host: host.value, port: Number(port.value), client_id: Number(cid.value), auto: true }); toast('Interactive Brokers collegato', `${r.paper ? 'Conto paper' : 'CONTO REALE'} · ${r.accounts.join(', ')}`, r.paper ? 'ok' : 'warn'); refresh(); }
      catch (e: any) { err.textContent = String(e.message || e).replace(/^\d+ /, '').replace(/^\{"detail":"|"\}$/g, ''); }
      (go as HTMLButtonElement).disabled = false;
    } }, ib.connected ? 'Ricollega' : 'Collega');
    box.replaceChildren(el('div', { class: 'list-cat' }, 'Broker della modalità mercati'),
      pick('oanda', 'OANDA', 'Forex e oro dal grafico spot (token del conto)', el('div', { class: 'meta' }, b.oanda.connected ? `collegato · ${b.oanda.env === 'practice' ? 'demo' : 'REALE'} · ${b.oanda.account || ''}` : 'non collegato · ',
        b.oanda.connected ? null : el('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); ctx.openOanda(); } }, 'collega dal pannello Feed e dati'))),
      pick('ibkr', 'Interactive Brokers', 'Forex, oro/argento e azioni USA tramite TWS o IB Gateway', el('div', { class: 'meta' }, ib.connected ? `collegato · ${ib.paper ? 'paper' : 'REALE'} · ${ib.account}` : ib.message || 'non collegato')),
      el('div', { class: 'fc-fields st-ib' }, el('label', { class: 'field' }, el('span', {}, 'Indirizzo'), host), el('label', { class: 'field' }, el('span', {}, 'Porta (7497 paper, 7496 reale)'), port),
        el('label', { class: 'field' }, el('span', {}, 'Client ID'), cid)),
      el('div', { class: 'st-btns' }, go, ib.connected ? el('button', { class: 'btn', onclick: async () => { await api.brokerIbOff(); refresh(); } }, 'Scollega') : null), err,
      el('div', { class: 'muted', style: 'font-size:10.5px' }, 'In TWS: File → Global Configuration → API → Settings → "Enable ActiveX and Socket Clients" e togli "Read-Only API". Per i futures su IB usa invece la sezione Feed e prop futures qui sopra.'));
  };
  const refresh = () => { draw(); };
  await draw();
  return box;
}
