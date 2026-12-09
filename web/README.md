# Stockfih in the browser
`engine.js` is a JavaScript port of `stockfih/evaluate.py` + `stockfih/search.py` (same PeSTO eval, PVS, null move, LMR, qsearch). The eval returns identical scores to the Python version; the move generator passes the standard perft suite.
`template.html` is the play page (board, colour/think-time choice, hint, take back, PGN). Run `python web/build.py` to produce `index.html`, a single self-contained file you can open in any browser. The search runs in a Web Worker at roughly 700k to 900k nodes/s, using piece lists, incremental material/PST, a pawn-structure hash table, pseudo-legal generation with lazy legality checks and lazy move picking.
If you change the Python eval or search, port the change to `engine.js` too.

## Endgame tablebases
`tablebase.js` builds exact distance-to-mate tables for every ending with up to 4 pieces (kings included) by retrograde analysis, and `engine.js` uses them when a `Searcher` has `tb` set: a position covered by the tables returns its exact mate score inside the search, and at a covered root the move comes straight from the tables (perfect play). En passant and the 50-move rule are ignored by the tables; positions with castling rights or an en passant square are not probed.

- `node web/build_tables.js` writes all 35 tables to `web/tb/<ending>.bin.gz` (about 7 minutes, 43 MB; git ignores them). Pawnless tables use the 8 board symmetries, tables with pawns use the left-right mirror.
- The play page fetches `tb/<ending>.bin.gz` from beside `index.html` once the game is down to 5 pieces (only the endings reachable from the current position), so publish the `tb/` folder with the page. If a download fails, a helper worker builds the table in the browser instead (seconds for 3 pieces, 5 to 25 s per 4-piece table).
- `node web/tb_match.js pairs <epd> 100` plays Stockfih with tables against Stockfih without from each position (both colours); `node web/tb_match.js convert KBNvK 30 100` checks how often it mates a perfect defender before the 50-move rule.
- The Python engine reads the same files (`stockfih/tablebase.py`) and also standard Syzygy files through the UCI option `SyzygyPath`.
