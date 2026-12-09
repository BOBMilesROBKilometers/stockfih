// Keep quiet positions: not in check and the classical static eval equals the classical quiescence score.
//   node quiet_filter.js ../../web/engine.js in.txt out.txt   (lines FEN|...; passes matching lines through)

const fs = require('fs'), path = require('path'), readline = require('readline');
const S = require(path.resolve(process.argv[2]));
S.useNet && S.useNet(false);
const searcher = new S.Searcher(16);
const out = fs.createWriteStream(process.argv[4]);
let n = 0, k = 0;
const rl = readline.createInterface({ input: fs.createReadStream(process.argv[3]) });
rl.on('line', l => { n++; const fen = l.split('|')[0]; const b = new S.Board(fen);
  if (!b.inCheck() && S.classicalEvaluate(b) === searcher.qsearch(b, -1000000, 1000000, 0)) { out.write(l + '\n'); k++; } });
rl.on('close', () => { out.end(); console.log(process.argv[3], n, k); });
