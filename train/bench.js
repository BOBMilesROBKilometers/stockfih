#!/usr/bin/env node
// Speed benchmark: fixed-node searches from a few positions, prints total nodes/s.
//   node train/bench.js [--engine web/engine.js] [--net net.bin] [--nodes 300000]
const fs = require('fs'), path = require('path');
const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const src = fs.readFileSync(path.resolve(args.engine || path.join(__dirname, '..', 'web', 'engine.js')), 'utf8');
const S = new Function('module', src + '\nreturn Stockfih;')({});
if (args.net && S.loadNet) S.loadNet(new Uint8Array(fs.readFileSync(args.net)));
const fens = ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
  'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
  '2r3k1/pp3pp1/4p2p/3pP3/3P4/1P3N2/P4PPP/2R3K1 w - - 0 25',
  '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
  'r1b2rk1/2q1bppp/p2p1n2/np2p3/3PP3/5N1P/PPBN1PP1/R1BQR1K1 w - - 0 13'];
const n = +(args.nodes || 300000);
const s = new S.Searcher(20);
s.search(new S.Board(fens[0]), { nodes: 50000 }); // warm up the JIT
let nodes = 0, ms = 0;
for (const f of fens) { s.newGame(); const t = Date.now(); s.search(new S.Board(f), { nodes: n }); ms += Date.now() - t; nodes += s.nodes; }
console.log(`${nodes} nodes in ${ms} ms: ${Math.round(nodes * 1000 / ms)} nodes/s`);
