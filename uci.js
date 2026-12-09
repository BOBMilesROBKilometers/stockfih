#!/usr/bin/env node
// UCI front end for the JavaScript engine (web/engine.js), so it can play in any UCI GUI or on Lichess.
//   node uci.js                      uses web/engine.js next to this file
//   STOCKFIH_ENGINE=path/to/engine.js node uci.js   uses another build of the engine
// The search is synchronous, so "stop" during a search is not seen; time limits end the search instead.
'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const enginePath = path.resolve(process.env.STOCKFIH_ENGINE || path.join(__dirname, 'web', 'engine.js'));
const src = fs.readFileSync(enginePath, 'utf8');
const S = new Function('module', src + '\nreturn Stockfih;')({});

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const opts = { hash: 64, overhead: 50 };
let searcher = null;
let board = new S.Board(START);

const send = s => process.stdout.write(s + '\n');

function newSearcher() {
  // Hash in MB -> table size. Each entry is about 18 bytes over six typed arrays.
  const entries = Math.max(1 << 16, Math.floor(opts.hash * 1024 * 1024 / 18));
  searcher = new S.Searcher(Math.min(26, Math.floor(Math.log2(entries))));
  searcher.onInfo = info => {
    const sc = info.score;
    let score;
    if (Math.abs(sc) >= S.MATE_BOUND) {
      const plies = S.MATE - Math.abs(sc);
      score = 'mate ' + (sc > 0 ? Math.ceil(plies / 2) : -Math.ceil(plies / 2));
    } else score = 'cp ' + sc;
    send(`info depth ${info.depth} seldepth ${info.seldepth} score ${score} nodes ${info.nodes} nps ${info.nps} time ${info.time}` +
      (info.pv && info.pv.length ? ' pv ' + info.pv.join(' ') : ''));
  };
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

// Time to spend on this move, in ms.
function allot(g) {
  if (g.movetime) return Math.max(10, g.movetime - opts.overhead);
  const white = board.side === 0;
  const left = white ? g.wtime : g.btime, inc = (white ? g.winc : g.binc) || 0;
  if (left === undefined) return 0;  // no clock given
  const mtg = g.movestogo ? Math.min(g.movestogo, 40) : 30;
  let t = left / mtg + inc * 0.8;
  t = Math.min(t, left * 0.25, left - opts.overhead - 50);
  return Math.max(10, Math.floor(t - opts.overhead));
}

function go(tokens) {
  const g = {};
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i];
    if (['wtime', 'btime', 'winc', 'binc', 'movestogo', 'movetime', 'depth', 'nodes'].includes(k)) g[k] = +tokens[++i];
  }
  if (!searcher) newSearcher();
  const limits = {};
  const t = allot(g);
  if (t) limits.movetime = t;
  if (g.depth) limits.depth = g.depth;
  if (g.nodes) limits.nodes = g.nodes;
  if (!limits.movetime && !limits.depth && !limits.nodes) limits.movetime = 5000;  // "go infinite" or bare "go"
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
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', line => {
  const tokens = line.trim().split(/\s+/);
  const cmd = tokens.shift();
  switch (cmd) {
    case 'uci':
      send('id name Stockfih');
      send('id author William');
      send('option name Hash type spin default 64 min 1 max 1024');
      send('option name Move Overhead type spin default 50 min 0 max 5000');
      send('uciok');
      break;
    case 'isready': if (!searcher) newSearcher(); send('readyok'); break;
    case 'setoption': setOption(tokens); break;
    case 'ucinewgame': if (searcher) searcher.newGame(); board = new S.Board(START); break;
    case 'position': setPosition(tokens); break;
    case 'go': go(tokens); break;
    case 'd': send(board.fen()); break;
    case 'quit': process.exit(0);
  }
});
rl.on('close', () => process.exit(0));
