#!/usr/bin/env node
// Engine-vs-engine match for the JS engine (two versions of engine.js and/or two weight sets).
//   node train/match.js --a web/engine.js --pa new.json --b old_engine.js --pb old.json \
//        --openings 8moves.epd --games 400 --movetime 50 --concurrency 4 [--nodes N] [--sa search.json --sb ...]
//        [--na net.bin --nb other.bin]  (NNUE weights for A / B)
// Every opening is played twice with colours swapped. Prints W/D/L for A and the Elo difference.
const fs = require('fs');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

function loadEngine(file, params, searchParams, net) {
  const src = fs.readFileSync(path.resolve(file), 'utf8');
  const S = new Function('module', src + '\nreturn Stockfih;')({});
  if (net) S.loadNet(new Uint8Array(fs.readFileSync(net)));
  if (params) S.setParams(JSON.parse(fs.readFileSync(params, 'utf8')));
  if (searchParams) S.setSearchParams(JSON.parse(fs.readFileSync(searchParams, 'utf8')));
  return S;
}

if (isMainThread) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  const games = +(args.games || 200), conc = +(args.concurrency || 4);
  const lines = fs.readFileSync(args.openings, 'utf8').split('\n').filter(l => l.trim());
  let s = +(args.seed || 7);
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const ops = [];
  for (let i = 0; i < Math.ceil(games / 2); i++) ops.push(lines[Math.floor(rnd() * lines.length)]);
  let next = 0, done = 0, w = 0, d = 0, l = 0;
  const pgns = [];
  const pairs = [];  // pentanomial bookkeeping: score per opening pair
  const pairScore = {};
  const t0 = Date.now();
  function report(final) {
    const n = w + d + l, sc = (w + d / 2) / n;
    const p = Math.min(Math.max(sc, 1e-3), 1 - 1e-3);
    const elo = -400 * Math.log10(1 / p - 1);
    // error bar from pair scores (pentanomial), robust to colour/opening correlation
    const ps = Object.values(pairScore).filter(x => x.n === 2).map(x => x.s / 2);
    let err = NaN;
    if (ps.length > 1) {
      const mu = ps.reduce((a, b) => a + b, 0) / ps.length;
      const sd = Math.sqrt(ps.reduce((a, b) => a + (b - mu) ** 2, 0) / (ps.length - 1) / ps.length);
      const hi = Math.min(mu + 1.96 * sd, 0.999), lo = Math.max(mu - 1.96 * sd, 0.001);
      err = (-400 * Math.log10(1 / hi - 1) - -400 * Math.log10(1 / lo - 1)) / 2;
    }
    console.log(`${final ? 'FINAL ' : ''}${n} games: A +${w} =${d} -${l}  score ${(100 * sc).toFixed(1)}%  Elo ${elo.toFixed(1)} +/- ${err.toFixed(1)}  (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  for (let k = 0; k < conc; k++) {
    const wk = new Worker(__filename, { workerData: args });
    const feed = () => { if (next < games) { const i = next++; wk.postMessage({ i, fen: ops[i >> 1], aWhite: i % 2 === 0 }); } else wk.terminate(); };
    wk.on('message', m => {
      if (m.r === 1) w++; else if (m.r === 0) l++; else d++;
      const ps = pairScore[m.i >> 1] || (pairScore[m.i >> 1] = { s: 0, n: 0 });
      ps.s += m.r; ps.n++;
      pgns.push(m.pgn);
      if (++done % 50 === 0) report(false);
      if (done === games) { report(true); if (args.out) fs.writeFileSync(args.out, pgns.join('\n\n') + '\n'); }
      feed();
    });
    feed();
  }
} else {
  const a = workerData;
  const A = loadEngine(a.a, a.pa, a.sa, a.na), B = loadEngine(a.b, a.pb, a.sb, a.nb);
  if (a.nsa) A.setNetScale(+a.nsa); if (a.nsb) B.setNetScale(+a.nsb);
  const sa = new A.Searcher(18), sb = new B.Searcher(18);
  const limits = a.nodes ? { nodes: +a.nodes } : { movetime: +(a.movetime || 50) };
  parentPort.on('message', ({ i, fen, aWhite }) => {
    const ba = new A.Board(fen), bb = new B.Board(fen);
    sa.newGame(); sb.newGame();
    let result = null; const sans = [];
    for (let ply = 0; ply < 500 && result === null; ply++) {
      const r = ba.result();
      if (r) { result = r === 'checkmate' ? (ba.side === 0 ? '0-1' : '1-0') : '1/2-1/2'; break; }
      const aToMove = (ba.side === 0) === aWhite;
      const res = aToMove ? sa.search(ba, limits) : sb.search(bb, limits);
      const u = (aToMove ? A : B).uci(res.move);
      const mv = ba.legal().find(m => A.uci(m) === u), mvb = bb.legal().find(m => B.uci(m) === u);
      sans.push(ba.san(mv));
      ba.play(mv); bb.play(mvb);
    }
    if (result === null) result = '1/2-1/2';
    const whiteScore = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
    const r = aWhite ? whiteScore : 1 - whiteScore;
    const pgn = `[White "${aWhite ? 'A' : 'B'}"]\n[Black "${aWhite ? 'B' : 'A'}"]\n[FEN "${fen}"]\n[SetUp "1"]\n[Result "${result}"]\n\n${sans.join(' ')} ${result}`;
    parentPort.postMessage({ i, r, pgn });
  });
}
