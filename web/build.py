"""Inline engine.js, the opening book (book_data.js + book.js), the endgame tables code and the WebAssembly core into template.html -> index.html
(the page published as a claude.ai artifact). Run wasm/build.sh first so wasm/stockfih.wasm and
wasm/stockfih-mt.wasm exist."""
import base64
from pathlib import Path
here = Path(__file__).parent
wasm = here.parent / "wasm"
e = (here / "engine.js").read_text()
tb = (here / "tablebase.js").read_text()
book = (here / "book_data.js").read_text() + "\n" + (here / "book.js").read_text()  # python web/build_book.py makes book_data.js
glue = (wasm / "stockfih-wasm.js").read_text() + "\n" + (wasm / "smp.js").read_text()
t = (here / "template.html").read_text()
b64 = lambda f: base64.b64encode((wasm / f).read_bytes()).decode()
net = here / "stockfih.nnue"  # neural-network evaluation (train/nnue); the page uses the classical eval without it
nnue = base64.b64encode(net.read_bytes()).decode() if net.exists() else ""
out = (t.replace("/*ENGINE*/", e, 1).replace("/*ENGINE_TEXT*/", e, 1).replace("/*TB*/", tb, 1).replace("/*TB_TEXT*/", tb, 1)
       .replace("<script>/*BOOK_DATA*/</script>\n<script>/*BOOK*/</script>", "<script>" + book + "</script>", 1)
       .replace("/*WASM_TEXT*/", glue, 1).replace("/*WASM_ST*/", b64("stockfih.wasm"), 1).replace("/*WASM_MT*/", b64("stockfih-mt.wasm"), 1).replace("/*NNUE*/", nnue, 1))
(here / "index.html").write_text(out)
print("wrote", here / "index.html", len(out), "bytes")
