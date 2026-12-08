#!/usr/bin/env node
// Self-play data generator: the JS engine plays itself from varied openings and records
// quiet positions with the search score and the final game result (for Texel tuning).
//   node train/selfplay_gen.js --openings noob_3moves.epd --games 500 --nodes 20000 \
//        --seed 1 --out data.txt [--params params.json] [--engine web/engine.js]
// Output lines: FEN | score (cp, White's view) | result (1, 0.5, 0 for White)
const fs = require('fs');
const path = require('path');
const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const S = require(path.resolve(args.engine || path.join(__dirname, '..', 'web', 'engine.js')));
if (args.params) S.setParams(JSON.parse(fs.readFileSync(args.params, 'utf8')));
const openings = fs.readFileSync(args.openings, 'utf8').split('\n').filter(l => l.trim());
const games = +(args.games || 100), nodes = +(args.nodes || 20000);
let seed = +(args.seed || 1) * 2654435761 >>> 0;
const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
const out = fs.openSync(args.out, 'w');
const searcher = new S.Searcher(18);
let positions = 0;
const t0 = Date.now();
for (let g = 0; g < games; g++) {
  const epd = openings[Math.floor(rnd() * openings.length)].split(/\s+/).slice(0, 4).join(' ');
  const board = new S.Board(epd + ' 0 1');
  searcher.newGame();
  // two random legal moves for extra variety
  for (let k = 0; k < 2; k++) { const l = board.legal(); if (l.length) board.play(l[Math.floor(rnd() * l.length)]); }
  const rec = [];
  let result = null, winStreak = 0, drawStreak = 0;
  for (let ply = 0; ply < 400; ply++) {
    const r = board.result();
    if (r) { result = r === 'checkmate' ? (board.side === 0 ? 0 : 1) : 0.5; break; }
    const res = searcher.search(board, { nodes });
    const white = board.side === 0 ? res.score : -res.score;
    // adjudicate clear wins and dead draws to save time
    if (Math.abs(res.score) >= 1000) { if (++winStreak >= 6) { result = white > 0 ? 1 : 0; break; } } else winStreak = 0;
    if (ply >= 80 && Math.abs(res.score) <= 8) { if (++drawStreak >= 16) { result = 0.5; break; } } else drawStreak = 0;
    const quiet = !board.inCheck() && !board.isCapture(res.move) && !S.mPromo(res.move) && Math.abs(res.score) < 2000;
    if (quiet && ply >= 4) {
      const stat = S.evaluate(board);
      const q = searcher.qsearch(board, -1000000, 1000000, 0);
      if (q === stat) rec.push(board.fen() + '|' + white);
    }
    board.play(res.move);
  }
  if (result === null) result = 0.5;
  if (rec.length) fs.writeSync(out, rec.map(l => l + '|' + result).join('\n') + '\n');
  positions += rec.length;
  if ((g + 1) % 20 === 0) console.error(`game ${g + 1}/${games} positions ${positions} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
fs.closeSync(out);
