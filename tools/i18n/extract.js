/* Estrae i testi dell'interfaccia (TypeScript del frontend + stringhe Python del server) nel catalogo sorgente.
   Le chiavi sono il testo italiano; le parti variabili diventano {0}, {1}... Uso: node tools/i18n/extract.js */
const ts = require('../../web/node_modules/typescript');
const fs = require('fs'), path = require('path'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) files.push(p); } })(path.join(ROOT, 'web/src'));

const SKIP_CALL = /^(console\.|localStorage\.|sessionStorage\.|document\.(getElementById|querySelector|querySelectorAll|createElement)|.*\.(querySelector|querySelectorAll|closest|matches|getAttribute|setAttribute|removeAttribute|hasAttribute|addEventListener|removeEventListener|startsWith|endsWith|includes|indexOf|split|replace|replaceAll|match|test|getPropertyValue|setProperty|toLocaleString|toLocaleDateString|toLocaleTimeString|padStart|padEnd|get|set|has|delete|getItem|setItem|removeItem|add|remove|toggle|contains|postMessage|open|send)$|getJSON|postJSON|fetch|api\.|fut\.|require|import|new Intl|Number|parseFloat|parseInt|RegExp|icon|symIcon|css|hexA|QS\.)/;
const SKIP_PROP = new Set(['class', 'id', 'key', 'style', 'type', 'value', 'src', 'href', 'kind', 'icon', 'html_class', 'role', 'for', 'name_attr', 'rel', 'target', 'method', 'mode', 'pane', 'tableDefault', 'panel', 'side', 'tf', 'color', 'font', 'd', 'viewBox', 'fill', 'stroke', 'part', 'ns', 'src_key', 'venue_id', 'autocomplete', 'spellcheck', 'inputmode', 'tabindex', 'draggable', 'accept', 'download', 'cursor', 'width', 'height', 'min', 'max', 'step', 'pattern', 'lang', 'dir', 'data', 'url', 'path', 'ext', 'mime', 'format', 'unit', 'engine', 'chart', 'q', 'k', 'v', 'p', 'z', 'n']);
const looksText = (s, loose = false) => {
  const x = s.trim();
  if (x.length < 2 || !/[A-Za-zÀ-ÿ]{2}/.test(x)) return false;
  if (/^[a-z0-9_\-.:/#?=&%]+$/.test(x) && !(loose && /^[a-zà-ù]{4,}$/.test(x))) return false;                     // classi, chiavi, url
  if (/^[\w-]+(\s[\w-]+)*$/.test(x) && /^[a-z]/.test(x) && !/[àèéìòù]/.test(x) && !/\s(di|del|della|e|il|la|le|per|con|da|in|su|a|non|che)\s/.test(' ' + x + ' ') && x.split(' ').length > 1 && /-/.test(x)) return false; // liste di classi css
  if (/^(rgba?|hsla?)\(|^#[0-9a-f]{3,8}$|px\b.*(Inter|Mono|monospace|sans-serif)|^\d+(px|%|em)/i.test(x)) return false;
  if (/^<svg|^M[\d. ]|^[a-z]+\([^)]*\)$/.test(x)) return false;
  if (/minmax\(|repeat\(|var\(--|grid-template|;\s*[a-z-]+:|^[a-z][a-z-]*:\s*[\w{#-]|=>|function\s*\(|^\/\/|^\{\d+\}$/.test(x)) return false;   // css, codice (le proprieta' css sono minuscole)
  if (!/\s/.test(x) && /[:_\/]/.test(x)) return false;                     // chiavi simbolo, percorsi
  if (/^[A-Z0-9_]{2,}$/.test(x) && x.length <= 6) return false;            // sigle brevi: POC, VAH, BTC...
  return true;
};
const out = new Map();   // testo -> {files:Set, kind}
const add = (s, file, kind = 'ui', loose = false) => {
  if (!looksText(s, loose)) return;
  // html: solo i pezzi di testo tra i tag
  if (/<[a-z][^>]*>/i.test(s)) {
    for (const part of s.split(/<[^>]+>/)) if (looksText(part)) add(part.trim(), file, kind);
    for (const m of s.matchAll(/\b(?:title|placeholder|aria-label|alt)="([^"]+)"/g)) if (looksText(m[1])) add(m[1].trim(), file, kind);
    return;
  }
  const k = s.replace(/\s+/g, ' ').trim();
  if (!out.has(k)) out.set(k, { files: new Set(), kind });
  out.get(k).files.add(path.relative(ROOT, file));
};
// testo di un'espressione: letterali, template e concatenazioni diventano modelli con {0}, {1}...
function pattern(node) {
  let i = 0; const parts = [];
  const rec = n => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) parts.push(n.text);
    else if (ts.isTemplateExpression(n)) { parts.push(n.head.text); for (const sp of n.templateSpans) { parts.push(`{${i++}}`); parts.push(sp.literal.text); } }
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) { rec(n.left); rec(n.right); }
    else if (ts.isParenthesizedExpression(n)) rec(n.expression);
    else parts.push(`{${i++}}`);
  };
  rec(node);
  return parts.join('');
}
const calleeName = c => { try { return c.expression.getText(); } catch { return ''; } };
for (const f of files) {
  const src = ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
  const seen = new Set();
  const visit = node => {
    const isLit = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);
    if (isLit && !seen.has(node)) {
      // risale alla concatenazione piu' esterna
      let top = node;
      while (top.parent && ts.isBinaryExpression(top.parent) && top.parent.operatorToken.kind === ts.SyntaxKind.PlusToken) top = top.parent;
      // segna solo i pezzi della catena (letterali e template concatenati), non i testi dentro le espressioni
      const mark = n => {
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) seen.add(n);
        else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) { mark(n.left); mark(n.right); }
        else if (ts.isParenthesizedExpression(n)) mark(n.expression);
      };
      const p = top.parent;
      let skip = false;
      if (!p) skip = true;
      else if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) skip = true;
      else if (ts.isPropertyAssignment(p) && p.name === top) skip = true;
      else if (ts.isPropertyAssignment(p) && SKIP_PROP.has(p.name.getText().replace(/['"]/g, ''))) skip = true;
      else if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.InKeyword].includes(p.operatorToken.kind)) skip = true;
      else if (ts.isCaseClause(p) || ts.isElementAccessExpression(p) || ts.isTypeNode?.(p) || ts.isLiteralTypeNode(p)) skip = true;
      else if (ts.isCallExpression(p) && SKIP_CALL.test(calleeName(p)) && !/^(toast|menu|picker|modal|prompt|confirm|alert|el)$/.test(calleeName(p))) skip = true;
      else if (ts.isCallExpression(p) && calleeName(p) === 'el' && p.arguments[0] === top) skip = true;   // nome del tag
      else if (ts.isNewExpression(p) && /Error|URLSearchParams|RegExp|URL|CustomEvent|Event/.test(p.expression.getText()) && !/Error/.test(p.expression.getText())) skip = true;
      mark(top);
      if (!skip) add(pattern(top), f, 'ui', ts.isConditionalExpression(p) || ts.isArrayLiteralExpression(p));
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
}
const fe = out.size;
// stringhe del server mostrate nell'interfaccia (messaggi di stato, errori, nomi)
const py = cp.execFileSync('python3', [path.join(__dirname, 'extract_py.py')], { encoding: 'utf8', maxBuffer: 1 << 26 });
for (const s of JSON.parse(py)) add(s.text, path.join(ROOT, s.file), 'server');
const list = [...out.entries()].map(([k, v]) => ({ k, f: [...v.files].sort().join(','), s: v.kind })).sort((a, b) => a.f.localeCompare(b.f) || a.k.localeCompare(b.k));
fs.writeFileSync(path.join(__dirname, 'source.json'), JSON.stringify(list, null, 0).replace(/\},\{/g, '},\n{'));
const words = list.reduce((s, x) => s + x.k.split(/\s+/).length, 0);
const docs = list.filter(x => x.f === 'web/src/chart/inddocs.ts');
console.log('frontend', fe, 'totale', list.length, 'parole', words, '| guide indicatori', docs.length, 'parole', docs.reduce((s, x) => s + x.k.split(/\s+/).length, 0));
