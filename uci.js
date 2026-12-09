#!/usr/bin/env node
// UCI front end for the JavaScript engine (web/engine.js), so it can play in any UCI GUI or on Lichess.
//   node uci.js                      uses web/engine.js next to this file
//   STOCKFIH_ENGINE=path/to/engine.js node uci.js   uses another build of the engine
//   STOCKFIH_ENGINE=wasm node uci.js  uses the WebAssembly core (wasm/), multithreaded (UCI option Threads,
//                                    default: all CPU cores). web/engine.js still handles the board.
// Endgame tables: if web/tb/<ending>.bin.gz exist (node web/build_tables.js), positions with 4 or fewer
// pieces are played perfectly. STOCKFIH_TB=folder points elsewhere; STOCKFIH_TB=off turns them off.
// With the WASM core, positions the tables cover go to the JS search, which probes them.
// The search is synchronous, so "stop" during a search is not seen; time limits end the search instead.
'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const useWasm = /^wasm/i.test(process.env.STOCKFIH_ENGINE || '');
const enginePath = path.resolve(useWasm || !process.env.STOCKFIH_ENGINE ? path.join(__dirname, 'web', 'engine.js') : process.env.STOCKFIH_ENGINE);
const src = fs.readFileSync(enginePath, 'utf8');
const S = new Function('module', src + '\nreturn Stockfih;')({});
// Neural-network evaluation (web/stockfih.nnue, trained with train/nnue). STOCKFIH_NNUE=off uses the classical eval.
const netFile = process.env.STOCKFIH_NNUE === 'off' ? null : path.resolve(process.env.STOCKFIH_NNUE || path.join(__dirname, 'web', 'stockfih.nnue'));
const NET = netFile && fs.existsSync(netFile) ? new Uint8Array(fs.readFileSync(netFile)) : null;
if (NET && S.loadNet) S.loadNet(NET);

// ---- endgame tables (loaded lazily, once the game is down to 5 pieces)
const zlib = require('zlib');
const tbDir = process.env.STOCKFIH_TB === 'off' ? null : path.resolve(process.env.STOCKFIH_TB || path.join(__dirname, 'web', 'tb'));
let TB = null;
const tbTried = new Set();
if (tbDir && fs.existsSync(tbDir)) {
  const tbSrc = fs.readFileSync(path.join(__dirname, 'web', 'tablebase.js'), 'utf8');
  TB = new Function('module', tbSrc + '\nreturn StockfihTB;')({});
}
function tbLoadFor(b) {
  if (!TB) return;
  let n = 0;
  for (let s = 0; s < 64; s++) if (b.sq[s]) n++;
  if (n > 5) return;
  for (const sig of TB.reachable(b.sq)) {
    if (tbTried.has(sig)) continue;
    tbTried.add(sig);
    const f = path.join(tbDir, sig + '.bin.gz');
    if (!fs.existsSync(f)) continue;
    try {
      const buf = zlib.gunzipSync(fs.readFileSync(f));
      TB.load(sig, new Int8Array(buf.buffer, buf.byteOffset, buf.length));
    } catch (e) { send('info string tablebase ' + sig + ' failed: ' + e.message); }
  }
}

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const opts = { hash: 64, overhead: 50, threads: Math.max(1, Math.min(64, (require('os').availableParallelism || (() => require('os').cpus().length))())) };
let wasm = null;  // WebAssembly searcher (pool of threads), built on first use when useWasm
let searcher = null;
let board = new S.Board(START);

const send = s => process.stdout.write(s + '\n');

// Same info line format for both engines.
function sendInfo(info) {
  const sc = info.score;
  let score;
  if (Math.abs(sc) >= S.MATE_BOUND) {
    const plies = S.MATE - Math.abs(sc);
    score = 'mate ' + (sc > 0 ? Math.ceil(plies / 2) : -Math.ceil(plies / 2));
  } else score = 'cp ' + sc;
  send(`info depth ${info.depth} seldepth ${info.seldepth} score ${score} nodes ${info.nodes} nps ${info.nps} time ${info.time}` +
    (info.pv && info.pv.length ? ' pv ' + info.pv.join(' ') : ''));
}

async function newWasm() {
  if (wasm) wasm.terminate();
  const ttBits = Math.max(16, Math.min(26, Math.floor(Math.log2(opts.hash * 1024 * 1024 / 20))));
  const dir = path.join(__dirname, 'wasm');
  if (opts.threads > 1) {
    const { Worker } = require('worker_threads');
    const pool = await require('./wasm/smp.js').create({ wasm: fs.readFileSync(path.join(dir, 'stockfih-mt.wasm')), threads: opts.threads, ttBits, spawn: () => new Worker(path.join(dir, 'smp-worker.js')) });
    if (NET) pool.loadNet(NET);
    pool.onInfo = sendInfo;
    wasm = pool;
  } else {
    const e = await require('./wasm/stockfih-wasm.js').create(fs.readFileSync(path.join(dir, 'stockfih.wasm')), { ttBits });
    if (NET) e.loadNet(NET);
    e.onInfo = sendInfo;
    wasm = { newGame: () => e.newGame(), search: async (b, l) => e.search(b, l), terminate() {} };
  }
}

