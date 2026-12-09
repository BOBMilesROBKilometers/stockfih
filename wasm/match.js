#!/usr/bin/env node
// Engine-vs-engine match: JS engine (web/engine.js) and/or the WASM core, single or multi-threaded.
//   node wasm/match.js --a wasm --b js --openings 8moves.epd --games 200 --movetime 100 --concurrency 4
//   node wasm/match.js --a wasm:4 --b wasm:1 --games 100 --movetime 200 --concurrency 1
//   node wasm/match.js --a wasm --b wasm --tma new --tmb old --tc 10+0.1 --games 400 --concurrency 3
// --tc base+inc (seconds) plays on a clock with the time manager in timeman.js (--tma/--tmb: new | old,
// default new) and the hard cap enforced: a side whose clock runs out loses. Use concurrency below the core count.
// Engine spec: js | js:path/to/engine.js | wasm[:threads] | wasmfile:path/to/other.wasm (one thread). --neta/--netb (or --net for both) load an NNUE file into a WASM side. Every opening is played twice with colours swapped.
const fs = require('fs'), path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ROOT = path.join(__dirname, '..');

if (isMainThread) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  const games = +(args.games || 200), conc = +(args.concurrency || 4);
  const lines = fs.readFileSync(args.openings || path.join(__dirname, 'openings.epd'), 'utf8').split('\n').filter(l => l.trim());
  let s = +(args.seed || 7);
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const ops = [];
  for (let i = 0; i < Math.ceil(games / 2); i++) ops.push(lines[Math.floor(rnd() * lines.length)]);
  let next = 0, done = 0, w = 0, d = 0, l = 0, flags = 0;
  const used = { a: [0, 0], b: [0, 0] };  // [ms thought, moves]
  const pgns = [], pairScore = {}, t0 = Date.now();
  const elo = p => -400 * Math.log10(1 / Math.min(Math.max(p, 1e-3), 1 - 1e-3) - 1);
  function report(final) {
    const n = w + d + l, sc = (w + d / 2) / n;
    const ps = Object.values(pairScore).filter(x => x.n === 2).map(x => x.s / 2);
    let err = NaN;
    if (ps.length > 1) {
      const mu = ps.reduce((a, b) => a + b, 0) / ps.length;
      const sd = Math.sqrt(ps.reduce((a, b) => a + (b - mu) ** 2, 0) / (ps.length - 1) / ps.length);
      err = (elo(mu + 1.96 * sd) - elo(mu - 1.96 * sd)) / 2;
    }
    const tmName = args.tc ? ` [${args.tma || 'new'} vs ${args.tmb || 'new'} @${args.tc}, ${flags} lost on time, avg ms/move ${(used.a[0] / used.a[1]).toFixed(0)} vs ${(used.b[0] / used.b[1]).toFixed(0)}]` : '';
    console.log(`${final ? 'FINAL ' : ''}${args.a} vs ${args.b}${tmName}: ${n} games  +${w} =${d} -${l}  score ${(100 * sc).toFixed(1)}%  Elo ${elo(sc).toFixed(1)} +/- ${err.toFixed(1)}  (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  for (let k = 0; k < conc; k++) {
    const wk = new Worker(__filename, { workerData: args });
    const feed = () => { if (next < games) { const i = next++; wk.postMessage({ i, fen: ops[i >> 1], aWhite: i % 2 === 0 }); } else wk.postMessage({ quit: true }); };
    wk.on('message', m => {
      if (m.ready) return feed();
      if (m.flag) flags++;
      if (m.used) for (const k of ['a', 'b']) { used[k][0] += m.used[k][0]; used[k][1] += m.used[k][1]; }
      if (m.r === 1) w++; else if (m.r === 0) l++; else d++;
      const p = pairScore[m.i >> 1] || (pairScore[m.i >> 1] = { s: 0, n: 0 });
      p.s += m.r; p.n++;
      pgns.push(m.pgn);
      if (++done % 20 === 0) report(false);
      if (done === games) { report(true); if (args.out) fs.writeFileSync(args.out, pgns.join('\n\n') + '\n'); }
      feed();
    });
  }
} else {
  const a = workerData;
  const JS = require(path.join(ROOT, 'web/engine.js'));
  async function makeEngine(spec, net) {
    const [kind, opt] = spec.split(':');
    if (kind === 'js') {
      const src = fs.readFileSync(opt ? path.resolve(opt) : path.join(ROOT, 'web/engine.js'), 'utf8');
      const S = new Function('module', src + '\nreturn Stockfih;')({});
      const se = new S.Searcher(+(a.ttbits || 20));
      return { S, newGame: () => se.newGame(), search: (b, lim) => se.search(opt ? replay(S, b) : b, lim) };
    }
    const threads = kind === 'wasmfile' ? 1 : +(opt || 1);
    if (threads === 1) {
      const W = require('./stockfih-wasm.js');
      const e = await W.create(fs.readFileSync(kind === 'wasmfile' ? path.resolve(opt) : path.join(__dirname, 'stockfih.wasm')), { ttBits: +(a.ttbits || 20) });
      if (net) e.loadNet(fs.readFileSync(net));
      return { newGame: () => e.newGame(), search: (b, lim) => e.search(b, lim) };
    }
    const SMP = require('./smp.js');
    const pool = await SMP.create({ wasm: fs.readFileSync(path.join(__dirname, 'stockfih-mt.wasm')), threads, ttBits: +(a.ttbits || 20), spawn: () => new Worker(path.join(__dirname, 'smp-worker.js')) });
    if (net) pool.loadNet(fs.readFileSync(net));
    return { newGame: () => pool.newGame(), search: (b, lim) => pool.search(b, lim), quit: () => pool.terminate() };
  }
  // A JS engine loaded from another file has its own Board class: rebuild the game in it (keeps repetition history).
  function replay(S, b) { const nb = new S.Board(b.startFen); for (const m of b.moves) nb.play(m); return nb; }
  (async () => {
    const A = await makeEngine(a.a, a.neta || a.net), B = await makeEngine(a.b, a.netb || a.net);
    const TM = require(path.join(ROOT, 'timeman.js'));
    const tc = a.tc ? a.tc.split('+').map(x => 1000 * +x) : null;
    const tmA = (a.tma || 'new') === 'old' ? TM.allotOld : TM.allot, tmB = (a.tmb || 'new') === 'old' ? TM.allotOld : TM.allot;
    const limits = a.nodes ? { nodes: +a.nodes } : a.depth ? { depth: +a.depth } : { movetime: +(a.movetime || 100) };
    parentPort.on('message', async msg => {
      if (msg.quit) { if (A.quit) A.quit(); if (B.quit) B.quit(); process.exit(0); }
      const { i, fen, aWhite } = msg;
      const b = new JS.Board(fen); b.startFen = fen;
      A.newGame(); B.newGame();
      let result = null, flag = false; const sans = [];
      const clock = tc ? { a: tc[0], b: tc[0] } : null, used = { a: [0, 0], b: [0, 0] };
      for (let ply = 0; ply < 500; ply++) {
        const r = b.result();
        if (r) { result = r === 'checkmate' ? (b.side === 0 ? '0-1' : '1-0') : '1/2-1/2'; break; }
        const aToMove = (b.side === 0) === aWhite;
        const side = aToMove ? 'a' : 'b';
        const lim = clock ? (aToMove ? tmA : tmB)({ left: clock[side], inc: tc[1], overhead: +(a.overhead || 30), moveNo: +b.fen().split(' ')[5] || 20 }) : limits;
        const t0 = Date.now();
        const res = await (aToMove ? A : B).search(b, lim);
        if (clock) {
          const ms = Date.now() - t0;
          used[side][0] += ms; used[side][1]++;
          clock[side] -= ms;
          if (clock[side] < 0) { flag = true; result = (b.side === 0) ? '0-1' : '1-0'; break; }
          clock[side] += tc[1];
        }
        const u = JS.uci(res.move), mv = b.legal().find(m => JS.uci(m) === u);
        if (!mv) { result = (aToMove === aWhite) ? '0-1' : '1-0'; break; }  // illegal move loses (side to move is white iff aToMove === aWhite)
        sans.push(b.san(mv)); b.play(mv);
      }
      if (result === null) result = '1/2-1/2';
      const ws = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5, r = aWhite ? ws : 1 - ws;
      const pgn = `[White "${aWhite ? a.a : a.b}"]\n[Black "${aWhite ? a.b : a.a}"]\n[FEN "${fen}"]\n[SetUp "1"]\n[Result "${result}"]\n\n${sans.join(' ')} ${result}`;
      parentPort.postMessage({ i, r, pgn, flag, used });
    });
    parentPort.postMessage({ ready: true });
  })();
}
