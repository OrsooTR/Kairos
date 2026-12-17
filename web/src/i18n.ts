/* Lingue di Kairos. Il testo sorgente e' l'italiano: i cataloghi (public/i18n/<lingua>.json) traducono ogni testo
   dell'interfaccia, con {0}, {1}... per le parti variabili. Un osservatore traduce testi e attributi del DOM mentre
   compaiono (anche i messaggi del server), il testo disegnato sui canvas e le finestre di dialogo native. */

export interface LangInfo { code: string; name: string; locale: string; }
export const LANGS: LangInfo[] = [
  { code: 'it', name: 'Italiano', locale: 'it-IT' },
  { code: 'en', name: 'English', locale: 'en-US' },
];

export let LANG = 'it';
/** Formato di numeri e date della lingua scelta (usato al posto di 'it-IT'). */
export let LOCALE = 'it-IT';
/** Separatore decimale della lingua scelta. */
export let DEC = ',';

const exact = new Map<string, string>();
interface Pat { re: RegExp; reG: RegExp; hint: string; to: string; len: number; }
let pats: Pat[] = [];
const memo = new Map<string, string | null>();
const LETTERS = /[A-Za-zÀ-ÿ]{2}/;

function build(cat: Record<string, string>) {
  for (const [k, v] of Object.entries(cat)) {
    if (!v || v === k) continue;
    if (/\{\d+\}/.test(k)) {
      const lits = k.split(/\{\d+\}/);
      const order = [...k.matchAll(/\{(\d+)\}/g)].map(m => +m[1]);
      const esc = lits.map(l => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const re = new RegExp('^' + esc.join('(.*?)') + '$', 's'), reG = new RegExp('^' + esc.join('(.*)') + '$', 's');
      // le parti variabili catturate tornano al loro numero nella traduzione
      const to = v.replace(/\{(\d+)\}/g, (_, d) => `{${order.indexOf(+d)}}`);
      const hint = lits.reduce((a, b) => (b.length > a.length ? b : a), '');
      if (hint.replace(/\s/g, '').length < 2) continue;     // modelli quasi tutti variabili: troppo generici
      pats.push({ re, reG, hint, to, len: lits.join('').length });
    } else exact.set(k, v);
  }
  pats.sort((a, b) => b.len - a.len);      // prima i modelli piu' specifici (piu' testo fisso)
}

/** Traduce un testo completo (spazi iniziali e finali conservati); null se non c'e' traduzione. */
function lookup(s: string): string | null {
  const core = s.trim();
  if (!core || !LETTERS.test(core)) return null;
  const hit = memo.get(core);
  if (hit !== undefined) return hit === null ? null : s.replace(core, hit);
  let r: string | null = exact.get(core) ?? exact.get(core.replace(/\s+/g, ' ')) ?? null;
  if (r === null) {
    const flat = core.replace(/\s+/g, ' ');      // i modelli del catalogo hanno gli a capo ridotti a spazi
    for (const p of pats) {
      if (!flat.includes(p.hint)) continue;
      const m = p.re.exec(flat);
      if (!m) continue;
      // le parti variabili possono contenere il separatore che segue (es. una virgola): se con la cattura
      // piu' corta restano parti di testo non tradotte, si prova quella piu' lunga e si tiene la migliore
      const fill = (mm: RegExpExecArray): [string, number] => {
        let miss = 0;
        const o = p.to.replace(/\{(\d+)\}/g, (_, d) => { const g = mm[+d + 1] ?? ''; const x = lookup(g); if (x === null && /\s/.test(g.trim()) && LETTERS.test(g)) miss++; return x ?? g; });
        return [o, miss];
      };
      let [o, miss] = fill(m);
      if (miss) { const m2 = p.reG.exec(flat); if (m2) { const [o2, miss2] = fill(m2); if (miss2 < miss) o = o2; } }
      r = o;
      break;
    }
  }
  if (r === null) {
    // testi composti da piu' pezzi: «Titolo · dettaglio», «Etichetta: valore»
    for (const sep of [' · ', ' — ', ' | ']) {
      if (!core.includes(sep)) continue;
      const parts = core.split(sep), tr2 = parts.map(x => lookup(x) ?? lookup('· ' + x)?.replace(/^· /, '') ?? x);
      if (tr2.some((x, i) => x !== parts[i])) { r = tr2.join(sep); break; }
    }
  }
  if (r === null) {
    const m = /^(.+?):\s+(.+)$/s.exec(core);
    if (m) { const a = exact.get(m[1]); if (a !== undefined) r = `${a}: ${lookup(m[2]) ?? m[2]}`; }
  }
  if (memo.size > 30000) memo.clear();
  memo.set(core, r);
  return r === null ? null : s.replace(core, r);
}

/** Traduzione esplicita: t('Ultime {0} barre', n) oppure t('Chiudi'). */
export function t(s: string, ...args: (string | number)[]): string {
  let out = LANG === 'it' ? s : (exact.get(s) ?? s);
  if (args.length) return out.replace(/\{(\d+)\}/g, (_, d) => String(args[+d] ?? ''));
  if (LANG !== 'it' && out === s) out = lookup(s) ?? s;
  return out;
}
/** Traduce un testo qualsiasi (anche gia' composto con numeri), se il catalogo lo conosce. */
export function tr(s: string): string { return LANG === 'it' || !s ? s : (lookup(s) ?? s); }

// ------------------------------------------------------------------ DOM
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const done = new WeakMap<Node, string>();
function doText(n: Text) {
  const v = n.data;
  if (done.get(n) === v) return;
  const r = lookup(v);
  if (r !== null && r !== v) { done.set(n, r); n.data = r; } else done.set(n, v);
}
function doEl(e: Element) {
  for (const a of ATTRS) {
    const v = e.getAttribute(a);
    if (!v) continue;
    const r = lookup(v);
    if (r !== null && r !== v) e.setAttribute(a, r);
  }
}
function walk(root: Node) {
  if (root.nodeType === 3) { doText(root as Text); return; }
  if (root.nodeType !== 1 && root.nodeType !== 11) return;
  const el = root as Element;
  if (el.nodeType === 1) {
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || (el as HTMLElement).isContentEditable || el.closest?.('[data-no-i18n]')) return;
    doEl(el);
  }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: n => (n.nodeType === 1 && ['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE'].includes((n as Element).tagName)) || (n.nodeType === 1 && (n as Element).hasAttribute('data-no-i18n')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  let n = tw.nextNode();
  while (n) { if (n.nodeType === 3) doText(n as Text); else doEl(n as Element); n = tw.nextNode(); }
}

function installDom() {
  walk(document.documentElement);
  const mo = new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'characterData') doText(m.target as Text);
      else if (m.type === 'attributes') doEl(m.target as Element);
      else for (const n of m.addedNodes) walk(n);
    }
  });
  mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

