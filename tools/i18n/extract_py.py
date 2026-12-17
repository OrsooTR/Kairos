"""Stringhe Python del server che arrivano nell'interfaccia: costanti e f-string (le parti variabili diventano {0}, {1}...)."""
import ast, json, pathlib, re, sys
ROOT = pathlib.Path(__file__).resolve().parents[2]
SKIP_FILES: set = set()
out = []
def pat(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        parts, i = [], 0
        for v in node.values:
            if isinstance(v, ast.Constant):
                parts.append(v.value)
            else:
                parts.append("{%d}" % i); i += 1
        return "".join(parts)
    return None
for f in sorted((ROOT / "server").rglob("*.py")):
    if f.name in SKIP_FILES:
        continue
    tree = ast.parse(f.read_text(encoding="utf-8"))
    docs, inner = set(), set()
    for n in ast.walk(tree):
        if isinstance(n, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.body and isinstance(n.body[0], ast.Expr) and isinstance(n.body[0].value, ast.Constant):
            docs.add(id(n.body[0].value))
        if isinstance(n, ast.JoinedStr):
            for v in n.values:
                inner.add(id(v))
                if isinstance(v, ast.FormattedValue):
                    for w in ast.walk(v): inner.add(id(w))
        # chiavi di dizionari, confronti, argomenti di funzioni tecniche
        if isinstance(n, ast.Dict):
            for k in n.keys:
                if k is not None: docs.add(id(k))
        if isinstance(n, ast.Compare):
            for c in [n.left, *n.comparators]: docs.add(id(c))
        if isinstance(n, ast.Subscript): docs.add(id(n.slice))
        if isinstance(n, ast.Call):
            fn = ast.unparse(n.func)
            if re.search(r"(get|post|put|delete|request|startswith|endswith|split|replace|strip|join|format_|encode|decode|getenv|setdefault|pop|open|read_text|write_text|Path|re\.|logging|log\.|print|json\.|struct\.|urlencode|hmac|hashlib|sql|execute|headers)", fn):
                for a in n.args: docs.add(id(a))
    for n in ast.walk(tree):
        if id(n) in docs or id(n) in inner:
            continue
        s = pat(n)
        if not s or len(s) < 3 or not re.search(r"[A-Za-zÀ-ÿ]{3}", s):
            continue
        if re.match(r"^(https?://|wss?://|/|[A-Za-z_][\w.]*$|%|\{|<|SELECT|[A-Z_]+=)", s) and " " not in s:
            continue
        # solo testo naturale: almeno uno spazio, o parola italiana con iniziale maiuscola
        if " " not in s and not re.match(r"^[A-ZÀ-Ý][a-zà-ÿ]{3,}$", s):
            continue
        if re.search(r"[àèéìòù]|\b(il|la|le|lo|gli|di|del|della|dei|che|non|per|con|un|una|sul|nel|alla|dal|sono|collega|nessun|prezzo|ordine|ordini|conto|mercato|errore|dati|chiave|simbolo|contratto|valuta|dollaro|oro|argento|aperto|chiuso|attesa|connesso|scollegato|rifiutato|annullato|eseguito|posizione|livello|giornaliero|mensile|settimanale)\b", s, re.I):
            out.append({"text": s, "file": str(f.relative_to(ROOT))})
json.dump(out, sys.stdout, ensure_ascii=False)
