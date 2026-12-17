"""Catalogo solo in aggiunta: i testi nuovi trovati dall'estrattore si accodano a source.frozen.json con id nuovi,
cosi' le traduzioni gia' fatte (per id) restano allineate. Uso: node extract.js && python3 sync.py"""
import json, pathlib
H = pathlib.Path(__file__).parent
fz = json.loads((H / "source.frozen.json").read_text())
cur = json.loads((H / "source.json").read_text())
have = {x["k"] for x in fz}
new = [x for x in cur if x["k"] not in have]
start = len(fz)
fz.extend(new)
(H / "source.frozen.json").write_text(json.dumps(fz, ensure_ascii=False, indent=0))
(H / "chunks").mkdir(exist_ok=True)
if new:
    n = len(list((H / "chunks").glob("add*.txt")))
    (H / "chunks" / f"add{n:02d}.txt").write_text("".join(f"{start + i}\t{x['k']}\n" for i, x in enumerate(new)), encoding="utf-8")
print(f"{len(new)} testi nuovi (id da {start}); totale {len(fz)}")
