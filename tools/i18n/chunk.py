"""Divide il catalogo sorgente in blocchi numerati da tradurre (id<TAB>testo)."""
import json, pathlib
H = pathlib.Path(__file__).parent
src = json.loads((H / "source.json").read_text())
(H / "chunks").mkdir(exist_ok=True)
ui = [(i, x["k"]) for i, x in enumerate(src) if x["f"] != "web/src/chart/inddocs.ts"]
docs = [(i, x["k"]) for i, x in enumerate(src) if x["f"] == "web/src/chart/inddocs.ts"]
def write(name, items):
    (H / "chunks" / name).write_text("\n".join(f"{i}\t{k}" for i, k in items) + "\n", encoding="utf-8")
size = 240
for n in range(0, len(ui), size):
    write(f"ui{n // size:02d}.txt", ui[n:n + size])
for n in range(0, len(docs), 70):
    write(f"doc{n // 70:02d}.txt", docs[n:n + 70])
print(len(ui), len(docs), sorted(p.name for p in (H / "chunks").iterdir()))
