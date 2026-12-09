// Speed benchmark: fixed-depth search over bench.epd. node bench.js [depth] [wasm file]
const fs = require('fs'), path = require('path');
const JS = require('../web/engine.js'), W = require('./stockfih-wasm.js');
(async () => {
  const depth = +(process.argv[2] || 10), file = process.argv[3] || path.join(__dirname, 'stockfih.wasm');
  const w = await W.create(fs.readFileSync(file), { ttBits: 20 });
  const fens = fs.readFileSync(path.join(__dirname, 'bench.epd'), 'utf8').split('\n').filter(Boolean);
  let n = 0, t = 0;
  for (const fen of fens) { w.newGame(); const r = w.search(new JS.Board(fen), { depth }); n += r.info.nodes; t += r.info.time; }
  console.log(`WASM depth ${depth}: ${n} nodes, ${t} ms, ${Math.round(n / t)}k nps`);
})();
