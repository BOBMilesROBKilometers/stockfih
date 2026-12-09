"""Inline engine.js into template.html -> index.html (the page published as a claude.ai artifact)."""
from pathlib import Path
here = Path(__file__).parent
e = (here / "engine.js").read_text()
tb = (here / "tablebase.js").read_text()
t = (here / "template.html").read_text()
(here / "index.html").write_text(t.replace("/*ENGINE*/", e, 1).replace("/*ENGINE_TEXT*/", e, 1)
     .replace("/*TB*/", tb, 1).replace("/*TB_TEXT*/", tb, 1))
print("wrote", here / "index.html")
