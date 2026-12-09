// Checks the WASM core against web/engine.js: perft, eval, and fixed-depth search (same move and node count).
const fs = require('fs'), path = require('path');
const JS = require('../web/engine.js'), W = require('./stockfih-wasm.js');
(async () => {
  const w = await W.create(fs.readFileSync(path.join(__dirname, 'stockfih.wasm')), { ttBits: 18 });
  const perft = [
    ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 5, 4865609],
    ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 4, 4085603],
    ['8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 5, 674624],
    ['r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 4, 422333],
    ['rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 4, 2103487],
  ];
  let ok = true;
  for (const [fen, d, want] of perft) { const t = Date.now(), got = w.perft(fen, d); console.log('perft', d, got === want ? 'ok' : 'FAIL ' + got, (Date.now() - t) + 'ms'); ok = ok && got === want; }
  const fens = fs.readFileSync(path.join(__dirname, 'bench.epd'), 'utf8').split('\n').filter(Boolean);
  const js = new JS.Searcher(18);
  for (const fen of fens) {
    const b = new JS.Board(fen);
    if (JS.evaluate(b) !== w.evaluate(fen)) { console.log('EVAL MISMATCH', fen, JS.evaluate(b), w.evaluate(fen)); ok = false; }
  }
  let jn = 0, wn = 0, jt = 0, wt = 0, same = 0;
  for (const fen of fens) {
    js.newGame(); w.newGame();
    const b = new JS.Board(fen);
    let t = Date.now(); const a = js.search(b, { depth: +(process.argv[2] || 7) }); jt += Date.now() - t;
    t = Date.now(); const c = w.search(b, { depth: +(process.argv[2] || 7) }); wt += Date.now() - t;
    jn += a.info.nodes; wn += c.info.nodes;
    if (a.move === c.move && a.info.nodes === c.info.nodes && a.score === c.score) same++;
    else { console.log('DIFF', fen, JS.uci(a.move), a.info.nodes, a.score, '|', W.uci(c.move), c.info.nodes, c.score); ok = false; }
  }
  console.log(`search: ${same}/${fens.length} identical; JS ${jn} nodes ${jt}ms (${Math.round(jn / jt)}k nps), WASM ${wn} nodes ${wt}ms (${Math.round(wn / wt)}k nps)`);
  console.log(ok ? 'ALL OK' : 'FAILURES');
})();
