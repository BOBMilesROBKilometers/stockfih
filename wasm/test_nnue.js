// Checks the WASM NNUE path (incremental accumulators) against a from-scratch JS implementation of the
// net format, using a random net and random games. node wasm/test_nnue.js [net file]
const fs = require('fs'), path = require('path');
const JS = require('../web/engine.js'), W = require('./stockfih-wasm.js');
function randomNet(H, v2) {
  const HA = v2 ? H + 8 : H, n = 768 * HA + HA + 2 * H, buf = Buffer.alloc(8 + 2 * n + 4);
  buf.writeUInt32LE(v2 ? 0x324E4653 : 0x314E4653, 0); buf.writeUInt32LE(H, 4);
  let s = 12345; const r = k => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor(s / 2147483648 * (2 * k + 1)) - k; };
  for (let f = 0; f < 768; f++) for (let j = 0; j < HA; j++) buf.writeInt16LE(j < H ? r(60) : j === H ? r(400) : 0, 8 + 2 * (f * HA + j));
  for (let i = 0; i < HA; i++) buf.writeInt16LE(i < H ? r(100) : 0, 8 + 2 * (768 * HA + i));
  for (let i = 0; i < 2 * H; i++) buf.writeInt16LE(r(64), 8 + 2 * (769 * HA + i));
  buf.writeInt32LE(r(20000), 8 + 2 * n);
  return buf;
}
function refEval(net, b) {
  const H = net.readUInt32LE(4), v2 = net.readUInt32LE(0) === 0x324E4653, HA = v2 ? H + 8 : H;
  const w1 = o => net.readInt16LE(8 + 2 * o), acc = [new Int32Array(HA), new Int32Array(HA)];
  for (let j = 0; j < HA; j++) acc[0][j] = acc[1][j] = w1(768 * HA + j);
  for (let s = 0; s < 64; s++) {
    const p = b.sq[s]; if (!p) continue;
    const pt = Math.abs(p), white = p > 0;
    for (const persp of [0, 1]) {
      const own = (persp === 0) === white ? 0 : 1, sq = persp === 0 ? s : s ^ 56, f = (own * 6 + pt - 1) * 64 + sq;
      for (let j = 0; j < HA; j++) acc[persp][j] += w1(f * HA + j);
    }
  }
  const us = acc[b.side], them = acc[b.side ^ 1], cr = x => { x = Math.max(0, Math.min(255, x)); return x * x; };
  let sum = 0;
  for (let j = 0; j < H; j++) sum += cr(us[j]) * net.readInt16LE(8 + 2 * (769 * HA + j)) + cr(them[j]) * net.readInt16LE(8 + 2 * (769 * HA + H + j));
  let v = Math.trunc((sum / 255 + net.readInt32LE(8 + 2 * (769 * HA + 2 * H))) * 400 / (255 * 64));
  if (v2) v += (us[H] - them[H]) >> 2;
  return Math.max(-20000, Math.min(20000, v));
}
async function run(net, label) {
  const w = await W.create(fs.readFileSync(path.join(__dirname, 'stockfih.wasm')), { ttBits: 16 });
  if (!w.loadNet(net)) { console.log('net rejected'); process.exit(1); }
  const X = w.exports;
  let s = 7, bad = 0, n = 0;
  const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  // Walk random games inside WASM with make/unmake (incremental path) via a tiny search, and compare
  // evaluations at the root of each position after set_position (full refresh) and after a depth-3 search
  // (which leaves the board where it started, so accumulators must have been restored correctly).
  for (let g = 0; g < 60; g++) {
    const b = new JS.Board();
    for (let p = 0; p < 80; p++) {
      const l = b.legal(); if (!l.length) break;
      b.play(l[Math.floor(r() * l.length)]);
      w.setPosition(b.fen(), []);
      const want = refEval(net, b), got = X.eval_pos(w.thread);
      X.search(w.thread, 0, 3, 0, 0);
      const after = X.eval_pos(w.thread);
      n++; if (want !== got || got !== after) { if (bad++ < 5) console.log('MISMATCH', b.fen(), want, got, after); }
    }
  }
  // every node of a perft tree (make, unmake, null moves): incremental accumulators == full refresh
  for (const fen of ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1']) {
    w.setPosition(fen, []); const nb = X.nn_perft_check(w.thread, 3); if (nb) bad += nb; console.log('perft accumulator check', nb ? 'FAIL ' + nb : 'ok');
  }
  console.log(`${label}: ${n} positions, ${bad} mismatches`);
  const t = Date.now(); const res = w.search(new JS.Board(), { depth: 10 }); console.log(`${label} depth 10: ${res.info.nodes} nodes, ${Math.round(res.info.nodes / (Date.now() - t))}k nps`);
  return bad;
}
(async () => {
  let bad = 0;
  if (process.argv[2]) bad += await run(fs.readFileSync(process.argv[2]), process.argv[2]);
  else { bad += await run(randomNet(128, false), 'random SFN1 net'); bad += await run(randomNet(128, true), 'random SFN2 net'); }
  console.log(bad ? 'FAILURES' : 'ALL OK');
})();
