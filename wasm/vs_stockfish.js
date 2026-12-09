#!/usr/bin/env node
// Rate the WASM engine against Stockfish's UCI_Elo levels (Stockfish's scale, not FIDE).
//   node wasm/vs_stockfish.js --engine wasm:1 --levels 2400,2600,2800 --games 20 --movetime 1000 --concurrency 3
// --book 1 plays Stockfih's moves from the play page's opening book (web/book.js) while in book; use --openings startpos.
// Each level gets --games games (colours alternate, openings from --openings). Prints per-level scores and a
// maximum-likelihood rating with a 95% interval.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ROOT = path.join(__dirname, '..');

class UciEngine {
  constructor(cmd) {
    this.p = spawn(cmd); this.buf = ''; this.waiters = [];
    this.p.stdout.on('data', d => {
      this.buf += d; let i;
      while ((i = this.buf.indexOf('\n')) >= 0) { const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1); const w = this.waiters[0]; if (w && w.test(line)) { this.waiters.shift(); w.resolve(line); } }
    });
  }
  send(s) { this.p.stdin.write(s + '\n'); }
  wait(re) { return new Promise(resolve => this.waiters.push({ test: l => re.test(l), resolve })); }
  async init(elo) {
    this.send('uci'); await this.wait(/^uciok/);
    this.send('setoption name Threads value 1'); this.send('setoption name Hash value 64');
    if (String(elo).startsWith('skill')) this.send(`setoption name Skill Level value ${String(elo).slice(5)}`);
    else { this.send('setoption name UCI_LimitStrength value true'); this.send(`setoption name UCI_Elo value ${elo}`); }
    this.send('isready'); await this.wait(/^readyok/);
  }
  async go(fen, moves, ms) { this.send(`position fen ${fen}${moves.length ? ' moves ' + moves.join(' ') : ''}`); this.send(process.env.SF_NODES ? `go nodes ${process.env.SF_NODES}` : `go movetime ${ms}`); return (await this.wait(/^bestmove/)).split(/\s+/)[1]; }
  quit() { this.send('quit'); }
}

if (isMainThread) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  const levels = (args.levels || '2400,2600,2800').split(',').map(x => /^\d+$/.test(x) ? +x : x), per = +(args.games || 20), conc = +(args.concurrency || 3);
  const lines = args.openings === 'startpos' ? ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'] : fs.readFileSync(args.openings || '/tmp/8moves.epd', 'utf8').split('\n').filter(Boolean);
  let s = +(args.seed || 11);
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const jobs = [];
  for (const elo of levels) for (let g = 0; g < per; g += 2) { const fen = lines[Math.floor(rnd() * lines.length)]; jobs.push({ elo, fen, white: true }, { elo, fen, white: false }); }
  const res = {}; let next = 0, done = 0; const pgns = [];
  function summary() {
    const games = [];
    for (const e in res) if (/^\d+$/.test(e)) for (const r of res[e]) games.push([+e, r]);
    const ll = R => games.reduce((a, [e, r]) => { const p = 1 / (1 + 10 ** ((e - R) / 400)); return a + r * Math.log(p) + (1 - r) * Math.log(1 - p); }, 0);
    let best = 0, bl = -Infinity; for (let R = 800; R <= 3500; R++) { const v = ll(R); if (v > bl) { bl = v; best = R; } }
    let lo = best, hi = best; while (lo > 1000 && ll(lo) > bl - 1.92) lo--; while (hi < 4000 && ll(hi) > bl - 1.92) hi++;
    for (const e of levels) if (res[e]) { const a = res[e]; console.log(`  vs SF ${e}: ${a.reduce((x, y) => x + y, 0)}/${a.length}`); }
    console.log(`${args.engine || 'wasm:1'} @ ${args.movetime || 1000}ms: ${games.length} games, rating ${best} (95% ${lo}-${hi})`);
  }
  for (let k = 0; k < conc; k++) {
    const wk = new Worker(__filename, { workerData: args });
    const feed = () => wk.postMessage(next < jobs.length ? jobs[next++] : { quit: true });
    wk.on('message', m => {
      if (m.ready) return feed();
      (res[m.elo] = res[m.elo] || []).push(m.r); pgns.push(m.pgn);
      if (++done % 10 === 0 || done === jobs.length) summary();
      if (done === jobs.length && args.out) fs.writeFileSync(args.out, pgns.join('\n\n') + '\n');
      feed();
    });
  }
} else {
  const a = workerData, JS = require(path.join(ROOT, 'web/engine.js'));
  if (+a.book) { global.self = global; global.Stockfih = JS; require(path.join(ROOT, 'web/book_data.js')); require(path.join(ROOT, 'web/book.js')); }
  (async () => {
    const [kind, opt] = (a.engine || 'wasm:1').split(':'), threads = kind === 'wasmfile' ? 1 : +(opt || 1);
    let eng;
    if (kind === 'js') { const se = new JS.Searcher(20); eng = { newGame: () => se.newGame(), search: (b, l) => se.search(b, l) }; }
    else if (kind === 'wasmfile' || threads === 1) { const e = await require('./stockfih-wasm.js').create(fs.readFileSync(kind === 'wasmfile' ? path.resolve(opt) : path.join(__dirname, 'stockfih.wasm')), { ttBits: 22 }); if (a.net) e.loadNet(fs.readFileSync(a.net)); eng = e; }
    else {
      const pool = await require('./smp.js').create({ wasm: fs.readFileSync(path.join(__dirname, 'stockfih-mt.wasm')), threads, ttBits: 22, spawn: () => new Worker(path.join(__dirname, 'smp-worker.js')) });
      eng = { newGame: () => pool.newGame(), search: (b, l) => pool.search(b, l), quit: () => pool.terminate() };
    }
    const ms = +(a.movetime || 1000);
    parentPort.on('message', async job => {
      if (job.quit) { if (eng.quit) eng.quit(); process.exit(0); }
      const sf = new UciEngine(a.stockfish || '/usr/games/stockfish'); await sf.init(job.elo);
      const b = new JS.Board(job.fen), ucis = []; let result = null; const sans = [];
      eng.newGame();
      for (let ply = 0; ply < 400; ply++) {
        const r = b.result();
        if (r) { result = r === 'checkmate' ? (b.side === 0 ? '0-1' : '1-0') : '1/2-1/2'; break; }
        const ours = (b.side === 0) === job.white;
        const bm = ours && +a.book ? self.StockfihBook.pick(b) : 0;
        const u = bm ? JS.uci(bm) : ours ? JS.uci((await eng.search(b, { movetime: ms })).move) : await sf.go(job.fen, ucis, +(a.sfms || ms));
        const m = b.legal().find(x => JS.uci(x) === u);
        if (!m) { result = b.side === 0 ? '0-1' : '1-0'; break; }
        sans.push(b.san(m)); b.play(m); ucis.push(u);
      }
      sf.quit();
      if (!result) result = '1/2-1/2';
      const ws = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5, r = job.white ? ws : 1 - ws;
      parentPort.postMessage({ elo: job.elo, r, pgn: `[White "${job.white ? 'Stockfih' : 'SF' + job.elo}"]\n[Black "${job.white ? 'SF' + job.elo : 'Stockfih'}"]\n[FEN "${job.fen}"]\n[SetUp "1"]\n[Result "${result}"]\n\n${sans.join(' ')} ${result}` });
    });
    parentPort.postMessage({ ready: true });
  })();
}
