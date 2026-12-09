// Stockfih in JavaScript: a port of engine/stockfih (evaluate.py + search.py), tuned for speed.
// Board uses python-chess square numbering (a1 = 0, h8 = 63) so the PeSTO tables index the same way.
// Pieces: 1..6 = P N B R Q K for White, -1..-6 for Black. Side: 0 = White, 1 = Black.
var Stockfih = (function () {
  'use strict';
  const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
  const FLAG_EP = 1, FLAG_CASTLE = 2, FLAG_DOUBLE = 4;
  const mkMove = (f, t, promo, flag) => f | (t << 6) | ((promo || 0) << 12) | ((flag || 0) << 15);
  const mFrom = m => m & 63, mTo = m => (m >> 6) & 63, mPromo = m => (m >> 12) & 7, mFlag = m => (m >> 15) & 7;

  // ---------------------------------------------------------------- geometry
  const FILE = s => s & 7, RANK = s => s >> 3;
  const KN = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
  const KG = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]], ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  function jumps(deltas) {
    const t = [];
    for (let s = 0; s < 64; s++) {
      const l = [];
      for (const [df, dr] of deltas) { const f = FILE(s) + df, r = RANK(s) + dr; if (f >= 0 && f < 8 && r >= 0 && r < 8) l.push(r * 8 + f); }
      t.push(l);
    }
    return t;
  }
  function rays(deltas) {
    const t = [];
    for (let s = 0; s < 64; s++) {
      const dirs = [];
      for (const [df, dr] of deltas) {
        const l = []; let f = FILE(s) + df, r = RANK(s) + dr;
        while (f >= 0 && f < 8 && r >= 0 && r < 8) { l.push(r * 8 + f); f += df; r += dr; }
        if (l.length) dirs.push(l);
      }
      t.push(dirs);
    }
    return t;
  }
  const KNIGHT_T = jumps(KN), KING_T = jumps(KG), DIAG_R = rays(DIAG), ORTH_R = rays(ORTH);

  // ---------------------------------------------------------------- zobrist (two 32-bit halves)
  let seed = 0x9E3779B9;
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
  const ZP = [new Uint32Array(13 * 64), new Uint32Array(13 * 64)];
  for (let i = 0; i < 13 * 64; i++) { ZP[0][i] = rnd(); ZP[1][i] = rnd(); }
  const ZC = [new Uint32Array(16), new Uint32Array(16)], ZE = [new Uint32Array(8), new Uint32Array(8)];
  for (let i = 0; i < 16; i++) { ZC[0][i] = rnd(); ZC[1][i] = rnd(); }
  for (let i = 0; i < 8; i++) { ZE[0][i] = rnd(); ZE[1][i] = rnd(); }
  const ZS = [rnd(), rnd()];
  const pidx = p => (p + 6) * 64;
  // Castling rights lost when a piece leaves or lands on these squares.
  const CASTLE_MASK = new Array(64).fill(15);
  CASTLE_MASK[4] = 15 & ~3; CASTLE_MASK[0] = 15 & ~2; CASTLE_MASK[7] = 15 & ~1;
  CASTLE_MASK[60] = 15 & ~12; CASTLE_MASK[56] = 15 & ~8; CASTLE_MASK[63] = 15 & ~4;

  // ---------------------------------------------------------------- board
  // ---------------------------------------------------------------- evaluate.py
  const MG_VALUE = [0, 82, 337, 365, 477, 1025, 0], EG_VALUE = [0, 94, 281, 297, 512, 936, 0];
  const PHASE_INC = [0, 0, 1, 1, 2, 4, 0], MAX_PHASE = 24;
  let MG_PST = [null,
    [0,0,0,0,0,0,0,0,98,134,61,95,68,126,34,-11,-6,7,26,31,65,56,25,-20,-14,13,6,21,23,12,17,-23,-27,-2,-5,12,17,6,10,-25,-26,-4,-4,-10,3,3,33,-12,-35,-1,-20,-23,-15,24,38,-22,0,0,0,0,0,0,0,0],
    [-167,-89,-34,-49,61,-97,-15,-107,-73,-41,72,36,23,62,7,-17,-47,60,37,65,84,129,73,44,-9,17,19,53,37,69,18,22,-13,4,16,13,28,19,21,-8,-23,-9,12,10,19,17,25,-16,-29,-53,-12,-3,-1,18,-14,-19,-105,-21,-58,-33,-17,-28,-19,-23],
    [-29,4,-82,-37,-25,-42,7,-8,-26,16,-18,-13,30,59,18,-47,-16,37,43,40,35,50,37,-2,-4,5,19,50,37,37,7,-2,-6,13,13,26,34,12,10,4,0,15,15,15,14,27,18,10,4,15,16,0,7,21,33,1,-33,-3,-14,-21,-13,-12,-39,-21],
    [32,42,32,51,63,9,31,43,27,32,58,62,80,67,26,44,-5,19,26,36,17,45,61,16,-24,-11,7,26,24,35,-8,-20,-36,-26,-12,-1,9,-7,6,-23,-45,-25,-16,-17,3,0,-5,-33,-44,-16,-20,-9,-1,11,-6,-71,-19,-13,1,17,16,7,-37,-26],
    [-28,0,29,12,59,44,43,45,-24,-39,-5,1,-16,57,28,54,-13,-17,7,8,29,56,47,57,-27,-27,-16,-16,-1,17,-2,1,-9,-26,-9,-10,-2,-4,3,-3,-14,2,-11,-2,-5,2,14,5,-35,-8,11,2,8,15,-3,1,-1,-18,-9,10,-15,-25,-31,-50],
    [-65,23,16,-15,-56,-34,2,13,29,-1,-20,-7,-8,-4,-38,-29,-9,24,2,-16,-20,6,22,-22,-17,-20,-12,-27,-30,-25,-14,-36,-49,-1,-27,-39,-46,-44,-33,-51,-14,-14,-22,-46,-44,-30,-15,-27,1,7,-8,-64,-43,-16,9,8,-15,36,12,-54,8,-28,24,14]];
  let EG_PST = [null,
    [0,0,0,0,0,0,0,0,178,173,158,134,147,132,165,187,94,100,85,67,56,53,82,84,32,24,13,5,-2,4,17,17,13,9,-3,-7,-7,-8,3,-1,4,7,-6,1,0,-5,-1,-8,13,8,8,10,13,0,2,-7,0,0,0,0,0,0,0,0],
    [-58,-38,-13,-28,-31,-27,-63,-99,-25,-8,-25,-2,-9,-25,-24,-52,-24,-20,10,9,-1,-9,-19,-41,-17,3,22,22,22,11,8,-18,-18,-6,16,25,16,17,4,-18,-23,-3,-1,15,10,-3,-20,-22,-42,-20,-10,-5,-2,-20,-23,-44,-29,-51,-23,-15,-22,-18,-50,-64],
    [-14,-21,-11,-8,-7,-9,-17,-24,-8,-4,7,-12,-3,-13,-4,-14,2,-8,0,-1,-2,6,0,4,-3,9,12,9,14,10,3,2,-6,3,13,19,7,10,-3,-9,-12,-3,8,10,13,3,-7,-15,-14,-18,-7,-1,4,-9,-15,-27,-23,-9,-23,-5,-9,-16,-5,-17],
    [13,10,18,15,12,12,8,5,11,13,13,11,-3,3,8,3,7,7,7,5,4,-3,-5,-3,4,3,13,1,2,1,-1,2,3,5,8,4,-5,-6,-8,-11,-4,0,-5,-1,-7,-12,-8,-16,-6,-6,0,2,-9,-9,-11,-3,-9,2,3,-1,-5,-13,4,-20],
    [-9,22,22,27,27,19,10,20,-17,20,32,41,58,25,30,0,-20,6,9,49,47,35,19,9,3,22,24,45,57,40,57,36,-18,28,19,47,31,34,39,23,-16,-27,15,6,9,17,10,5,-22,-23,-30,-16,-16,-23,-36,-32,-33,-28,-22,-43,-5,-32,-20,-41],
    [-74,-35,-18,-18,-11,15,4,-17,-12,17,14,17,17,38,23,11,10,17,23,15,20,45,44,13,-8,22,24,27,26,33,26,3,-18,-4,21,24,27,23,9,-11,-19,-3,11,21,23,16,7,-9,-27,-11,4,13,14,4,-5,-17,-53,-34,-21,-11,-28,-14,-24,-43]];
  // MG[color][pt][sq] = material + PST, rebuilt by setParams().
  const MG = [[], []], EG = [[], []];
  function buildTables() {
    for (let pt = 1; pt <= 6; pt++) {
      MG[0][pt] = new Int16Array(64); EG[0][pt] = new Int16Array(64); MG[1][pt] = new Int16Array(64); EG[1][pt] = new Int16Array(64);
      for (let s = 0; s < 64; s++) {
        MG[0][pt][s] = MG_VALUE[pt] + MG_PST[pt][s ^ 56]; EG[0][pt][s] = EG_VALUE[pt] + EG_PST[pt][s ^ 56];
        MG[1][pt][s] = MG_VALUE[pt] + MG_PST[pt][s]; EG[1][pt][s] = EG_VALUE[pt] + EG_PST[pt][s];
      }
    }
  }
  buildTables();
  let BISHOP_PAIR_MG = 30, BISHOP_PAIR_EG = 50, DOUBLED_PAWN_MG = -10, DOUBLED_PAWN_EG = -20;
  let ISOLATED_PAWN_MG = -12, ISOLATED_PAWN_EG = -15, PASSED_PAWN_EG = [0, 10, 15, 25, 45, 75, 120, 0];
  let ROOK_OPEN_FILE = 25, ROOK_SEMI_OPEN_FILE = 12, TEMPO = 12;
  const fdiv = (a, b) => Math.floor(a / b);
  const wCnt = new Int8Array(8), bCnt = new Int8Array(8), wMin = new Int8Array(8), bMax = new Int8Array(8);


  // ---------------------------------------------------------------- NNUE
  // Optional neural-network evaluation (768 -> H x2 -> 1, SCReLU), trained on Stockfish-labelled positions
  // (train/nnue). Feature index for a perspective: (ownership * 6 + pieceType - 1) * 64 + square, where
  // ownership is 0 for that side's own pieces and the square is flipped vertically for Black.
  // Weights and accumulators live in one int16 heap; when WebAssembly SIMD is available the hot loops run
  // in a tiny wasm module (web/nnue_simd/nnue.c), otherwise in plain JS with identical results.
  let NN_MUL = 128; // output scale in 1/128ths (search margins were tuned on the classical eval's scale)
  const NN_QA = 255, NN_QB = 64, NN_SCALE = 400, NN_STACK = 300, NN_RESERVED = 1 << 17; // int16 units kept for wasm statics
  const NN_WASM_B64 = 'AGFzbQEAAAABJwVgAn9/AGAGf39/f39/AGAIf39/f39/f38AYAN/f38AYAN/f38BfAIPAQNlbnYGbWVtb3J5AgACAwgHAAECAAMDBAYIAX8BQZCIBAsHNQcFc2V0X2gAAAN1MTEAAQN1MTIAAgVjb3B5MgADBmFkZHJvdwAEBnN1YnJvdwAFA291dAAGCqUKBxgAQQAgATYChIiAgABBACAANgKAiICAAAudAQEDf0EAIQYCQEEAKAKAiICAACIHQQFIDQAgB0EBdCEIA0AgACAC/QAAACAB/QAAAP2OASAE/QAAAP2RAf0LAAAgACAIaiAD/QAAACABIAhq/QAAAP2OASAF/QAAAP2RAf0LAAAgAkEQaiECIARBEGohBCAAQRBqIQAgAUEQaiEBIANBEGohAyAFQRBqIQUgBkEIaiIGIAdIDQALCwu9AQEDf0EAIQgCQEEAKAKAiICAACIJQQFIDQAgCUEBdCEKA0AgACAC/QAAACAB/QAAAP2OASAE/QAAACAG/QAAAP2OAf2RAf0LAAAgACAKaiAD/QAAACABIApq/QAAAP2OASAF/QAAACAH/QAAAP2OAf2RAf0LAAAgAkEQaiECIARBEGohBCAGQRBqIQYgAEEQaiEAIAFBEGohASADQRBqIQMgBUEQaiEFIAdBEGohByAIQQhqIgggCUgNAAsLC0sBAn9BACECAkBBACgCgIiAgAAiA0EBSA0AIANBAXQhAwNAIAAgAf0AAAD9CwAAIABBEGohACABQRBqIQEgAkEIaiICIANIDQALCwuhAgEJf0EAIQMCQEEAKAKAiICAACIEQQFIDQAgBEF/aiEFIAAgBEEBdGohBgJAIARBCUkNACAFQQN2QQFqQf7///8DcSIHQQN0IQNBACEEA0AgACAEaiIIIAEgBGoiCf0AAAAgCP0AAAD9jgH9CwAAIAYgBGoiCiACIARqIgv9AAAAIAr9AAAA/Y4B/QsAACAIQRBqIgggCUEQav0AAAAgCP0AAAD9jgH9CwAAIApBEGoiCCALQRBq/QAAACAI/QAAAP2OAf0LAAAgBEEgaiEEIAdBfmoiBw0ACwsgBUEIcQ0AIAAgA0EBdCIEaiIIIAEgBGr9AAAAIAj9AAAA/Y4B/QsAACAGIARqIgggAiAEav0AAAAgCP0AAAD9jgH9CwAACwuhAgEJf0EAIQMCQEEAKAKAiICAACIEQQFIDQAgBEF/aiEFIAAgBEEBdGohBgJAIARBCUkNACAFQQN2QQFqQf7///8DcSIHQQN0IQNBACEEA0AgACAEaiIIIAj9AAAAIAEgBGoiCf0AAAD9kQH9CwAAIAYgBGoiCiAK/QAAACACIARqIgv9AAAA/ZEB/QsAACAIQRBqIgggCP0AAAAgCUEQav0AAAD9kQH9CwAAIApBEGoiCCAI/QAAACALQRBq/QAAAP2RAf0LAAAgBEEgaiEEIAdBfmoiBw0ACwsgBUEIcQ0AIAAgA0EBdCIEaiIIIAj9AAAAIAEgBGr9AAAA/ZEB/QsAACAGIARqIgggCP0AAAAgAiAEav0AAAD9kQH9CwAACwuZAgQBfwF7An8De0EAIQP9DAAAAAAAAAAAAAAAAAAAAAAhBAJAQQAoAoSIgIAAIgVBAUgNACACIQYDQCAEIAD9AAAA/QwAAAAAAAAAAAAAAAAAAAAAIgf9mAH9DP8A/wD/AP8A/wD/AP8A/wAiCP2WASIJIAb9AAAA/ZUBIAn9ugEiCf3HAf3OASAJ/cgB/c4BIQQgAEEQaiEAIAZBEGohBiADQQhqIgMgBUgNAAsgAiAFQQF0aiEAQQAhBgNAIAQgAf0AAAAgB/2YASAI/ZYBIgkgAP0AAAD9lQEgCf26ASIJ/ccB/c4BIAn9yAH9zgEhBCABQRBqIQEgAEEQaiEAIAZBCGoiBiAFSA0ACwsgBP0dACAE/R0BfLkLCw8BAEGACAsIAAAAAAAAAAAAXgRuYW1lAAoJbm51ZS53YXNtAS4HAAVzZXRfaAEDdTExAgN1MTIDBWNvcHkyBAZhZGRyb3cFBnN1YnJvdwYDb3V0BxIBAA9fX3N0YWNrX3BvaW50ZXIJBwEABC5ic3MAOAlwcm9kdWNlcnMBDHByb2Nlc3NlZC1ieQEMVWJ1bnR1IGNsYW5nETE4LjEuMyAoMXVidW50dTEpADUPdGFyZ2V0X2ZlYXR1cmVzAysPbXV0YWJsZS1nbG9iYWxzKwhzaWduLWV4dCsHc2ltZDEyOA==';
  let NN = false, NN_RES = false, NN_H = 0, NN_HA = 0, NN_PSQT = false, NN_B2 = 0, NN_ID = 0, W1o = 0, B1o = 0, W2o = 0, nnTop = 0, nnScratch = 0;
  let HEAP = new Int16Array(0), WX = null, WMEM = null;
  try {
    if (typeof WebAssembly === 'object' && NN_WASM_B64.length > 100) {
      const bin = typeof atob === 'function' ? atob(NN_WASM_B64) : Buffer.from(NN_WASM_B64, 'base64').toString('binary');
      const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      WMEM = new WebAssembly.Memory({ initial: 64 });
      WX = new WebAssembly.Instance(new WebAssembly.Module(u), { env: { memory: WMEM } }).exports;
    }
  } catch (e) { WX = null; WMEM = null; }
  function nnHeap(units) { // make sure the heap holds `units` int16 values
    if (HEAP.length >= units) return;
    if (WMEM) { const need = Math.ceil((units * 2 - WMEM.buffer.byteLength) / 65536); if (need > 0) WMEM.grow(need); HEAP = new Int16Array(WMEM.buffer); }
    else { const h = new Int16Array(Math.max(units, HEAP.length * 2)); h.set(HEAP); HEAP = h; }
  }
  function nnAlloc(units) { const o = nnTop; nnTop += units; nnHeap(nnTop); return o; }
  function loadNet(bytes) {
    if (typeof bytes === 'string') {
      const bin = typeof atob === 'function' ? atob(bytes) : Buffer.from(bytes, 'base64').toString('binary');
      const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); bytes = u;
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const mg0 = dv.getUint32(0, true);
    if (mg0 !== 0x314e4653 && mg0 !== 0x324e4653 && mg0 !== 0x334e4653) throw new Error('not a Stockfih net');
    const magic = dv.getUint32(0, true), H = dv.getUint32(4, true), HA = magic === 0x324e4653 ? H + 8 : H;
    if (H % 8) throw new Error('hidden size must be a multiple of 8');
    nnTop = WMEM ? NN_RESERVED : 0;
    W1o = nnAlloc(768 * HA); B1o = nnAlloc(HA); W2o = nnAlloc(2 * H); nnScratch = nnAlloc(2 * HA);
    let o = 8;
    for (let i = 0; i < 768 * HA; i++, o += 2) HEAP[W1o + i] = dv.getInt16(o, true);
    for (let i = 0; i < HA; i++, o += 2) HEAP[B1o + i] = dv.getInt16(o, true);
    for (let i = 0; i < 2 * H; i++, o += 2) HEAP[W2o + i] = dv.getInt16(o, true);
    NN_B2 = dv.getInt32(o, true); NN_H = H; NN_HA = HA; NN_PSQT = HA > H; NN_RES = magic === 0x334e4653; NN = true; NN_ID++;
    if (WX) WX.set_h(HA, H);
  }
  function setNetScale(x) { NN_MUL = Math.round(x * 128); }
  function useNet(on) { NN = !!on && NN_HA > 0; }
  // Feature rows (offsets relative to W1) of piece p on square s, for White's and Black's perspective.
  const nnRowW = (p, s) => (((p > 0 ? 0 : 6) + (p > 0 ? p : -p) - 1) * 64 + s) * NN_HA;
  const nnRowB = (p, s) => (((p > 0 ? 6 : 0) + (p > 0 ? p : -p) - 1) * 64 + (s ^ 56)) * NN_HA;
  // Accumulator pair (White half, Black half) for the pieces on sq, written at heap offset d.
  function nnFresh(d, sq) {
    const H = NN_HA;
    HEAP.copyWithin(d, B1o, B1o + H); HEAP.copyWithin(d + H, B1o, B1o + H);
    for (let s = 0; s < 64; s++) {
      const p = sq[s]; if (!p) continue;
      const w = W1o + nnRowW(p, s), b = W1o + nnRowB(p, s);
      if (WX) WX.addrow(2 * d, 2 * w, 2 * b);
      else for (let j = 0; j < H; j++) { HEAP[d + j] += HEAP[w + j]; HEAP[d + H + j] += HEAP[b + j]; }
    }
  }
  // Accumulators are updated lazily: make() only records which feature rows were added and removed
  // (dirty pieces); the accumulator for ply i is built from ply i-1 in one fused pass when the position
  // is actually evaluated. Nodes that are never evaluated cost nothing.
  function nnUpdate(b, i) {
    const H = NN_HA, A = b.dA, R = b.dR, o = i * 8, na = b.dAdd[i], ns = b.dSub[i];
    const dst = b.accBase + i * 2 * H, src = dst - 2 * H;
    if (WX) {
      const w = 2 * W1o;
      if (na === 1 && ns === 1) WX.u11(2 * dst, 2 * src, w + 2 * A[o], w + 2 * A[o + 1], w + 2 * R[o], w + 2 * R[o + 1]);
      else if (na === 1 && ns === 2) WX.u12(2 * dst, 2 * src, w + 2 * A[o], w + 2 * A[o + 1], w + 2 * R[o], w + 2 * R[o + 1], w + 2 * R[o + 2], w + 2 * R[o + 3]);
      else {
        WX.copy2(2 * dst, 2 * src);
        for (let k = 0; k < na; k++) WX.addrow(2 * dst, w + 2 * A[o + 2 * k], w + 2 * A[o + 2 * k + 1]);
        for (let k = 0; k < ns; k++) WX.subrow(2 * dst, w + 2 * R[o + 2 * k], w + 2 * R[o + 2 * k + 1]);
      }
    } else {
      const W = HEAP, acc = HEAP;
      if (na === 1 && ns === 1) {
        const aw = W1o + A[o], ab = W1o + A[o + 1], rw = W1o + R[o], rb = W1o + R[o + 1];
        for (let j = 0; j < H; j++) { acc[dst + j] = acc[src + j] + W[aw + j] - W[rw + j]; acc[dst + H + j] = acc[src + H + j] + W[ab + j] - W[rb + j]; }
      } else {
        acc.copyWithin(dst, src, dst);
        for (let k = 0; k < na; k++) { const w = W1o + A[o + 2 * k], bl = W1o + A[o + 2 * k + 1]; for (let j = 0; j < H; j++) { acc[dst + j] += W[w + j]; acc[dst + H + j] += W[bl + j]; } }
        for (let k = 0; k < ns; k++) { const w = W1o + R[o + 2 * k], bl = W1o + R[o + 2 * k + 1]; for (let j = 0; j < H; j++) { acc[dst + j] -= W[w + j]; acc[dst + H + j] -= W[bl + j]; } }
      }
    }
    b.accOk[i] = 1;
  }
  function nnOutput(us, them) {
    let sum;
    if (WX) sum = WX.out(2 * us, 2 * them, 2 * W2o);
    else {
      const H = NN_H, X = HEAP; let s1 = 0, s2 = 0;
      for (let j = 0; j < H; j++) {
        let v = X[us + j]; v = v < 0 ? 0 : v > NN_QA ? NN_QA : v; s1 += v * v * X[W2o + j];
        let w = X[them + j]; w = w < 0 ? 0 : w > NN_QA ? NN_QA : w; s2 += w * w * X[W2o + H + j];
      }
      sum = s1 + s2;
    }
    let out = Math.trunc((sum / NN_QA + NN_B2) * NN_SCALE / (NN_QA * NN_QB));
    if (NN_PSQT) out += (HEAP[us + NN_H] - HEAP[them + NN_H]) >> 2; // piece-square lane, quarter-cp
    out = (out * NN_MUL) >> 7;
    return out > 20000 ? 20000 : out < -20000 ? -20000 : out;
  }
  function nnEvaluate(b) {
    let base;
    if (b.nnOn) {
      if (!b.accOk[b.sp]) { let i = b.sp; while (!b.accOk[i]) i--; while (i < b.sp) nnUpdate(b, ++i); }
      base = b.accBase + b.sp * 2 * NN_HA;
    } else { nnFresh(nnScratch, b.sq); base = nnScratch; }
    return b.side ? nnOutput(base + NN_HA, base) : nnOutput(base, base + NN_HA);
  }

  // ---------------------------------------------------------------- board
  // Piece lists (code = piece + 6), incremental material/PST and a separate pawn hash keep
  // move generation and evaluation from scanning all 64 squares.
  const UNDO = 2048;
  class Board {
    // nn: keep incremental NNUE accumulators (used for the search's own board).
    constructor(fen, nn) { this.nnWant = !!nn; this.load(fen || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'); }
    load(fen) {
      const parts = fen.trim().split(/\s+/);
      const init = new Int8Array(64);
      let r = 7, f = 0;
      const map = { p: PAWN, n: KNIGHT, b: BISHOP, r: ROOK, q: QUEEN, k: KING };
      for (const ch of parts[0]) {
        if (ch === '/') { r--; f = 0; }
        else if (/\d/.test(ch)) f += +ch;
        else { const t = map[ch.toLowerCase()]; init[r * 8 + f] = ch === ch.toUpperCase() ? t : -t; f++; }
      }
      this.side = parts[1] === 'b' ? 1 : 0;
      const c = parts[2] || '-';
      this.castle = (c.includes('K') ? 1 : 0) | (c.includes('Q') ? 2 : 0) | (c.includes('k') ? 4 : 0) | (c.includes('q') ? 8 : 0);
      this.ep = parts[3] && parts[3] !== '-' ? (parts[3].charCodeAt(0) - 97) + (parts[3].charCodeAt(1) - 49) * 8 : -1;
      this.half = +(parts[4] || 0); this.full = +(parts[5] || 1);
      this.sq = new Int8Array(64);
      this.plist = new Int8Array(13 * 16); this.pcount = new Int8Array(13); this.pidx = new Int8Array(64);
      this.mg = 0; this.eg = 0; this.phase = 0; this.nonMat = [0, 0];
      this.h0 = 0; this.h1 = 0; this.ph0 = 0; this.ph1 = 0;
      this.king = [0, 0];
      this.nnOn = false; this.sp = 0;
      for (let s = 0; s < 64; s++) if (init[s]) this.add(init[s], s);
      if (NN && this.nnWant) {
        if (this.accNet !== NN_ID) {
          this.accNet = NN_ID; this.accBase = nnAlloc(NN_STACK * 2 * NN_HA); this.accOk = new Uint8Array(NN_STACK);
          this.dAdd = new Uint8Array(NN_STACK); this.dSub = new Uint8Array(NN_STACK);
          this.dA = new Int32Array(NN_STACK * 8); this.dR = new Int32Array(NN_STACK * 8);
        }
        this.accOk.fill(0); nnFresh(this.accBase, this.sq); this.accOk[0] = 1; this.nnOn = true;
      }
      this.ph0 >>>= 0; this.ph1 >>>= 0;
      let a = this.h0 ^ ZC[0][this.castle], b = this.h1 ^ ZC[1][this.castle];
      if (this.ep >= 0) { a ^= ZE[0][FILE(this.ep)]; b ^= ZE[1][FILE(this.ep)]; }
      if (this.side) { a ^= ZS[0]; b ^= ZS[1]; }
      this.h0 = a >>> 0; this.h1 = b >>> 0;
      this.sp = 0;
      this.uMove = new Int32Array(UNDO); this.uCap = new Int8Array(UNDO); this.uCastle = new Int8Array(UNDO); this.uEp = new Int8Array(UNDO);
      this.uHalf = new Int16Array(UNDO); this.uH0 = new Uint32Array(UNDO); this.uH1 = new Uint32Array(UNDO); this.uP0 = new Uint32Array(UNDO); this.uP1 = new Uint32Array(UNDO);
      this.moves = [];
      this.hashes = [this.h0 + ':' + this.h1];
    }
    add(p, s) {
      const c = p + 6;
      if (this.nnOn) { const i = this.sp, k = this.dAdd[i]++, o = i * 8 + 2 * k; this.dA[o] = nnRowW(p, s); this.dA[o + 1] = nnRowB(p, s); }
      this.plist[c * 16 + this.pcount[c]] = s; this.pidx[s] = this.pcount[c]++; this.sq[s] = p;
      const z = c * 64 + s; this.h0 ^= ZP[0][z]; this.h1 ^= ZP[1][z];
      if (p > 0) { this.mg += MG[0][p][s]; this.eg += EG[0][p][s]; this.phase += PHASE_INC[p]; if (p === PAWN) { this.ph0 ^= ZP[0][z]; this.ph1 ^= ZP[1][z]; } else if (p !== KING) this.nonMat[0] += MG_VALUE[p]; else this.king[0] = s; }
      else { const t = -p; this.mg -= MG[1][t][s]; this.eg -= EG[1][t][s]; this.phase += PHASE_INC[t]; if (t === PAWN) { this.ph0 ^= ZP[0][z]; this.ph1 ^= ZP[1][z]; } else if (t !== KING) this.nonMat[1] += MG_VALUE[t]; else this.king[1] = s; }
    }
    remove(s) {
      const p = this.sq[s], c = p + 6, last = this.plist[c * 16 + --this.pcount[c]];
      if (this.nnOn) { const i = this.sp, k = this.dSub[i]++, o = i * 8 + 2 * k; this.dR[o] = nnRowW(p, s); this.dR[o + 1] = nnRowB(p, s); }
      this.plist[c * 16 + this.pidx[s]] = last; this.pidx[last] = this.pidx[s]; this.sq[s] = 0;
      const z = c * 64 + s; this.h0 ^= ZP[0][z]; this.h1 ^= ZP[1][z];
      if (p > 0) { this.mg -= MG[0][p][s]; this.eg -= EG[0][p][s]; this.phase -= PHASE_INC[p]; if (p === PAWN) { this.ph0 ^= ZP[0][z]; this.ph1 ^= ZP[1][z]; } else if (p !== KING) this.nonMat[0] -= MG_VALUE[p]; }
      else { const t = -p; this.mg += MG[1][t][s]; this.eg += EG[1][t][s]; this.phase -= PHASE_INC[t]; if (t === PAWN) { this.ph0 ^= ZP[0][z]; this.ph1 ^= ZP[1][z]; } else if (t !== KING) this.nonMat[1] -= MG_VALUE[t]; }
    }
    shift(f, t) {
      const p = this.sq[f], c = p + 6;
      if (this.nnOn) {
        const i = this.sp, ka = this.dAdd[i]++, ks = this.dSub[i]++, oa = i * 8 + 2 * ka, os = i * 8 + 2 * ks;
        this.dA[oa] = nnRowW(p, t); this.dA[oa + 1] = nnRowB(p, t); this.dR[os] = nnRowW(p, f); this.dR[os + 1] = nnRowB(p, f);
      }
      this.plist[c * 16 + this.pidx[f]] = t; this.pidx[t] = this.pidx[f]; this.sq[t] = p; this.sq[f] = 0;
      const zf = c * 64 + f, zt = c * 64 + t;
      const x0 = ZP[0][zf] ^ ZP[0][zt], x1 = ZP[1][zf] ^ ZP[1][zt];
      this.h0 ^= x0; this.h1 ^= x1;
      if (p > 0) { this.mg += MG[0][p][t] - MG[0][p][f]; this.eg += EG[0][p][t] - EG[0][p][f]; if (p === PAWN) { this.ph0 ^= x0; this.ph1 ^= x1; } else if (p === KING) this.king[0] = t; }
      else { const q = -p; this.mg -= MG[1][q][t] - MG[1][q][f]; this.eg -= EG[1][q][t] - EG[1][q][f]; if (q === PAWN) { this.ph0 ^= x0; this.ph1 ^= x1; } else if (q === KING) this.king[1] = t; }
    }
    fen() {
      let out = '';
      for (let r = 7; r >= 0; r--) {
        let e = 0;
        for (let f = 0; f < 8; f++) {
          const p = this.sq[r * 8 + f];
          if (!p) { e++; continue; }
          if (e) { out += e; e = 0; }
          const ch = ' pnbrqk'[Math.abs(p)]; out += p > 0 ? ch.toUpperCase() : ch;
        }
        if (e) out += e;
        if (r) out += '/';
      }
      let c = (this.castle & 1 ? 'K' : '') + (this.castle & 2 ? 'Q' : '') + (this.castle & 4 ? 'k' : '') + (this.castle & 8 ? 'q' : '');
      return `${out} ${this.side ? 'b' : 'w'} ${c || '-'} ${this.ep >= 0 ? sqName(this.ep) : '-'} ${this.half} ${this.full}`;
    }
    attacked(s, by) {
      const sq = this.sq, sg = by === 0 ? 1 : -1;
      const pr = RANK(s) - sg, f = FILE(s);
      if (pr >= 0 && pr < 8) {
        if (f > 0 && sq[pr * 8 + f - 1] === sg * PAWN) return true;
        if (f < 7 && sq[pr * 8 + f + 1] === sg * PAWN) return true;
      }
      if (this.pcount[sg * KNIGHT + 6]) { const T = KNIGHT_T[s]; for (let i = 0; i < T.length; i++) if (sq[T[i]] === sg * KNIGHT) return true; }
      { const T = KING_T[s]; for (let i = 0; i < T.length; i++) if (sq[T[i]] === sg * KING) return true; }
      const q = sg * QUEEN, bi = sg * BISHOP, ro = sg * ROOK;
      if (this.pcount[bi + 6] || this.pcount[q + 6]) {
        const R = DIAG_R[s];
        for (let d = 0; d < R.length; d++) { const ray = R[d]; for (let i = 0; i < ray.length; i++) { const p = sq[ray[i]]; if (p) { if (p === bi || p === q) return true; break; } } }
      }
      if (this.pcount[ro + 6] || this.pcount[q + 6]) {
        const R = ORTH_R[s];
        for (let d = 0; d < R.length; d++) { const ray = R[d]; for (let i = 0; i < ray.length; i++) { const p = sq[ray[i]]; if (p) { if (p === ro || p === q) return true; break; } } }
      }
      return false;
    }
    inCheck() { return this.attacked(this.king[this.side], this.side ^ 1); }
    // Pseudo-legal moves written into buf from off; returns the count.
    // capturesOnly (quiescence): captures plus queen promotions.
    gen(buf, off, capturesOnly) {
      const sq = this.sq, us = this.side, sg = us ? -1 : 1, pl = this.plist, pc = this.pcount;
      let n = off;
      // pawns
      {
        const c = PAWN * sg + 6, dir = us ? -8 : 8, promoRank = us ? 1 : 6, startRank = us ? 6 : 1;
        for (let k = 0; k < pc[c]; k++) {
          const s = pl[c * 16 + k], r = s >> 3, f = s & 7, t = s + dir;
          if (!sq[t]) {
            if (r === promoRank) { buf[n++] = mkMove(s, t, QUEEN); if (!capturesOnly) { buf[n++] = mkMove(s, t, KNIGHT); buf[n++] = mkMove(s, t, ROOK); buf[n++] = mkMove(s, t, BISHOP); } }
            else if (!capturesOnly) { buf[n++] = s | (t << 6); if (r === startRank && !sq[t + dir]) buf[n++] = mkMove(s, t + dir, 0, FLAG_DOUBLE); }
          }
          for (let df = -1; df <= 1; df += 2) {
            if (f + df < 0 || f + df > 7) continue;
            const x = t + df;
            if (sq[x] * sg < 0) {
              if (r === promoRank) { buf[n++] = mkMove(s, x, QUEEN); if (!capturesOnly) { buf[n++] = mkMove(s, x, KNIGHT); buf[n++] = mkMove(s, x, ROOK); buf[n++] = mkMove(s, x, BISHOP); } }
              else buf[n++] = s | (x << 6);
            } else if (x === this.ep) buf[n++] = mkMove(s, x, 0, FLAG_EP);
          }
        }
      }
      // knights and king
      for (let pt = KNIGHT; pt <= KING; pt += KING - KNIGHT) {
        const c = pt * sg + 6, TT = pt === KNIGHT ? KNIGHT_T : KING_T;
        for (let k = 0; k < pc[c]; k++) {
          const s = pl[c * 16 + k], T = TT[s];
          for (let i = 0; i < T.length; i++) {
            const t = T[i], q = sq[t] * sg;
            if (q > 0 || (capturesOnly && !q)) continue;
            buf[n++] = s | (t << 6);
          }
        }
      }
      // sliders
      for (let pt = BISHOP; pt <= QUEEN; pt++) {
        const c = pt * sg + 6;
        for (let k = 0; k < pc[c]; k++) {
          const s = pl[c * 16 + k];
          for (let pass = 0; pass < 2; pass++) {
            if ((pass === 0 && pt === ROOK) || (pass === 1 && pt === BISHOP)) continue;
            const R = pass === 0 ? DIAG_R[s] : ORTH_R[s];
            for (let d = 0; d < R.length; d++) {
              const ray = R[d];
              for (let i = 0; i < ray.length; i++) {
                const t = ray[i], q = sq[t] * sg;
                if (q > 0) break;
                if (q < 0) { buf[n++] = s | (t << 6); break; }
                if (!capturesOnly) buf[n++] = s | (t << 6);
              }
            }
          }
        }
      }
      // castling
      if (!capturesOnly && this.castle) {
        const them = us ^ 1;
        if (us === 0 && this.king[0] === 4 && this.castle & 3 && !this.attacked(4, them)) {
          if (this.castle & 1 && !sq[5] && !sq[6] && sq[7] === ROOK && !this.attacked(5, them) && !this.attacked(6, them)) buf[n++] = mkMove(4, 6, 0, FLAG_CASTLE);
          if (this.castle & 2 && !sq[3] && !sq[2] && !sq[1] && sq[0] === ROOK && !this.attacked(3, them) && !this.attacked(2, them)) buf[n++] = mkMove(4, 2, 0, FLAG_CASTLE);
        } else if (us === 1 && this.king[1] === 60 && this.castle & 12 && !this.attacked(60, them)) {
          if (this.castle & 4 && !sq[61] && !sq[62] && sq[63] === -ROOK && !this.attacked(61, them) && !this.attacked(62, them)) buf[n++] = mkMove(60, 62, 0, FLAG_CASTLE);
          if (this.castle & 8 && !sq[59] && !sq[58] && !sq[57] && sq[56] === -ROOK && !this.attacked(59, them) && !this.attacked(58, them)) buf[n++] = mkMove(60, 58, 0, FLAG_CASTLE);
        }
      }
      return n - off;
    }
    legal(capturesOnly) {
      const buf = new Int32Array(256), n = this.gen(buf, 0, capturesOnly), res = [];
      for (let i = 0; i < n; i++) if (this.make(buf[i])) { res.push(buf[i]); this.unmake(); }
      return res;
    }
    // Returns false (and leaves the board unchanged) if the move leaves our king in check.
    make(m) {
      const sq = this.sq, f = m & 63, t = (m >> 6) & 63, fl = (m >> 15) & 7, promo = (m >> 12) & 7, us = this.side, sg = us ? -1 : 1;
      const p = sq[f];
      let capSq = t;
      if (fl & FLAG_EP) capSq = t - 8 * sg;
      const cap = sq[capSq], i = this.sp++;
      if (this.nnOn) { this.accOk[i + 1] = 0; this.dAdd[i + 1] = 0; this.dSub[i + 1] = 0; }
      this.uMove[i] = m; this.uCap[i] = cap; this.uCastle[i] = this.castle; this.uEp[i] = this.ep; this.uHalf[i] = this.half;
      this.uH0[i] = this.h0; this.uH1[i] = this.h1; this.uP0[i] = this.ph0; this.uP1[i] = this.ph1;
      let a = this.h0 ^ ZC[0][this.castle] ^ ZS[0], b = this.h1 ^ ZC[1][this.castle] ^ ZS[1];
      if (this.ep >= 0) { a ^= ZE[0][this.ep & 7]; b ^= ZE[1][this.ep & 7]; }
      this.h0 = a; this.h1 = b;
      if (cap) this.remove(capSq);
      if (promo) { this.remove(f); this.add(promo * sg, t); } else this.shift(f, t);
      if (fl & FLAG_CASTLE) this.shift(t > f ? f + 3 : f - 4, t > f ? f + 1 : f - 1);
      this.castle &= CASTLE_MASK[f] & CASTLE_MASK[t];
      this.ep = fl & FLAG_DOUBLE ? f + 8 * sg : -1;
      a = this.h0 ^ ZC[0][this.castle]; b = this.h1 ^ ZC[1][this.castle];
      if (this.ep >= 0) { a ^= ZE[0][this.ep & 7]; b ^= ZE[1][this.ep & 7]; }
      this.h0 = a >>> 0; this.h1 = b >>> 0; this.ph0 >>>= 0; this.ph1 >>>= 0;
      this.half = (cap || p * sg === PAWN) ? 0 : this.half + 1;
      if (us) this.full++;
      this.side ^= 1;
      if (this.attacked(this.king[us], us ^ 1)) { this.unmake(); return false; }
      return true;
    }
    unmake() {
      const i = --this.sp, m = this.uMove[i], cap = this.uCap[i], nn = this.nnOn;
      this.nnOn = false;
      this.side ^= 1;
      const us = this.side, sg = us ? -1 : 1, f = m & 63, t = (m >> 6) & 63, fl = (m >> 15) & 7;
      if (us) this.full--;
      if (fl & FLAG_CASTLE) this.shift(t > f ? f + 1 : f - 1, t > f ? f + 3 : f - 4);
      if ((m >> 12) & 7) { this.remove(t); this.add(PAWN * sg, f); } else this.shift(t, f);
      if (cap) this.add(cap, fl & FLAG_EP ? t - 8 * sg : t);
      this.castle = this.uCastle[i]; this.ep = this.uEp[i]; this.half = this.uHalf[i];
      this.h0 = this.uH0[i]; this.h1 = this.uH1[i]; this.ph0 = this.uP0[i]; this.ph1 = this.uP1[i];
      this.nnOn = nn;
    }
    makeNull() {
      const i = this.sp++;
      if (this.nnOn) { this.accOk[i + 1] = 0; this.dAdd[i + 1] = 0; this.dSub[i + 1] = 0; }
      this.uMove[i] = 0; this.uCastle[i] = this.castle; this.uEp[i] = this.ep; this.uHalf[i] = this.half; this.uH0[i] = this.h0; this.uH1[i] = this.h1;
      let a = this.h0 ^ ZS[0], b = this.h1 ^ ZS[1];
      if (this.ep >= 0) { a ^= ZE[0][this.ep & 7]; b ^= ZE[1][this.ep & 7]; }
      this.ep = -1; this.half++; this.side ^= 1;
      this.h0 = a >>> 0; this.h1 = b >>> 0;
    }
    unmakeNull() {
      const i = --this.sp;
      this.side ^= 1; this.ep = this.uEp[i]; this.half = this.uHalf[i]; this.h0 = this.uH0[i]; this.h1 = this.uH1[i];
    }
    play(m) { if (!this.make(m)) return false; this.moves.push(m); this.hashes.push(this.h0 + ':' + this.h1); return true; }
    undo() { if (!this.moves.length) return; this.unmake(); this.moves.pop(); this.hashes.pop(); }
    isCapture(m) { return !!this.sq[(m >> 6) & 63] || !!(m & (FLAG_EP << 15)); }
    insufficient() {
      let minors = 0, other = 0, knights = 0; const bishopColors = new Set();
      for (let s = 0; s < 64; s++) {
        const t = Math.abs(this.sq[s]);
        if (!t || t === KING) continue;
        if (t === KNIGHT || t === BISHOP) { minors++; if (t === BISHOP) bishopColors.add((FILE(s) + RANK(s)) & 1); else knights++; }
        else other++;
      }
      if (other) return false;
      if (minors <= 1) return true;
      return knights === 0 && bishopColors.size === 1;
    }
    repetitions() { const k = this.h0 + ':' + this.h1; let n = 0; for (let i = this.hashes.length - 1, c = 0; i >= 0 && c <= this.half; i--, c++) if (this.hashes[i] === k) n++; return n; }
    result() {
      if (!this.legal().length) return this.inCheck() ? 'checkmate' : 'stalemate';
      if (this.insufficient()) return 'material';
      if (this.half >= 100) return 'fifty';
      if (this.repetitions() >= 3) return 'repetition';
      return null;
    }
    san(m) {
      const f = mFrom(m), t = mTo(m), p = Math.abs(this.sq[f]);
      let s;
      if (mFlag(m) & FLAG_CASTLE) s = t > f ? 'O-O' : 'O-O-O';
      else {
        const cap = this.isCapture(m);
        if (p === PAWN) s = (cap ? 'abcdefgh'[FILE(f)] + 'x' : '') + sqName(t) + (mPromo(m) ? '=' + ' PNBRQK'[mPromo(m)] : '');
        else {
          const others = this.legal().filter(o => o !== m && mTo(o) === t && Math.abs(this.sq[mFrom(o)]) === p);
          let dis = '';
          if (others.length) {
            if (!others.some(o => FILE(mFrom(o)) === FILE(f))) dis = 'abcdefgh'[FILE(f)];
            else if (!others.some(o => RANK(mFrom(o)) === RANK(f))) dis = '' + (RANK(f) + 1);
            else dis = sqName(f);
          }
          s = ' PNBRQK'[p] + dis + (cap ? 'x' : '') + sqName(t);
        }
      }
      this.make(m);
      if (this.inCheck()) s += this.legal().length ? '+' : '#';
      this.unmake();
      return s;
    }
  }
  const sqName = s => 'abcdefgh'[FILE(s)] + (RANK(s) + 1);
  const uci = m => sqName(mFrom(m)) + sqName(mTo(m)) + (mPromo(m) ? ' pnbrqk'[mPromo(m)] : '');

  // ---------------------------------------------------------------- evaluate.py
  // Same terms and numbers as evaluate.py. Material + PST comes from the board's running totals;
  // pawn structure is cached by pawn hash (like _pawn_cache in Python).
  const PT_BITS = 15, PT_SIZE = 1 << PT_BITS;
  const pK0 = new Uint32Array(PT_SIZE), pK1 = new Uint32Array(PT_SIZE), pMg = new Int16Array(PT_SIZE), pEg = new Int16Array(PT_SIZE);
  const pWF = new Uint8Array(PT_SIZE), pBF = new Uint8Array(PT_SIZE), pOk = new Uint8Array(PT_SIZE);
  function pawnProbe(b) {
    const i = b.ph0 & (PT_SIZE - 1);
    if (pOk[i] && pK0[i] === b.ph0 && pK1[i] === b.ph1) return i;
    wCnt.fill(0); bCnt.fill(0); wMin.fill(8); bMax.fill(-1);
    const pl = b.plist, cw = PAWN + 6, cb = -PAWN + 6, nw = b.pcount[cw], nb = b.pcount[cb];
    for (let k = 0; k < nw; k++) { const s = pl[cw * 16 + k], f = s & 7, r = s >> 3; wCnt[f]++; if (r < wMin[f]) wMin[f] = r; }
    for (let k = 0; k < nb; k++) { const s = pl[cb * 16 + k], f = s & 7, r = s >> 3; bCnt[f]++; if (r > bMax[f]) bMax[f] = r; }
    let mg = 0, eg = 0, wf = 0, bf = 0;
    for (let f = 0; f < 8; f++) {
      if (wCnt[f]) wf |= 1 << f;
      if (bCnt[f]) bf |= 1 << f;
      const wAdj = (f > 0 ? wCnt[f - 1] : 0) + (f < 7 ? wCnt[f + 1] : 0);
      const bAdj = (f > 0 ? bCnt[f - 1] : 0) + (f < 7 ? bCnt[f + 1] : 0);
      if (wCnt[f]) {
        if (wCnt[f] > 1) { mg += DOUBLED_PAWN_MG * (wCnt[f] - 1); eg += DOUBLED_PAWN_EG * (wCnt[f] - 1); }
        if (!wAdj) { mg += ISOLATED_PAWN_MG * wCnt[f]; eg += ISOLATED_PAWN_EG * wCnt[f]; }
      }
      if (bCnt[f]) {
        if (bCnt[f] > 1) { mg -= DOUBLED_PAWN_MG * (bCnt[f] - 1); eg -= DOUBLED_PAWN_EG * (bCnt[f] - 1); }
        if (!bAdj) { mg -= ISOLATED_PAWN_MG * bCnt[f]; eg -= ISOLATED_PAWN_EG * bCnt[f]; }
      }
    }
    for (let k = 0; k < nw; k++) {
      const s = pl[cw * 16 + k], f = s & 7, r = s >> 3; let passed = true;
      for (let ff = Math.max(0, f - 1); ff <= Math.min(7, f + 1); ff++) if (bMax[ff] > r) { passed = false; break; }
      if (passed) { eg += PASSED_PAWN_EG[r]; mg += PASSED_PAWN_EG[r] >> 1; }
    }
    for (let k = 0; k < nb; k++) {
      const s = pl[cb * 16 + k], f = s & 7, r = s >> 3; let passed = true;
      for (let ff = Math.max(0, f - 1); ff <= Math.min(7, f + 1); ff++) if (wMin[ff] < r) { passed = false; break; }
      if (passed) { const rel = 7 - r; eg -= PASSED_PAWN_EG[rel]; mg -= PASSED_PAWN_EG[rel] >> 1; }
    }
    pK0[i] = b.ph0; pK1[i] = b.ph1; pMg[i] = mg; pEg[i] = eg; pWF[i] = wf; pBF[i] = bf; pOk[i] = 1;
    return i;
  }

  function evaluate(b) {
    const v = NN ? (NN_RES ? classicalEvaluate(b) + nnEvaluate(b) : nnEvaluate(b)) : classicalEvaluate(b); // SFN3 nets correct the classical eval
    // Fade the score toward a draw as the 50-move counter grows, so a winning side makes progress
    // (pawn moves, captures) instead of shuffling. Same rule in wasm/engine.c.
    let r = b.half > RULE50_FROM ? Math.trunc(v * (RULE50_DIV - b.half) / RULE50_DIV) : v;
    if (b.phase <= 6 && r !== 0 && ENDGAME_SCALE) r = Math.trunc(r * endgameScale(b, r > 0 ? b.side : b.side ^ 1) / 64);
    return r;
  }
  let RULE50_FROM = 0, RULE50_DIV = 200, ENDGAME_SCALE = 1;
  // Endgame knowledge the net lacks (it scored a drawn bishop + wrong rook pawn ending as +4.7):
  // returns how much of the score the stronger side `st` keeps, out of 64. Same rules in wasm/engine.c.
  function endgameScale(b, st) {
    const wk = st ^ 1, sg = st === 0 ? 1 : -1, pc = b.pcount, pl = b.plist;
    const sP = pc[sg * PAWN + 6], wP = pc[-sg * PAWN + 6];
    const sN = pc[sg * KNIGHT + 6], sB = pc[sg * BISHOP + 6], sR = pc[sg * ROOK + 6], sQ = pc[sg * QUEEN + 6];
    const wN = pc[-sg * KNIGHT + 6], wB = pc[-sg * BISHOP + 6], wR = pc[-sg * ROOK + 6], wQ = pc[-sg * QUEEN + 6];
    const sM = b.nonMat[st], wM = b.nonMat[wk];
    // No pawns and at most a bishop up: KR v KB, KR v KN, KRB v KR, KB v K+pawns... are (nearly) drawn.
    if (!sP && sM - wM <= MG_VALUE[BISHOP]) return sM < MG_VALUE[ROOK] ? 0 : wM <= MG_VALUE[BISHOP] ? 4 : 14;
    // Bishop(s) + pawns all on one rook file, bishop can't cover the queening square, defending king there.
    if (sP && sB && !sN && !sR && !sQ) {
      const c = sg * BISHOP + 6; let col = -1, same = true;
      for (let k = 0; k < sB; k++) { const q = pl[c * 16 + k], cc = ((q & 7) + (q >> 3)) & 1; if (col < 0) col = cc; else if (cc !== col) same = false; }
      const pcI = sg * PAWN + 6, f0 = pl[pcI * 16] & 7; let oneFile = f0 === 0 || f0 === 7;
      for (let k = 1; k < sP && oneFile; k++) if ((pl[pcI * 16 + k] & 7) !== f0) oneFile = false;
      if (same && oneFile) {
        const qs = st === 0 ? 56 + f0 : f0, ks = b.king[wk];
        if ((((qs & 7) + (qs >> 3)) & 1) !== col && Math.max(Math.abs((ks & 7) - (qs & 7)), Math.abs((ks >> 3) - (qs >> 3))) <= 1) return 0;
      }
    }
    // Opposite-coloured bishops and nothing else but pawns: hard to win even a pawn or two up.
    if (sB === 1 && wB === 1 && !sN && !sR && !sQ && !wN && !wR && !wQ) {
      const a = pl[(sg * BISHOP + 6) * 16], z = pl[(-sg * BISHOP + 6) * 16];
      if ((((a & 7) + (a >> 3)) & 1) !== (((z & 7) + (z >> 3)) & 1)) return Math.min(64, 16 + 8 * Math.max(0, sP - wP));
    }
    return 64;
  }
  function classicalEvaluate(b) {
    let mg = b.mg, eg = b.eg, phase = b.phase;
    const pc = b.pcount, pl = b.plist;
    if (pc[BISHOP + 6] >= 2) { mg += BISHOP_PAIR_MG; eg += BISHOP_PAIR_EG; }
    if (pc[-BISHOP + 6] >= 2) { mg -= BISHOP_PAIR_MG; eg -= BISHOP_PAIR_EG; }
    const pi = pawnProbe(b);
    mg += pMg[pi]; eg += pEg[pi];
    const wf = pWF[pi], bf = pBF[pi], all = wf | bf;
    for (let k = 0, c = ROOK + 6; k < pc[c]; k++) { const bit = 1 << (pl[c * 16 + k] & 7); if (!(all & bit)) mg += ROOK_OPEN_FILE; else if (!(wf & bit)) mg += ROOK_SEMI_OPEN_FILE; }
    for (let k = 0, c = -ROOK + 6; k < pc[c]; k++) { const bit = 1 << (pl[c * 16 + k] & 7); if (!(all & bit)) mg -= ROOK_OPEN_FILE; else if (!(bf & bit)) mg -= ROOK_SEMI_OPEN_FILE; }
    if (phase > MAX_PHASE) phase = MAX_PHASE;
    let score = fdiv(mg * phase + eg * (MAX_PHASE - phase), MAX_PHASE);
    if (!all && Math.abs(b.nonMat[0] - b.nonMat[1]) < 400) score = fdiv(score, 8);
    return (b.side === 0 ? score : -score) + TEMPO;
  }

  // Swap in a different set of evaluation weights (used by the self-play trainer and matches).
  function getParams() {
    return { mgPst: MG_PST.slice(1).map(a => a.slice()), egPst: EG_PST.slice(1).map(a => a.slice()),
      bishopPair: [BISHOP_PAIR_MG, BISHOP_PAIR_EG], doubled: [DOUBLED_PAWN_MG, DOUBLED_PAWN_EG],
      isolated: [ISOLATED_PAWN_MG, ISOLATED_PAWN_EG], passed: PASSED_PAWN_EG.slice(),
      rookOpen: ROOK_OPEN_FILE, rookSemi: ROOK_SEMI_OPEN_FILE, tempo: TEMPO };
  }
  function setParams(p) {
    if (p.mgPst) MG_PST = [null].concat(p.mgPst.map(a => a.slice()));
    if (p.egPst) EG_PST = [null].concat(p.egPst.map(a => a.slice()));
    if (p.bishopPair) [BISHOP_PAIR_MG, BISHOP_PAIR_EG] = p.bishopPair;
    if (p.doubled) [DOUBLED_PAWN_MG, DOUBLED_PAWN_EG] = p.doubled;
    if (p.isolated) [ISOLATED_PAWN_MG, ISOLATED_PAWN_EG] = p.isolated;
    if (p.passed) PASSED_PAWN_EG = p.passed.slice();
    if (p.rookOpen !== undefined) ROOK_OPEN_FILE = p.rookOpen;
    if (p.rookSemi !== undefined) ROOK_SEMI_OPEN_FILE = p.rookSemi;
    if (p.tempo !== undefined) TEMPO = p.tempo;
    buildTables(); pOk.fill(0);
  }

  // ---------------------------------------------------------------- search.py
  const INF = 1000000, MATE = 100000, MATE_BOUND = MATE - 1000, MAX_PLY = 128;
  const EXACT = 0, LOWER = 1, UPPER = 2;
  const PIECE_VAL = [0, 100, 320, 330, 500, 900, 20000];
  // Search settings, tuned by self-play (train/spsa.js). LMR uses a log table rebuilt by setSearchParams.
  const SP = { rfpMargin: 90, rfpDepth: 6, nmpBase: 3, nmpDiv: 6, iirDepth: 5, futBase: 100, futMul: 120,
    lmpBase: 4, lmpMul: 4, lmrBase: 75, lmrDiv: 225, aspWindow: 30, qDelta: 200 };
  const LMR = new Int8Array(64 * 64);
  function buildLmr() {
    for (let d = 1; d < 64; d++) for (let i = 1; i < 64; i++) LMR[d * 64 + i] = Math.max(0, Math.floor(SP.lmrBase / 100 + Math.log(d) * Math.log(i) / (SP.lmrDiv / 100)));
  }
  buildLmr();
  function getSearchParams() { return Object.assign({}, SP); }
  function setSearchParams(p) { Object.assign(SP, p); buildLmr(); }
  const STOP = { stopped: true };
  const MB = 256; // move-buffer slots per ply

  // Time management, called after each finished iteration of a clock search (same formula in wasm/engine.c).
  // Returns how much of the soft time to aim for: more while the best move keeps changing or the score
  // is falling, less once the same move has stayed best for several iterations.
  function timeFactor(tm, depth, move, score) {
    if (depth >= 2 && move !== tm.prevBest) { tm.changes += 1; tm.stable = 0; } else tm.stable++;
    const fall = depth >= 2 ? Math.max(0, Math.min(250, tm.prevScore - score)) : 0;
    let f = (1 + tm.changes) * (1 + fall / 200) * (tm.stable >= 6 ? 0.65 : tm.stable >= 3 ? 0.85 : 1);
    f = Math.max(0.35, Math.min(3, f));
    tm.changes *= 0.5; tm.prevBest = move; tm.prevScore = score;
    return f;
  }

  class Searcher {
    constructor(ttBits) {
      this.ttSize = 1 << (ttBits || 20);
      this.ttKey = new Uint32Array(this.ttSize); this.ttLock = new Uint32Array(this.ttSize);
      this.ttScore = new Int32Array(this.ttSize); this.ttMove = new Int32Array(this.ttSize);
      this.ttDepth = new Int8Array(this.ttSize); this.ttFlag = new Int8Array(this.ttSize);
      this.history = [new Int32Array(4096), new Int32Array(4096)];
      this.killers = new Int32Array((MAX_PLY + 1) * 2);
      this.mb = new Int32Array((MAX_PLY + 2) * MB); this.sb = new Int32Array((MAX_PLY + 2) * MB);
      this.quiets = new Int32Array((MAX_PLY + 2) * MB);
      this.keyStack = new Uint32Array(2 * (UNDO + MAX_PLY + 8)); this.ks = 0;
      this.onInfo = null;
      this.tb = null; // optional endgame tablebase: { probe(sq, side) -> stored value or null } (tablebase.js)
    }
    newGame() { this.ttLock.fill(0); this.ttKey.fill(0); this.history[0].fill(0); this.history[1].fill(0); }
    ttGet(b) { const i = b.h0 & (this.ttSize - 1); return (this.ttKey[i] === b.h0 && this.ttLock[i] === b.h1 && (b.h0 | b.h1)) ? i : -1; }
    ttPut(b, depth, flag, score, move) {
      const i = b.h0 & (this.ttSize - 1);
      this.ttKey[i] = b.h0; this.ttLock[i] = b.h1; this.ttDepth[i] = depth; this.ttFlag[i] = flag; this.ttScore[i] = score; this.ttMove[i] = move || 0;
    }
    checkTime() {
      if (this.stopFlag) throw STOP;
      if (this.hardDeadline && Date.now() >= this.hardDeadline) throw STOP;
      if (this.nodeLimit && this.nodes >= this.nodeLimit) throw STOP;
    }
    // limits: { movetime (ms), depth, nodes, soft (ms) }
    // movetime alone: a fixed budget. With soft (a clock game): soft is the normal time for this move and
    // movetime the hard cap; the soft target grows when the best move changes or the score drops and
    // shrinks when the best move stays the same (see timeFactor).
    search(board, limits) {
      if (!this.board) this.board = new Board(null, true);
      const b = this.board; b.load(board.fen());
      this.stopFlag = false; this.nodes = 0; this.seldepth = 0; this.start = Date.now();
      const mt = limits.movetime ? Math.max(1, limits.movetime - 20) : 0;
      this.softDeadline = mt ? this.start + mt : 0; this.hardDeadline = mt ? this.start + mt : 0;
      this.nodeLimit = limits.nodes || 0;
      const soft = limits.soft && mt ? Math.min(limits.soft, mt) : 0;
      const tm = { prevBest: 0, prevScore: 0, changes: 0, stable: 0 };
      let maxDepth = limits.depth || MAX_PLY - 1;
      for (const h of this.history) for (let i = 0; i < 4096; i++) h[i] >>= 3;
      this.killers.fill(0);
      const hs = board.hashes || [], n = hs.length;
      this.ks = 0;
      for (let i = Math.max(0, n - 1 - board.half); i < n - 1; i++) { const [x, y] = hs[i].split(':'); this.keyStack[this.ks++] = +x; this.keyStack[this.ks++] = +y; }
      const legal = b.legal();
      if (!legal.length) return { move: 0, score: 0 };
      const tbr = this.tbRoot(b, legal);
      if (tbr) return tbr;
      let bestMove = legal[0], bestScore = 0, lastInfo = null;
      if (legal.length === 1 && !limits.depth) maxDepth = 1;
      const ks0 = this.ks;
      for (let depth = 1; depth <= maxDepth; depth++) {
        let score;
        try {
          if (depth >= 4) {
            let window = SP.aspWindow, alpha = bestScore - window, beta = bestScore + window;
            for (;;) {
              score = this.root(b, depth, alpha, beta);
              if (score <= alpha) { alpha = Math.max(-INF, alpha - window); window *= 2; }
              else if (score >= beta) { beta = Math.min(INF, beta + window); window *= 2; }
              else break;
              if (window > 1000) { alpha = -INF; beta = INF; }
            }
          } else score = this.root(b, depth, -INF, INF);
        } catch (e) {
          if (e !== STOP) throw e;
          while (b.sp) { if (b.uMove[b.sp - 1]) b.unmake(); else b.unmakeNull(); }
          this.ks = ks0;
          // Only trust a move from the unfinished iteration if it actually raised alpha: fail-low
          // scores of different moves are upper bounds and cannot be compared with each other.
          if (this.rootSafe && depth > 1) bestMove = this.rootSafe;
          break;
        }
        bestMove = this.rootBest; bestScore = score;
        lastInfo = this.report(b, depth, bestScore);
        if (Math.abs(bestScore) >= MATE_BOUND && !limits.depth && MATE - Math.abs(bestScore) <= depth) break;
        if (soft) { if (Date.now() - this.start > soft * timeFactor(tm, depth, bestMove, bestScore) * 0.6) break; }
        else if (this.softDeadline && Date.now() > this.start + (this.softDeadline - this.start) * 0.6) break;
      }
      return { move: bestMove, score: bestScore, info: lastInfo };
    }
    // Tablebase value of b as a search score (mate distances from ply), or null if not covered.
    tbScore(b, ply) {
      if (b.ep >= 0 || b.castle) return null;
      const v = this.tb.probe(b.sq, b.side);
      if (v === null || v === -128) return null;
      return v > 0 ? MATE - ply - (v - 1) : v < 0 ? -(MATE - ply - (-v - 1)) : 0;
    }
    // At a root covered by the tablebase, play the best move straight from the tables.
    tbRoot(b, legal) {
      if (!this.tb || this.tbScore(b, 0) === null) return null;
      let best = -INF, bestMove = 0;
      for (const m of legal) {
        b.make(m);
        const s = this.tbScore(b, 1);
        b.unmake();
        if (s === null) return null;
        if (-s > best) { best = -s; bestMove = m; }
      }
      this.tbHits = (this.tbHits || 0) + 1;
      const info = { depth: 1, seldepth: 1, score: best, nodes: legal.length, time: Date.now() - this.start, nps: 0, pv: [uci(bestMove)], tb: true };
      if (this.onInfo) this.onInfo(info);
      return { move: bestMove, score: best, info };
    }
    report(b, depth, score) {
      const ms = Date.now() - this.start;
      const info = { depth, seldepth: this.seldepth, score, nodes: this.nodes, time: ms, nps: ms ? Math.round(this.nodes * 1000 / ms) : 0, pv: this.pv(b, depth) };
      if (this.onInfo) this.onInfo(info);
      return info;
    }
    pv(b, depth) {
      const out = [], seen = new Set();
      let made = 0;
      for (let k = 0; k < depth + 8; k++) {
        const key = b.h0 + ':' + b.h1;
        if (seen.has(key)) break; seen.add(key);
        const i = this.ttGet(b); if (i < 0 || !this.ttMove[i]) break;
        const m = this.ttMove[i];
        if (!b.legal().includes(m)) break;
        out.push(uci(m)); b.make(m); made++;
      }
      while (made--) b.unmake();
      return out;
    }
    // Score moves[off..off+n) into sb (same ordering keys as search.py _order).
    score(b, off, n, ttMove, ply) {
      const mb = this.mb, sb = this.sb, k0 = this.killers[ply * 2], k1 = this.killers[ply * 2 + 1], hist = this.history[b.side], sq = b.sq;
      for (let k = off; k < off + n; k++) {
        const m = mb[k]; let s;
        if (m === ttMove) s = 10000000;
        else {
          const to = (m >> 6) & 63, victim = sq[to];
          if (victim) s = 1000000 + PIECE_VAL[victim < 0 ? -victim : victim] * 10 - (PIECE_VAL[Math.abs(sq[m & 63])] / 10 | 0);
          else if (m & (FLAG_EP << 15)) s = 1000000 + 1000 - 10;
          else if ((m >> 12) & 7) s = 950000 + ((m >> 12) & 7);
          else if (m === k0) s = 900000;
          else if (m === k1) s = 800000;
          else s = hist[(m & 63) * 64 + to];
        }
        sb[k] = s;
      }
    }
    // Move the best-scored remaining move to slot i (selection sort, lazily).
    pick(i, end) {
      const mb = this.mb, sb = this.sb;
      let bi = i, bs = sb[i];
      for (let j = i + 1; j < end; j++) if (sb[j] > bs) { bs = sb[j]; bi = j; }
      if (bi !== i) { const m = mb[i]; mb[i] = mb[bi]; mb[bi] = m; sb[bi] = sb[i]; sb[i] = bs; }
    }
    root(b, depth, alpha, beta) {
      this.rootBest = 0; this.rootBestScore = -INF; this.rootSafe = 0;
      const ti = this.ttGet(b), ttMove = ti >= 0 ? this.ttMove[ti] : 0;
      this.keyStack[this.ks++] = b.h0; this.keyStack[this.ks++] = b.h1;
      let best = -INF; const orig = alpha;
      const off = 0, n = b.gen(this.mb, off, false);
      this.score(b, off, n, ttMove, 0);
      let legal = 0;
      for (let i = off; i < off + n; i++) {
        this.pick(i, off + n);
        const m = this.mb[i];
        if (!b.make(m)) continue;
        let score;
        if (legal++ === 0) score = -this.negamax(b, depth - 1, -beta, -alpha, 1, true);
        else {
          score = -this.negamax(b, depth - 1, -alpha - 1, -alpha, 1, true);
          if (alpha < score && score < beta) score = -this.negamax(b, depth - 1, -beta, -alpha, 1, true);
        }
        b.unmake();
        if (score > best) { best = score; this.rootBest = m; this.rootBestScore = score; }
        if (score > alpha) { alpha = score; this.rootSafe = m; }
        if (alpha >= beta) break;
      }
      this.ks -= 2;
      this.ttPut(b, depth, orig < best && best < beta ? EXACT : best >= beta ? LOWER : UPPER, best, this.rootBest);
      return best;
    }
    isRepetition(b) {
      const ks = this.keyStack, n = this.ks >> 1, lo = Math.max(0, n - b.half), h0 = b.h0, h1 = b.h1;
      for (let i = n - 2; i >= lo; i -= 2) if (ks[2 * i] === h0 && ks[2 * i + 1] === h1) return true;
      return false;
    }
    negamax(b, depth, alpha, beta, ply, canNull) {
      if ((++this.nodes & 2047) === 0) this.checkTime();
      if (ply > this.seldepth) this.seldepth = ply;
      if (b.half >= 100 || this.isRepetition(b)) return 0;
      if (ply >= MAX_PLY) return evaluate(b);
      if (this.tb && b.phase <= 8) {
        const pc = b.pcount;
        if (pc[0] + pc[1] + pc[2] + pc[3] + pc[4] + pc[5] + pc[7] + pc[8] + pc[9] + pc[10] + pc[11] + pc[12] <= 4) {
          const s = this.tbScore(b, ply);
          if (s !== null) { this.tbHits = (this.tbHits || 0) + 1; return s; }
        }
      }
      if (alpha < -MATE + ply) alpha = -MATE + ply;
      if (beta > MATE - ply - 1) beta = MATE - ply - 1;
      if (alpha >= beta) return alpha;
      const inCheck = b.inCheck();
      if (inCheck) depth++;
      if (depth <= 0) return this.qsearch(b, alpha, beta, ply);
      const pvNode = beta - alpha > 1;
      const ti = this.ttGet(b); let ttMove = 0;
      if (ti >= 0) {
        ttMove = this.ttMove[ti];
        if (!pvNode && this.ttDepth[ti] >= depth) {
          let s = this.ttScore[ti]; const fl = this.ttFlag[ti];
          if (s >= MATE_BOUND) s -= ply; else if (s <= -MATE_BOUND) s += ply;
          if (fl === EXACT) return s;
          if (fl === LOWER && s >= beta) return s;
          if (fl === UPPER && s <= alpha) return s;
        }
      }
      let staticEval = null;
      if (!inCheck && !pvNode) {
        staticEval = evaluate(b);
        if (depth <= SP.rfpDepth && staticEval - SP.rfpMargin * depth >= beta && Math.abs(beta) < MATE_BOUND) return staticEval;
        if (canNull && depth >= 3 && staticEval >= beta && b.nonMat[b.side]) {
          const r = SP.nmpBase + (depth / SP.nmpDiv | 0);
          this.keyStack[this.ks++] = b.h0; this.keyStack[this.ks++] = b.h1; b.makeNull();
          const score = -this.negamax(b, depth - 1 - r, -beta, -beta + 1, ply + 1, false);
          b.unmakeNull(); this.ks -= 2;
          if (score >= beta) return score >= MATE_BOUND ? beta : score;
        }
      }
      if (!ttMove && depth >= SP.iirDepth) depth--;
      let futile = false;
      if (!inCheck && !pvNode && depth <= 3) {
        if (staticEval === null) staticEval = evaluate(b);
        futile = staticEval + SP.futBase + SP.futMul * depth <= alpha;
      }
      const off = ply * MB, n = b.gen(this.mb, off, false), end = off + n;
      this.score(b, off, n, ttMove, ply);
      const orig = alpha; let best = -INF, bestMove = 0, legal = 0, nq = 0;
      const qoff = ply * MB, quiets = this.quiets;
      this.keyStack[this.ks++] = b.h0; this.keyStack[this.ks++] = b.h1;
      for (let i = off; i < end; i++) {
        this.pick(i, end);
        const m = this.mb[i], s = this.sb[i];
        const quiet = !b.sq[(m >> 6) & 63] && !(m & (FLAG_EP << 15)) && !((m >> 12) & 7);
        if (!b.make(m)) continue;
        const idx = legal++;
        const givesCheck = b.inCheck();
        if (quiet && !givesCheck && best > -MATE_BOUND && idx > 0) {
          if (futile || (!pvNode && depth <= 3 && idx >= SP.lmpBase + SP.lmpMul * depth * depth)) { b.unmake(); continue; }
        }
        const nd = depth - 1; let score;
        if (idx === 0) score = -this.negamax(b, nd, -beta, -alpha, ply + 1, true);
        else {
          let red = 0;
          if (depth >= 3 && idx >= 3 && quiet && !inCheck && !givesCheck) {
            red = LMR[Math.min(depth, 63) * 64 + Math.min(idx, 63)];
            if (pvNode) red--;
            if (s >= 800000) red = Math.max(0, red - 1);
            red = Math.min(red, nd - 1);
            if (red < 0) red = 0;
          }
          score = -this.negamax(b, nd - red, -alpha - 1, -alpha, ply + 1, true);
          if (red && score > alpha) score = -this.negamax(b, nd, -alpha - 1, -alpha, ply + 1, true);
          if (alpha < score && score < beta) score = -this.negamax(b, nd, -beta, -alpha, ply + 1, true);
        }
        b.unmake();
        if (score > best) {
          best = score; bestMove = m;
          if (score > alpha) {
            alpha = score;
            if (score >= beta) {
              if (quiet) {
                const kk = ply * 2;
                if (this.killers[kk] !== m) { this.killers[kk + 1] = this.killers[kk]; this.killers[kk] = m; }
                const h = this.history[b.side], bonus = depth * depth;
                h[(m & 63) * 64 + ((m >> 6) & 63)] += bonus;
                for (let q = 0; q < nq; q++) { const qm = quiets[qoff + q]; h[(qm & 63) * 64 + ((qm >> 6) & 63)] -= bonus; }
              }
              break;
            }
          }
        }
        if (quiet) quiets[qoff + nq++] = m;
      }
      this.ks -= 2;
      if (!legal) return inCheck ? -MATE + ply : 0;
      if (!bestMove) return alpha;
      let store = best;
      if (store >= MATE_BOUND) store += ply; else if (store <= -MATE_BOUND) store -= ply;
      this.ttPut(b, depth, orig < best && best < beta ? EXACT : best >= beta ? LOWER : UPPER, store, bestMove);
      return best;
    }
    qsearch(b, alpha, beta, ply) {
      if ((++this.nodes & 2047) === 0) this.checkTime();
      if (ply > this.seldepth) this.seldepth = ply;
      if (ply >= MAX_PLY) return evaluate(b);
      const off = ply * MB, mb = this.mb, sb = this.sb;
      if (b.inCheck()) {
        const n = b.gen(mb, off, false), end = off + n;
        this.score(b, off, n, 0, ply);
        let best = -INF, legal = 0;
        for (let i = off; i < end; i++) {
          this.pick(i, end);
          if (!b.make(mb[i])) continue;
          legal++;
          const score = -this.qsearch(b, -beta, -alpha, ply + 1);
          b.unmake();
          if (score > best) { best = score; if (score > alpha) { alpha = score; if (score >= beta) break; } }
        }
        return legal ? best : -MATE + ply;
      }
      const stand = evaluate(b);
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;
      const sq = b.sq, them = b.side ^ 1;
      const n = b.gen(mb, off, true);
      let end = off;
      for (let i = off; i < off + n; i++) {
        const m = mb[i], v = sq[(m >> 6) & 63], victim = v ? (v < 0 ? -v : v) : PAWN, pr = (m >> 12) & 7;
        const gain = PIECE_VAL[victim] + (pr ? PIECE_VAL[pr] - 100 : 0);
        if (stand + gain + SP.qDelta < alpha) continue;
        const a = sq[m & 63], attacker = a < 0 ? -a : a;
        if (PIECE_VAL[attacker] > PIECE_VAL[victim] + 50 && b.attacked((m >> 6) & 63, them)) continue;
        mb[end] = m; sb[end] = gain * 10 - (PIECE_VAL[attacker] / 10 | 0); end++;
      }
      let best = stand;
      for (let i = off; i < end; i++) {
        this.pick(i, end);
        if (!b.make(mb[i])) continue;
        const score = -this.qsearch(b, -beta, -alpha, ply + 1);
        b.unmake();
        if (score > best) { best = score; if (score > alpha) { alpha = score; if (score >= beta) break; } }
      }
      return best;
    }
  }

  return { Board, Searcher, evaluate, classicalEvaluate, loadNet, useNet, setNetScale, netLoaded: () => NN, getParams, setParams, getSearchParams, setSearchParams, uci, sqName, mFrom, mTo, mPromo, mFlag, mkMove, MATE, MATE_BOUND };
})();
if (typeof module !== 'undefined') module.exports = Stockfih;