// Positions the JS engine searches even when the WASM core is on: the endgame tables live in the JS search.
function preferJs(b) {
  if (!TB) return false;
  tbLoadFor(b);
  let n = 0;
  for (let s = 0; s < 64; s++) if (b.sq[s]) n++;
  return n <= 5 && TB.reachable(b.sq).some(sig => TB.has(sig));
}

function newSearcher() {
  // Hash in MB -> table size. Each entry is about 18 bytes over six typed arrays.
  const entries = Math.max(1 << 16, Math.floor(opts.hash * 1024 * 1024 / 18));
  searcher = new S.Searcher(Math.min(26, Math.floor(Math.log2(entries))));
  if (TB && 'tb' in searcher) searcher.tb = TB;
  searcher.onInfo = sendInfo;
}

function setPosition(tokens) {
  let i = 0, fen = START;
  if (tokens[i] === 'startpos') i++;
  else if (tokens[i] === 'fen') {
    i++;
    const parts = [];
    while (i < tokens.length && tokens[i] !== 'moves') parts.push(tokens[i++]);
    fen = parts.join(' ');
  }
  board = new S.Board(fen);
  if (tokens[i] === 'moves') {
    for (i++; i < tokens.length; i++) {
      const m = board.legal().find(x => S.uci(x) === tokens[i]);
      if (!m) { send(`info string illegal move ${tokens[i]}`); break; }
      board.play(m);
    }
  }
}

// Time limits for this move, in ms: { movetime } for "go movetime", { movetime (hard cap), soft } on a clock.
// STOCKFIH_TM=old switches back to the previous fixed budget per move.
const TM = require('./timeman.js');
function allot(g) {
  if (g.movetime) return { movetime: Math.max(10, g.movetime - opts.overhead) };
  const white = board.side === 0;
  const left = white ? g.wtime : g.btime, inc = (white ? g.winc : g.binc) || 0;
  if (left === undefined) return {};  // no clock given
  return (process.env.STOCKFIH_TM === 'old' ? TM.allotOld : TM.allot)({ left, inc, movestogo: g.movestogo || 0, overhead: opts.overhead, moveNo: +board.fen().split(' ')[5] || 20 });
}

async function go(tokens) {
  const g = {};
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i];
    if (['wtime', 'btime', 'winc', 'binc', 'movestogo', 'movetime', 'depth', 'nodes'].includes(k)) g[k] = +tokens[++i];
  }
  if (!searcher) newSearcher();
  tbLoadFor(board);
  const limits = allot(g);
  if (g.depth) limits.depth = g.depth;
  if (g.nodes) limits.nodes = g.nodes;
  if (!limits.movetime && !limits.depth && !limits.nodes) limits.movetime = 5000;  // "go infinite" or bare "go"
  if (useWasm && !preferJs(board)) {
    if (!wasm) await newWasm();
    const r = await wasm.search(board, limits);
    send('bestmove ' + (r.move ? S.uci(r.move) : '0000'));
    return;
  }
  const r = searcher.search(board, limits);
  send('bestmove ' + (r.move ? S.uci(r.move) : '0000'));
}

function setOption(tokens) {
  const ni = tokens.indexOf('name'), vi = tokens.indexOf('value');
  if (ni < 0) return;
  const name = tokens.slice(ni + 1, vi < 0 ? undefined : vi).join(' ').toLowerCase();
  const value = vi < 0 ? '' : tokens.slice(vi + 1).join(' ');
  if (name === 'hash') { opts.hash = Math.max(1, Math.min(1024, +value || 64)); searcher = null; }
  else if (name === 'move overhead') opts.overhead = Math.max(0, Math.min(5000, +value || 0));
  else if (name === 'threads') { opts.threads = Math.max(1, Math.min(64, +value || 1)); if (wasm) { wasm.terminate(); wasm = null; } }
  if (name === 'hash' && wasm) { wasm.terminate(); wasm = null; }
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
let queue = Promise.resolve();
rl.on('line', line => { queue = queue.then(() => handle(line)).catch(e => send('info string error ' + e.message)); });
async function handle(line) {
  const tokens = line.trim().split(/\s+/);
  const cmd = tokens.shift();
  switch (cmd) {
    case 'uci':
      send('id name Stockfih');
      send('id author William');
      send('option name Hash type spin default 64 min 1 max 1024');
      send('option name Move Overhead type spin default 50 min 0 max 5000');
      if (useWasm) send(`option name Threads type spin default ${opts.threads} min 1 max 64`);
      send('uciok');
      break;
    case 'isready': if (!searcher) newSearcher(); send('readyok'); break;
    case 'setoption': setOption(tokens); break;
    case 'ucinewgame': if (searcher) searcher.newGame(); if (wasm) wasm.newGame(); board = new S.Board(START); break;
    case 'position': setPosition(tokens); break;
    case 'go': await go(tokens); break;
    case 'd': send(board.fen()); break;
    case 'quit': process.exit(0);
  }
}
rl.on('close', () => { queue.then(() => process.exit(0)); });
