// Measure what the endgame tablebases are worth.
//
//   node web/tb_match.js pairs <epd> [movetime_ms] [from] [to]
//       Plays each position twice (colours swapped): Stockfih with tablebases vs Stockfih without.
//       Prints one result line per game; summarise with the `summary` mode.
//   node web/tb_match.js convert <sig> <count> [movetime_ms]
//       Random won positions of a 4-piece ending: Stockfih (with / without tables) plays the winning
//       side against a perfect tablebase defender. Reports how often it mates before the 50-move rule.
//   node web/tb_match.js summary <file...>
//
// Tables are read from web/tb/<sig>.bin.gz (made by build_tables.js).
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const S = require('./engine.js'), TB = require('./tablebase.js');

const dir = path.join(__dirname, 'tb');
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.bin.gz')) continue;
  const buf = zlib.gunzipSync(fs.readFileSync(path.join(dir, f)));
  TB.load(f.replace('.bin.gz', ''), new Int8Array(buf.buffer, buf.byteOffset, buf.length));
}

function play(fen, white, black, movetime, maxPlies) {
  const b = new S.Board(fen);
  let res = null, plies = 0;
  while (!(res = b.result()) && plies < maxPlies) {
    const eng = b.side === 0 ? white : black;
    const r = eng.search(b, { movetime });
    if (!r.move) break;
    b.play(r.move); plies++;
  }
  // score from White's view
  let score = 0.5;
  if (res === 'checkmate') score = b.side === 0 ? 0 : 1;
  return { res: res || 'maxplies', score, plies };
}

const mode = process.argv[2];
if (mode === 'pairs') {
  const fens = fs.readFileSync(process.argv[3], 'utf8').trim().split('\n');
  const mt = +(process.argv[4] || 100), from = +(process.argv[5] || 0), to = +(process.argv[6] || fens.length);
  const withTB = new S.Searcher(18), noTB = new S.Searcher(18);
  withTB.tb = TB;
  for (let i = from; i < Math.min(to, fens.length); i++) {
    const fen = fens[i], stm = fen.split(' ')[1] === 'w' ? 0 : 1;
    for (const tbSide of [stm, stm ^ 1]) {
      withTB.newGame(); noTB.newGame();
      const g = play(fen, tbSide === 0 ? withTB : noTB, tbSide === 0 ? noTB : withTB, mt, 300);
      const tbScore = tbSide === 0 ? g.score : 1 - g.score;
      console.log(JSON.stringify({ i, fen, tbSide, tbScore, res: g.res, plies: g.plies }));
    }
  }
} else if (mode === 'summary') {
  let n = 0, s = 0, w = 0, l = 0, d = 0, diff = 0;
  const byPos = new Map();
  for (const f of process.argv.slice(3)) for (const line of fs.readFileSync(f, 'utf8').trim().split('\n')) {
    if (!line.startsWith('{')) continue;
    const r = JSON.parse(line); n++; s += r.tbScore;
    if (r.tbScore === 1) w++; else if (r.tbScore === 0) l++; else d++;
    byPos.set(r.i, (byPos.get(r.i) || 0) + r.tbScore);
  }
  for (const v of byPos.values()) if (v !== 1) diff++;
  const p = s / n, elo = -400 * Math.log10(1 / p - 1);
  const se = Math.sqrt(p * (1 - p) / n), lo = -400 * Math.log10(1 / Math.max(1e-6, p - 1.96 * se) - 1), hi = -400 * Math.log10(1 / Math.min(1 - 1e-6, p + 1.96 * se) - 1);
  console.log(`games ${n}: with tables +${w} -${l} =${d}, score ${(100 * p).toFixed(1)}%, Elo ${elo.toFixed(0)} (95% ${lo.toFixed(0)}..${hi.toFixed(0)}), positions where the pair result differed: ${diff}/${byPos.size}`);
} else if (mode === 'convert') {
  const sig = process.argv[3], count = +process.argv[4], mt = +(process.argv[5] || 100);
  const T = TB.tables.get(sig);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  // Perfect defender: delays mate as long as possible (sc = value for the defender).
  const defender = { search(b) {
    let best = -Infinity, bm = 0;
    for (const m of b.legal()) { b.make(m); const v = TB.probe(b.sq, b.side); b.unmake(); const sc = v > 0 ? -1000 + v : v < 0 ? 1000 + v : 0; if (sc > best || bm === 0) { best = sc; bm = m; } }
    return { move: bm };
  } };
  const fens = [];
  const ksq = []; for (let s = 0; s < 64; s++) if (T.pawns ? (s & 7) <= 3 : ((s & 7) <= 3 && (s >> 3) <= (s & 7))) ksq.push(s);
  while (fens.length < count) {
    const idx = Math.floor(rnd() * T.size / 2) * 2; // White to move
    const v = T.val[idx];
    if (v <= 20) continue; // wins with mate in >= 20 plies
    let r = idx >> 1; const sq = []; for (let k = T.n - 1; k >= 1; k--) { sq[k] = r & 63; r >>= 6; } sq[0] = ksq[r];
    const bd = new Array(64).fill(0); sq.forEach((s, k) => bd[s] = T.codes[k]);
    let fen = ''; for (let rk = 7; rk >= 0; rk--) { let e = 0; for (let f = 0; f < 8; f++) { const p = bd[rk * 8 + f]; if (!p) { e++; continue; } if (e) { fen += e; e = 0; } const ch = ' pnbrqk'[Math.abs(p)]; fen += p > 0 ? ch.toUpperCase() : ch; } if (e) fen += e; if (rk) fen += '/'; }
    fens.push({ fen: fen + ' w - - 0 1', dtm: v - 1 });
  }
  for (const useTB of [false, true]) {
    const eng = new S.Searcher(18); eng.tb = useTB ? TB : null;
    let mates = 0, extra = 0;
    for (const { fen, dtm } of fens) {
      eng.newGame();
      const g = play(fen, eng, defender, mt, 400);
      if (g.res === 'checkmate' && g.score === 1) { mates++; extra += g.plies - dtm; }
    }
    console.log(`${sig} ${useTB ? 'with' : 'without'} tables: mated ${mates}/${fens.length} before the 50-move rule` + (mates ? `, ${(extra / mates / 2).toFixed(1)} moves slower than perfect on average` : ''));
  }
}