function installCanvas() {
  const P = CanvasRenderingContext2D.prototype as any;
  for (const f of ['fillText', 'strokeText', 'measureText']) {
    const orig = P[f];
    P[f] = function (text: any, ...rest: any[]) { return orig.call(this, typeof text === 'string' && LETTERS.test(text) ? tr(text) : text, ...rest); };
  }
  const w = window as any;
  for (const f of ['alert', 'confirm', 'prompt']) {
    const orig = w[f].bind(window);
    w[f] = (msg?: any, ...rest: any[]) => orig(typeof msg === 'string' ? tr(msg) : msg, ...rest);
  }
}

/** Da chiamare prima di costruire l'interfaccia: lingua dal server (impostazione o lingua di Windows) e catalogo. */
export async function initI18n(): Promise<void> {
  let code = 'it';
  try {
    const q = new URLSearchParams(location.search).get('lang');
    const r = await fetch('/api/lang').then(x => x.json());
    code = q || r.lang || 'it';
  } catch { /* server vecchio o non raggiungibile: italiano */ }
  watchLang(code);
  const info = LANGS.find(l => l.code === code) || LANGS[0];
  LANG = info.code; LOCALE = info.locale; DEC = (1.5).toLocaleString(LOCALE).charAt(1) || '.';
  document.documentElement.lang = LANG;
  if (LANG === 'it') return;
  try {
    const cat = await fetch(`/i18n/${LANG}.json`).then(x => x.json());
    build(cat);
  } catch { LANG = 'it'; LOCALE = 'it-IT'; return; }
  installCanvas();
  if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));
  installDom();
}

/** Lingua cambiata dal launcher (o da un'altra finestra): ricarica quando si torna su questa finestra. */
function watchLang(shown: string): void {
  if (new URLSearchParams(location.search).get('lang')) return;
  let busy = false;
  const check = async () => {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const r = await fetch('/api/lang').then(x => x.json());
      if (r?.lang && r.lang !== shown) location.reload();
    } catch { /* server spento */ }
    busy = false;
  };
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
}

export async function setLang(code: string): Promise<void> {
  await fetch('/api/lang', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: code }) });
  const u = new URL(location.href); u.searchParams.delete('lang'); location.replace(u.toString());
}
