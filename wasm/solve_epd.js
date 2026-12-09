#!/usr/bin/env node
// Test-suite runner: how many "bm" moves of an EPD file the engine finds at a fixed time per position.
//   node wasm/solve_epd.js data/romantic/brilliant.epd --movetime 1000 [--net off|path] [--engine js] [--out found.txt]
// Uses the WASM core (one thread) with web/stockfih.nnue unless --net off. Prints found / total and,
// with --out, one line per position: found|missed, expected move, engine move, id.
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const args = { movetime: '1000' };
for (let i = 3; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const JS = require(path.join(ROOT, 'web/engine.js'));
const strip = s => s.replace(/[+#!?]/g, '');
(async () => {
  const netPath = args.net === 'off' ? null : path.resolve(args.net || path.join(ROOT, 'web/stockfih.nnue'));
  let search;
  if (args.engine === 'js') {
    if (netPath) JS.loadNet(fs.readFileSync(netPath));
    const se = new JS.Searcher(20); search = b => { se.newGame(); return se.search(b, { movetime: +args.movetime }); };
  } else {
    const W = require('./stockfih-wasm.js');
    const e = await W.create(fs.readFileSync(path.join(__dirname, 'stockfih.wasm')), { ttBits: 20 });
    if (netPath) e.loadNet(fs.readFileSync(netPath));
    search = b => { e.newGame(); return e.search(b, { movetime: +args.movetime }); };
  }
  const lines = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(l => l.trim());
  let found = 0; const rows = [];
  for (const line of lines) {
    const fen = line.split(' ').slice(0, 4).join(' ') + ' 0 1';
    const bm = strip((line.match(/ bm ([^;]+);/) || [])[1] || '').split(' ');
    const id = (line.match(/id "([^"]*)"/) || [])[1] || '';
    const b = new JS.Board(fen);
    const r = await search(b);
    const u = JS.uci(r.move), mv = b.legal().find(m => JS.uci(m) === u), san = mv ? strip(b.san(mv)) : u;
    const ok = bm.includes(san); if (ok) found++;
    rows.push(`${ok ? 'found ' : 'missed'} ${bm.join('/')} ${san} ${id}`);
  }
  console.log(`${found}/${lines.length} found (${(100 * found / lines.length).toFixed(1)}%) at ${args.movetime} ms/position`);
  if (args.out) fs.writeFileSync(args.out, rows.join('\n') + '\n');
  process.exit(0);
})();
