#!/usr/bin/env node
// Fast position generator for NNUE training: the engine plays itself at a tiny node budget with
// occasional random moves, from varied openings, and writes quiet positions (no check, static eval
// equals the quiescence score) with the game's result, one per line: FEN|result (1, 0.5, 0 for White).
//   node gen_positions.js --openings 8moves.epd --games 20000 --nodes 400 --random 0.08 --seed 1 --out pos.txt [--net net.bin]
// With --net the engine plays with that NNUE (self-play data for the next net).
const fs = require('fs'), path = require('path');
const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const S = require(path.resolve(args.engine || path.join(__dirname, '..', '..', 'web', 'engine.js')));
if (args.net) S.loadNet(new Uint8Array(fs.readFileSync(args.net)));
const openings = fs.readFileSync(args.openings, 'utf8').split('\n').filter(l => l.trim());
const games = +(args.games || 1000), nodes = +(args.nodes || 400), prand = +(args.random || 0.08);
let seed = (+(args.seed || 1) * 2654435761) >>> 0;
const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
const out = fs.openSync(args.out, 'w');
// Quiet: the classical static eval equals the classical quiescence score (independent of the net).
function quiet(b) { const nn = S.netLoaded(); S.useNet(false); const ok = S.classicalEvaluate(b) === searcher.qsearch(b, -1000000, 1000000, 0); S.useNet(nn); return ok; }
const searcher = new S.Searcher(16);
let positions = 0; const t0 = Date.now();
for (let g = 0; g < games; g++) {
  const epd = openings[Math.floor(rnd() * openings.length)].split(/\s+/).slice(0, 4).join(' ');
  const board = new S.Board(epd + ' 0 1');
  searcher.newGame();
  const rec = [];
  let result = 0.5;
  for (let ply = 0; ply < 300; ply++) {
    const res = board.result();
    if (res) { if (res === 'checkmate') result = board.side === 0 ? 0 : 1; break; }
    const legal = board.legal();
    let mv;
    if (rnd() < prand) mv = legal[Math.floor(rnd() * legal.length)];
    else {
      const r = searcher.search(board, { nodes }); mv = r.move;
      if (Math.abs(r.score) > 3000) { const w = board.side === 0 ? r.score : -r.score; result = w > 0 ? 1 : 0; break; }  // adjudicate clear wins
    }
    searcher.nodeLimit = 0; searcher.nodes = 0;
    if (!board.inCheck() && quiet(board)) rec.push(board.fen());
    board.play(mv);
  }
  if (rec.length) fs.writeSync(out, rec.map(f => f + '|' + result).join('\n') + '\n');
  positions += rec.length;
  if ((g + 1) % 500 === 0) console.error(`game ${g + 1}/${games} positions ${positions} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
fs.closeSync(out);
