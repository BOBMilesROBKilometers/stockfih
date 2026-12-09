#!/usr/bin/env node
// SPSA self-play tuning of the search settings (the way Stockfish's fishtest tunes its parameters).
// Each step: perturb every setting up or down at random, play a game pair (same opening, colours
// swapped) between the "+" and "-" versions, and nudge the settings toward whichever side won.
//   node train/spsa.js --openings 8moves.epd --iters 4000 --nodes 20000 --concurrency 4 --out spsa.json
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ENGINE = path.join(__dirname, '..', 'web', 'engine.js');

// name: [start, perturbation c, min, max]
const PARAMS = {
  rfpMargin: [90, 10, 40, 200], rfpDepth: [6, 1, 3, 10], nmpBase: [3, 0.6, 1, 5], nmpDiv: [6, 1, 3, 12],
  iirDepth: [5, 1, 3, 9], futBase: [100, 15, 0, 300], futMul: [120, 15, 40, 250], lmpBase: [4, 1, 1, 10],
  lmpMul: [4, 0.7, 1, 8], lmrBase: [75, 10, 0, 200], lmrDiv: [225, 20, 120, 400], aspWindow: [30, 5, 10, 100],
  qDelta: [200, 25, 50, 500],
};
const NAMES = Object.keys(PARAMS);
const clamp = (v, n) => Math.min(PARAMS[n][3], Math.max(PARAMS[n][2], v));

if (isMainThread) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  const iters = +(args.iters || 2000), conc = +(args.concurrency || 4), lr0 = +(args.lr || 0.1);
  const openings = fs.readFileSync(args.openings, 'utf8').split('\n').filter(l => l.trim());
  const theta = {}; NAMES.forEach(n => { theta[n] = PARAMS[n][0]; });
  if (args.resume) Object.assign(theta, JSON.parse(fs.readFileSync(args.resume, 'utf8')).theta);
  const avg = {}; NAMES.forEach(n => { avg[n] = 0; }); let navg = 0;
  let started = 0, done = 0, sum = 0;
  const t0 = Date.now();
  const save = () => {
    const mean = {}; NAMES.forEach(n => { mean[n] = navg ? avg[n] / navg : theta[n]; });
    fs.writeFileSync(args.out, JSON.stringify({ iters: done, theta, mean }, null, 1));
  };
  for (let k = 0; k < conc; k++) {
    const wk = new Worker(__filename, { workerData: { nodes: +(args.nodes || 20000) } });
    const feed = () => {
      if (started >= iters) { wk.terminate(); return; }
      started++;
      const delta = {}, plus = {}, minus = {};
      for (const n of NAMES) {
        delta[n] = Math.random() < 0.5 ? -1 : 1;
        plus[n] = clamp(theta[n] + PARAMS[n][1] * delta[n], n);
        minus[n] = clamp(theta[n] - PARAMS[n][1] * delta[n], n);
      }
      wk.postMessage({ plus, minus, delta, fen: openings[Math.floor(Math.random() * openings.length)] });
    };
    wk.on('message', ({ r, delta }) => {
      done++; sum += r;
      const lr = lr0 / Math.pow(1 + done / 1000, 0.3);
      for (const n of NAMES) theta[n] = clamp(theta[n] + lr * PARAMS[n][1] * r * delta[n], n);
      if (done > iters / 2) { NAMES.forEach(n => { avg[n] += theta[n]; }); navg++; }
      if (done % 100 === 0) {
        save();
        console.log(`${done} pairs ${((Date.now() - t0) / 1000) | 0}s ` + NAMES.map(n => `${n}=${theta[n].toFixed(1)}`).join(' '));
      }
      if (done === iters) { save(); console.log('done'); }
      feed();
    });
    feed();
  }
} else {
  const src = fs.readFileSync(ENGINE, 'utf8');
  const A = new Function('module', src + '\nreturn Stockfih;')({});
  const B = new Function('module', src + '\nreturn Stockfih;')({});
  const sa = new A.Searcher(17), sb = new B.Searcher(17);
  const lim = { nodes: workerData.nodes };
  const rounded = p => { const o = {}; for (const n in p) o[n] = Math.floor(p[n] + Math.random()); return o; };
  function game(fen, plusWhite) {
    const ba = new A.Board(fen), bb = new B.Board(fen);
    sa.newGame(); sb.newGame();
    for (let ply = 0; ply < 300; ply++) {
      const r = ba.result();
      if (r) return r === 'checkmate' ? ((ba.side === 0) === plusWhite ? 0 : 1) : 0.5;
      const plusToMove = (ba.side === 0) === plusWhite;
      const res = plusToMove ? sa.search(ba, lim) : sb.search(bb, lim);
      if (Math.abs(res.score) > 1500 && ply > 20) return (res.score > 0) === plusToMove ? 1 : 0;  // adjudicate
      const u = (plusToMove ? A : B).uci(res.move);
      ba.play(ba.legal().find(m => A.uci(m) === u)); bb.play(bb.legal().find(m => B.uci(m) === u));
    }
    return 0.5;
  }
  parentPort.on('message', ({ plus, minus, delta, fen }) => {
    A.setSearchParams(rounded(plus)); B.setSearchParams(rounded(minus));
    const s = game(fen, true) + game(fen, false);  // score of the "+" side, 0..2
    parentPort.postMessage({ r: s - 1, delta });
  });
}
