// Build every endgame table with up to 4 pieces and write them gzipped to web/tb/<sig>.bin.gz.
// Usage: node web/build_tables.js [sig ...]   (no args = all)
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const TB = require('./tablebase.js');
TB.log = m => console.log(m);
const P = ['Q', 'R', 'B', 'N', 'P'];
let sigs = process.argv.slice(2);
if (!sigs.length) {
  const set = new Set();
  for (const a of P) set.add(TB.sigOf([6, -6, 'PNBRQ'.indexOf(a) + 1]).sig);
  for (let i = 0; i < 5; i++) for (let j = i; j < 5; j++) set.add(TB.sigOf([6, -6, 'PNBRQ'.indexOf(P[i]) + 1, 'PNBRQ'.indexOf(P[j]) + 1]).sig);
  for (const a of P) for (const b of P) set.add(TB.sigOf([6, -6, 'PNBRQ'.indexOf(a) + 1, -('PNBRQ'.indexOf(b) + 1)]).sig);
  sigs = [...set];
}
const out = path.join(__dirname, 'tb');
fs.mkdirSync(out, { recursive: true });
let total = 0;
for (const s of sigs) TB.build(s);
for (const [s, T] of TB.tables) {
  const gz = zlib.gzipSync(Buffer.from(T.val.buffer), { level: 9 });
  fs.writeFileSync(path.join(out, s + '.bin.gz'), gz);
  total += gz.length;
  console.log(s, T.size, '->', gz.length);
}
console.log('tables', TB.tables.size, 'total gz bytes', total);
