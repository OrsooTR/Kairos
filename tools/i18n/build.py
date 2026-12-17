"""Unisce le traduzioni (tr/<lingua>/<blocco>.txt, righe id<TAB>testo, «=» se uguale all'italiano) nei cataloghi
web/public/i18n/<lingua>.json e controlla che i segnaposto {0}, {1}... siano tutti presenti."""
import json, pathlib, re, sys
H = pathlib.Path(__file__).parent
ROOT = H.parents[1]
src = json.loads((H / "source.frozen.json").read_text())
# solo i testi ancora presenti nel codice (source.json): i vecchi restano in source.frozen.json per tenere fissi gli id
live = {x["k"] for x in json.loads((H / "source.json").read_text())} if (H / "source.json").exists() else None
LANGS = ["en"]
DOC_FALLBACK = "en"          # guide degli indicatori non tradotte in una lingua: si usa l'inglese
docs_ids = {i for i, x in enumerate(src) if x["f"] == "web/src/chart/inddocs.ts"}

def load(lang):
    out = {}
    d = H / "tr" / lang
    if not d.exists():
        return out
    for f in sorted(d.glob("*.txt")):
        for ln, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            if "\t" not in line:
                print(f"{lang}/{f.name}:{ln}: manca il tab", file=sys.stderr); continue
            i, t = line.split("\t", 1)
            out[int(i)] = t.strip()
    return out

trs = {l: load(l) for l in LANGS}
report = []
for lang in LANGS:
    cat, bad = {}, 0
    for i, x in enumerate(src):
        t = trs[lang].get(i)
        if t is None and i in docs_ids and lang != DOC_FALLBACK:
            t = trs[DOC_FALLBACK].get(i)
        if t is None or t == "=" or (live is not None and x["k"] not in live):
            continue
        if sorted(re.findall(r"\{\d+\}", x["k"])) != sorted(re.findall(r"\{\d+\}", t)):
            bad += 1
            print(f"{lang} #{i}: segnaposto diversi\n  {x['k']}\n  {t}", file=sys.stderr)
            continue
        cat[x["k"]] = t
    done = sum(1 for i in range(len(src)) if i in trs[lang])
    report.append(f"{lang}: {done}/{len(src)} tradotti, {len(cat)} nel catalogo, {bad} scartati")
    if cat:
        (ROOT / "web/public/i18n").mkdir(parents=True, exist_ok=True)
        (ROOT / "web/public/i18n" / f"{lang}.json").write_text(json.dumps(cat, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print("\n".join(report))
