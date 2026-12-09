# Stockfih in the browser
`engine.js` is a JavaScript port of `stockfih/evaluate.py` + `stockfih/search.py` (same PeSTO eval, PVS, null move, LMR, qsearch). The eval returns identical scores to the Python version; the move generator passes the standard perft suite.
`template.html` is the play page (board, colour/think-time choice, hint, take back, PGN). Run `python web/build.py` to produce `index.html`, a single self-contained file you can open in any browser. The search runs in a Web Worker at roughly 700k to 900k nodes/s, using piece lists, incremental material/PST, a pawn-structure hash table, pseudo-legal generation with lazy legality checks and lazy move picking.
If you change the Python eval or search, port the change to `engine.js` too.
