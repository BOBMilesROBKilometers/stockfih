// Stockfih endgame tablebases: exact distance-to-mate tables for every ending with up to 4 pieces
// (kings included), built in the browser by retrograde analysis. The artifact page cannot download
// Syzygy files or call an online tablebase, so the tables are generated on demand and kept in memory.
//
// Square numbering, piece codes and side match engine.js: a1 = 0, pieces 1..6 = P N B R Q K
// (negative for Black), side 0 = White to move.
//
// Stored value per position (Int8, from the side to move's view):
//   0 = draw (or not resolved), d + 1 = wins with mate in d plies, -(d + 1) = gets mated in d plies,
//   -128 = illegal position. En passant and the 50-move rule are ignored.
var StockfihTB = (function () {
  'use strict';
  const ILL = -128, MAXD = 126, MAX_PIECES = 4;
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
  const KN_T = jumps(KN), KG_T = jumps(KG), DIAG_R = rays(DIAG), ORTH_R = rays(ORTH), ALL_R = DIAG_R.map((d, s) => d.concat(ORTH_R[s]));
  const ADJ_K = new Uint8Array(4096), ADJ_N = new Uint8Array(4096);
  for (let s = 0; s < 64; s++) { for (const t of KG_T[s]) ADJ_K[s * 64 + t] = 1; for (const t of KN_T[s]) ADJ_N[s * 64 + t] = 1; }
  // STEP[a*64+b]: step from a toward b along a rank, file or diagonal (0 if not aligned); LINE: 1 orth, 2 diag.
  const STEP = new Int8Array(4096), LINE = new Uint8Array(4096);
  for (let a = 0; a < 64; a++) for (let b = 0; b < 64; b++) {
    if (a === b) continue;
    const df = FILE(b) - FILE(a), dr = RANK(b) - RANK(a);
    if (df === 0 || dr === 0 || Math.abs(df) === Math.abs(dr)) {
      STEP[a * 64 + b] = Math.sign(dr) * 8 + Math.sign(df);
      LINE[a * 64 + b] = df === 0 || dr === 0 ? 1 : 2;
    }
  }

  // ---------------------------------------------------------------- symmetry and indexing
  // Pawnless tables use all 8 board symmetries (white king in the a1-d1-d4 triangle, 10 squares);
  // tables with pawns only mirror files (white king on files a-d, 32 squares).
  const TR = [];
  for (let t = 0; t < 8; t++) {
    const m = new Int8Array(64);
    for (let s = 0; s < 64; s++) {
      let f = FILE(s), r = RANK(s);
      if (t & 4) { const x = f; f = r; r = x; }
      if (t & 1) f = 7 - f;
      if (t & 2) r = 7 - r;
      m[s] = r * 8 + f;
    }
    TR.push(m);
  }
  const TRI_IDX = new Int8Array(64).fill(-1), TRI_SQ = [];
  for (let s = 0; s < 64; s++) if (FILE(s) <= 3 && RANK(s) <= FILE(s)) { TRI_IDX[s] = TRI_SQ.length; TRI_SQ.push(s); }
  const KT = new Int8Array(64);
  for (let s = 0; s < 64; s++) for (let t = 0; t < 8; t++) if (TRI_IDX[TR[t][s]] >= 0) { KT[s] = t; break; }
  const HALF_IDX = new Int8Array(64).fill(-1), HALF_SQ = [];
  for (let s = 0; s < 64; s++) if (FILE(s) <= 3) { HALF_IDX[s] = HALF_SQ.length; HALF_SQ.push(s); }

  const LETTERS = ' PNBRQK', ORDER = 'KQRBNP', WORTH = { K: 0, Q: 9, R: 5, B: 3, N: 3, P: 1 };
  // Canonical material key: stronger side first, e.g. "KQvKR". Returns { sig, flip }.
  function sigOf(codes) {
    let w = '', b = '';
    for (const c of codes) { if (c > 0) w += LETTERS[c]; else b += LETTERS[-c]; }
    const sort = s => s.split('').sort((x, y) => ORDER.indexOf(x) - ORDER.indexOf(y)).join('');
    w = sort(w); b = sort(b);
    const val = s => s.split('').reduce((a, x) => a + WORTH[x], 0);
    const flip = val(w) < val(b) || (val(w) === val(b) && (w.length < b.length || (w.length === b.length && w < b)));
    return flip ? { sig: b + 'v' + w, flip } : { sig: w + 'v' + b, flip };
  }
  function codesOf(sig) {
    const [w, b] = sig.split('v'), codes = [6, -6];
    for (const ch of w.slice(1)) codes.push(LETTERS.indexOf(ch));
    for (const ch of b.slice(1)) codes.push(-LETTERS.indexOf(ch));
    return codes;
  }

  const tables = new Map();
  let log = null; // optional (msg) => void

  function idxOf(T, sqs, side) {
    const n = T.n;
    let tr, i;
    if (T.pawns) { tr = TR[FILE(sqs[0]) > 3 ? 1 : 0]; i = HALF_IDX[tr[sqs[0]]]; }
    else { tr = TR[KT[sqs[0]]]; i = TRI_IDX[tr[sqs[0]]]; }
    for (let k = 1; k < n; k++) i = i * 64 + tr[sqs[k]];
    return i * 2 + side;
  }

  // Value of an arbitrary position given as piece codes + squares (any order), from the side to move.
  // Returns null if the needed table is not built. Only kings left = draw.
  const pSq = new Int8Array(8), pUsed = new Uint8Array(8);
  function probeList(codes, sqs, n, side) {
    if (n === 2) return 0;
    const list = [];
    for (let i = 0; i < n; i++) list.push(codes[i]);
    const { sig, flip } = sigOf(list);
    const T = tables.get(sig);
    if (!T || !T.ready) return null;
    const tc = T.codes;
    pUsed.fill(0);
    for (let k = 0; k < T.n; k++) {
      for (let j = 0; j < n; j++) {
        if (pUsed[j]) continue;
        if ((flip ? -codes[j] : codes[j]) === tc[k]) { pUsed[j] = 1; pSq[k] = flip ? sqs[j] ^ 56 : sqs[j]; break; }
      }
    }
    return T.val[idxOf(T, pSq, flip ? side ^ 1 : side)];
  }

  // ---------------------------------------------------------------- generator
  function childSigs(codes) {
    const out = new Set(), n = codes.length;
    const add = c => { if (c.length > 2) out.add(sigOf(c).sig); };
    for (let i = 2; i < n; i++) add(codes.filter((_, j) => j !== i));
    for (let i = 2; i < n; i++) {
      if (Math.abs(codes[i]) !== 1) continue;
      for (const pr of [2, 3, 4, 5]) {
        const c = codes.slice(); c[i] = Math.sign(codes[i]) * pr; add(c);
        for (let j = 2; j < n; j++) if (j !== i && Math.sign(codes[j]) !== Math.sign(codes[i])) add(c.filter((_, k) => k !== j));
      }
    }
    return [...out];
  }

  function build(sig) {
    let T = tables.get(sig);
    if (T && T.ready) return T;
    const codes = codesOf(sig), n = codes.length;
    if (n > MAX_PIECES) throw new Error('tablebase: too many pieces for ' + sig);
    for (const c of childSigs(codes)) build(c);
    const t0 = Date.now();
    const pawns = codes.some(c => Math.abs(c) === 1);
    const ksq = pawns ? HALF_SQ : TRI_SQ;
    const size = ksq.length * Math.pow(64, n - 1) * 2;
    T = { sig, codes: Int8Array.from(codes), n, pawns, val: new Int8Array(size), ready: false, size };
    // cnt[idx]: legal moves whose child is not yet known to be a win for the opponent. When it
    // reaches 0 the position is checked by generating its moves; that check alone decides the value,
    // so a count that runs low only costs an extra check. Positions with a board symmetry start at
    // 1 because the predecessor walk can reach them fewer times than they have moves.
    const cnt = new Uint8Array(size);
    tables.set(sig, T);
    const val = T.val, sqs = new Int8Array(n), bd = new Int8Array(64);
    const cc = new Int8Array(n), cs = new Int8Array(n), tsq = new Int8Array(n); // scratch for conversion probes

    function decode(idx) {
      let r = idx >> 1;
      for (let k = n - 1; k >= 1; k--) { sqs[k] = r & 63; r >>= 6; }
      sqs[0] = ksq[r];
      return idx & 1;
    }
    function attacked(target, bySign) {
      for (let j = 0; j < n; j++) {
        const c = codes[j], q = sqs[j];
        if (q < 0 || (c > 0) !== (bySign > 0)) continue;
        const t = c > 0 ? c : -c;
        if (t === 6) { if (ADJ_K[q * 64 + target]) return true; }
        else if (t === 2) { if (ADJ_N[q * 64 + target]) return true; }
        else if (t === 1) { if (RANK(target) - RANK(q) === bySign && Math.abs(FILE(target) - FILE(q)) === 1) return true; }
        else {
          const ln = LINE[q * 64 + target];
          if (!ln || (t === 4 && ln !== 1) || (t === 3 && ln !== 2)) continue;
          const st = STEP[q * 64 + target];
          let s = q + st;
          while (s !== target && !bd[s]) s += st;
          if (s === target) return true;
        }
      }
      return false;
    }
    // Captures and promotions lead into other tables. conv[key] caches, for each (captured slot,
    // promoting slot, promotion piece), the child table, whether colours flip, and the slot mapping.
    const conv = new Map();
    function convOf(cap, k, promo, sg) {
      const key = (cap + 1) * 64 + k * 8 + promo;
      let c = conv.get(key);
      if (c) return c;
      const list = [], from = [];
      for (let j = 0; j < n; j++) if (j !== cap) { list.push(j === k && promo ? sg * promo : codes[j]); from.push(j); }
      if (list.length === 2) c = { draw: true };
      else {
        const { sig: cs2, flip } = sigOf(list), T2 = tables.get(cs2), map = new Int8Array(T2.n), used = [];
        for (let i = 0; i < T2.n; i++) for (let j = 0; j < list.length; j++) {
          if (!used[j] && (flip ? -list[j] : list[j]) === T2.codes[i]) { used[j] = 1; map[i] = from[j]; break; }
        }
        c = { draw: false, T2, flip, map, sq: new Int8Array(T2.n) };
      }
      conv.set(key, c);
      return c;
    }
    // Child values (from the child's side to move) of all legal moves go into cv[0..count).
    const CV = [new Int8Array(256), new Int8Array(256)];
    let cv = CV[0], cn = 0, stopOnNonWin = false, aborted = false, inTable = 0, convNonWin = false;
    function tryMove(side, sg, k, to, promo) {
      const occ = bd[to];
      if (occ && (occ > 0) === (sg > 0)) return;
      let cap = -1;
      if (occ) for (let j = 0; j < n; j++) if (sqs[j] === to) { cap = j; break; }
      const from = sqs[k], code = codes[k];
      if (cap >= 0) sqs[cap] = -1;
      bd[from] = 0; bd[to] = promo ? sg * promo : code; sqs[k] = to;
      if (!attacked(sqs[side], -sg)) {
        let v;
        if (cap < 0 && !promo) { v = val[idxOf(T, sqs, side ^ 1)]; inTable++; }
        else {
                    const c = convOf(cap, k, promo, sg);
          if (c.draw) v = 0;
          else {
            const m = c.map, q = c.sq;
            for (let i = 0; i < m.length; i++) q[i] = c.flip ? sqs[m[i]] ^ 56 : sqs[m[i]];
            v = c.T2.val[idxOf(c.T2, q, c.flip ? side : side ^ 1)];
          }
          if (v <= 0) convNonWin = true;
        }
        cv[cn++] = v;
        if (stopOnNonWin && v <= 0) aborted = true;
      }
      sqs[k] = from; bd[from] = code; bd[to] = 0;
      if (cap >= 0) { sqs[cap] = to; bd[to] = occ; }
    }
    function moves(side) {
      const sg = side ? -1 : 1;
      cn = 0; aborted = false; inTable = 0; convNonWin = false;
      for (let k = 0; k < n && !aborted; k++) {
        const c = codes[k], s = sqs[k];
        if ((c > 0) !== (sg > 0)) continue;
        const t = c > 0 ? c : -c;
        if (t === 1) {
          const to = s + 8 * sg, r = RANK(to), last = r === 7 || r === 0;
          if (!bd[to]) {
            if (last) { tryMove(side, sg, k, to, 5); tryMove(side, sg, k, to, 4); tryMove(side, sg, k, to, 3); tryMove(side, sg, k, to, 2); }
            else {
              tryMove(side, sg, k, to, 0);
              const to2 = to + 8 * sg;
              if ((sg > 0 ? RANK(s) === 1 : RANK(s) === 6) && !bd[to2]) tryMove(side, sg, k, to2, 0);
            }
          }
          for (let df = -1; df <= 1; df += 2) {
            const f = FILE(s) + df;
            if (f < 0 || f > 7) continue;
            const tc = to + df, occ = bd[tc];
            if (!occ || (occ > 0) === (sg > 0)) continue;
            if (last) { tryMove(side, sg, k, tc, 5); tryMove(side, sg, k, tc, 4); tryMove(side, sg, k, tc, 3); tryMove(side, sg, k, tc, 2); }
            else tryMove(side, sg, k, tc, 0);
          }
        } else if (t === 2 || t === 6) {
          const J = t === 2 ? KN_T[s] : KG_T[s];
          for (let i = 0; i < J.length && !aborted; i++) tryMove(side, sg, k, J[i], 0);
        } else {
          const R = t === 3 ? DIAG_R[s] : t === 4 ? ORTH_R[s] : ALL_R[s];
          for (let d = 0; d < R.length && !aborted; d++) {
            const ray = R[d];
            for (let i = 0; i < ray.length && !aborted; i++) {
              const to = ray[i];
              tryMove(side, sg, k, to, 0);
              if (bd[to]) break;
            }
          }
        }
      }
      return cn;
    }
    // Predecessors (side ^ 1 just made a non-capturing, non-promoting move) go into pred[0..count).
    const pred = new Int32Array(1024);
    let pn = 0;
    function putPred(side, sg, k, s, c, from) {
      bd[s] = 0; bd[from] = c; sqs[k] = from;
      // In the predecessor the side `side` is not to move, so its king must not be in check.
      if (!attacked(sqs[side], sg)) {
        pred[pn++] = idxOf(T, sqs, side ^ 1);
        // A white king on the a1-h8 diagonal is stored twice (the position and its mirror
        // across that diagonal); both copies need the update.
        if (!pawns) {
          const tr = TR[KT[sqs[0]]], w = tr[sqs[0]];
          if (FILE(w) === RANK(w)) {
            for (let j = 0; j < n; j++) tsq[j] = TR[4][tr[sqs[j]]];
            pred[pn++] = idxOf(T, tsq, side ^ 1);
          }
        }
      }
      sqs[k] = s; bd[from] = 0; bd[s] = c;
    }
    function unmoves(side) {
      const sg = side ? 1 : -1; // colour that just moved
      pn = 0;
      for (let k = 0; k < n; k++) {
        const c = codes[k], s = sqs[k];
        if ((c > 0) !== (sg > 0)) continue;
        const t = c > 0 ? c : -c;
        if (t === 1) {
          const from = s - 8 * sg, fr = RANK(from);
          if (fr >= 1 && fr <= 6 && !bd[from]) {
            putPred(side, sg, k, s, c, from);
            const from2 = from - 8 * sg;
            if ((sg > 0 ? RANK(s) === 3 : RANK(s) === 4) && !bd[from2]) putPred(side, sg, k, s, c, from2);
          }
        } else if (t === 2 || t === 6) {
          const J = t === 2 ? KN_T[s] : KG_T[s];
          for (let i = 0; i < J.length; i++) if (!bd[J[i]]) putPred(side, sg, k, s, c, J[i]);
        } else {
          const R = t === 3 ? DIAG_R[s] : t === 4 ? ORTH_R[s] : ALL_R[s];
          for (let d = 0; d < R.length; d++) {
            const ray = R[d];
            for (let i = 0; i < ray.length && !bd[ray[i]]; i++) putPred(side, sg, k, s, c, ray[i]);
          }
        }
      }
      return pn;
    }
    function setup(idx) {
      const side = decode(idx);
      for (let k = 0; k < n; k++) {
        const s = sqs[k];
        if (bd[s] || (Math.abs(codes[k]) === 1 && (RANK(s) === 0 || RANK(s) === 7))) { for (let j = 0; j < k; j++) bd[sqs[j]] = 0; return -1; }
        bd[s] = codes[k];
      }
      // The side not to move must not be in check.
      if (attacked(sqs[side ^ 1], side ? -1 : 1)) { clear(); return -1; }
      return side;
    }
    function clear() { for (let k = 0; k < n; k++) bd[sqs[k]] = 0; }
    // True if some board symmetry other than the identity maps the position onto itself.
    function symmetric() {
      for (let t = 1; t < (pawns ? 2 : 8); t++) {
        const m = TR[t];
        let same = true;
        for (let k = 0; k < n && same; k++) if (bd[m[sqs[k]]] !== codes[k]) same = false;
        if (same) return true;
      }
      return false;
    }

    // Work queues per ply, as growable Int32Arrays.
    const winQ = [], lossQ = [], winN = new Int32Array(MAXD + 2), lossN = new Int32Array(MAXD + 2);
    for (let d = 0; d <= MAXD + 1; d++) { winQ.push(new Int32Array(1024)); lossQ.push(new Int32Array(1024)); }
    function push(Q, N, d, idx) {
      if (N[d] === Q[d].length) { const g = new Int32Array(Q[d].length * 2); g.set(Q[d]); Q[d] = g; }
      Q[d][N[d]++] = idx;
    }
    // Pass 1: legality, mates, and wins/losses that come from captures and promotions.
    for (let idx = 0; idx < size; idx++) {
      const side = setup(idx);
      if (side < 0) { val[idx] = ILL; continue; }
      const legal = moves(side);
      let bestWin = 999, allLose = true, maxLose = 0;
      for (let i = 0; i < legal; i++) {
        const v = cv[i];
        if (v < 0) { if (-v < bestWin) bestWin = -v; allLose = false; }
        else if (v > 0) { if (v > maxLose) maxLose = v; }
        else allLose = false;
      }
      // Only moves inside this table are counted down; a capture or promotion that does not lose
      // means the position can never be lost.
      cnt[idx] = convNonWin ? 255 : symmetric() ? 1 : inTable;
      if (legal === 0) { if (attacked(sqs[side], side ? 1 : -1)) push(lossQ, lossN, 0, idx); }
      else if (bestWin <= MAXD) push(winQ, winN, bestWin, idx);
      else if (allLose && maxLose <= MAXD) push(lossQ, lossN, maxLose, idx);
      clear();
    }
    const t1 = Date.now(); let verifies = 0;
    // Pass 2: retrograde, one ply at a time.
    for (let d = 0; d <= MAXD; d++) {
      for (let i = 0; i < winN[d]; i++) {
        const idx = winQ[d][i];
        if (val[idx] === 0) val[idx] = d + 1; else if (val[idx] !== d + 1) continue;
        const side = setup(idx), np = unmoves(side);
        for (let j = 0; j < np; j++) {
          const p = pred[j];
          if (val[p] !== 0) continue;
          if (cnt[p] > 0) cnt[p]--;
          if (cnt[p] === 0) push(lossQ, lossN, d + 1, p);
        }
        clear();
      }
      for (let i = 0; i < lossN[d]; i++) {
        const idx = lossQ[d][i];
        if (val[idx] !== 0) continue;
        verifies++;
        const side = setup(idx);
        stopOnNonWin = true; const legal = moves(side); stopOnNonWin = false;
        let mx = -1, ok = !aborted && (legal > 0 || attacked(sqs[side], side ? 1 : -1));
        for (let j = 0; j < legal && ok; j++) { const v = cv[j]; if (v <= 0) ok = false; else if (v - 1 > mx) mx = v - 1; }
        if (ok) {
          if (mx + 1 > d) { if (mx + 1 <= MAXD) push(lossQ, lossN, mx + 1, idx); }
          else {
            val[idx] = -(d + 1);
            if (d + 1 <= MAXD) {
              const np = unmoves(side);
              for (let j = 0; j < np; j++) if (val[pred[j]] === 0) { val[pred[j]] = d + 2; push(winQ, winN, d + 1, pred[j]); }
            }
          }
        }
        clear();
      }
      winQ[d] = lossQ[d] = null;
    }
    T.ready = true;
    T.ms = Date.now() - t0;
    if (log) log('built ' + sig + ' in ' + T.ms + ' ms (pass 1 ' + (t1 - t0) + ' ms, ' + verifies + ' loss checks)');
    return T;
  }

  // ---------------------------------------------------------------- engine interface
  const bCodes = new Int8Array(8), bSqs = new Int8Array(8), MKEY = [];
  for (let c = 0; c < 13; c++) MKEY.push(Math.pow(5, c));
  const keyCache = new Map(); // material key -> { T, flip } (T null if not loaded)
  // Probe a 64-square board (engine.js Board.sq). Returns the stored value or null.
  function probe(sq, side) {
    let n = 0, key = 0;
    for (let s = 0; s < 64; s++) {
      const c = sq[s];
      if (!c) continue;
      if (n === MAX_PIECES) return null;
      bCodes[n] = c; bSqs[n] = s; key += MKEY[c + 6]; n++;
    }
    if (n === 2) return 0;
    let e = keyCache.get(key);
    if (!e) {
      const { sig, flip } = sigOf(Array.from(bCodes.subarray(0, n)));
      const T = tables.get(sig);
      if (!T || !T.ready) return null;
      e = { T, flip };
      keyCache.set(key, e);
    }
    const T = e.T, flip = e.flip, tc = T.codes;
    pUsed.fill(0);
    for (let k = 0; k < T.n; k++) {
      const want = flip ? -tc[k] : tc[k];
      for (let j = 0; j < n; j++) if (!pUsed[j] && bCodes[j] === want) { pUsed[j] = 1; pSq[k] = flip ? bSqs[j] ^ 56 : bSqs[j]; break; }
    }
    return T.val[idxOf(T, pSq, flip ? side ^ 1 : side)];
  }
  // Install a table built elsewhere (e.g. downloaded or read from cache).
  function sizeOf(sig) {
    const codes = codesOf(sig);
    return (codes.some(c => Math.abs(c) === 1) ? HALF_SQ : TRI_SQ).length * Math.pow(64, codes.length - 1) * 2;
  }
  function load(sig, val) {
    const codes = codesOf(sig), n = codes.length, pawns = codes.some(c => Math.abs(c) === 1);
    const size = sizeOf(sig);
    if (val.length !== size) throw new Error('tablebase: wrong size for ' + sig);
    tables.set(sig, { sig, codes: Int8Array.from(codes), n, pawns, val, ready: true, size });
  }
  // Material keys of every ending with <= 4 pieces reachable by captures (and one promotion) from this board.
  function reachable(sq) {
    const codes = [];
    for (let s = 0; s < 64; s++) if (sq[s] && Math.abs(sq[s]) !== 6) codes.push(sq[s]);
    const out = new Set();
    const rec = (start, chosen) => {
      if (chosen.length && chosen.length <= MAX_PIECES - 2) {
        out.add(sigOf([6, -6, ...chosen]).sig);
        // ...and the endings after a pawn promotes.
        chosen.forEach((c, i) => {
          if (Math.abs(c) !== 1) return;
          for (const p of [5, 4, 3, 2]) out.add(sigOf([6, -6, ...chosen.map((x, j) => j === i ? Math.sign(c) * p : x)]).sig);
        });
      }
      if (chosen.length >= MAX_PIECES - 2) return;
      for (let i = start; i < codes.length; i++) rec(i + 1, chosen.concat(codes[i]));
    };
    rec(0, []);
    return [...out];
  }
  return {
    build, load, sizeOf, probe, probeList, reachable, sigOf, tables, ILL,
    set log(fn) { log = fn; },
    has: sig => { const T = tables.get(sig); return !!(T && T.ready); },
    // Mate distance in plies from a stored value (positive = side to move mates).
    plies: v => v > 0 ? v - 1 : -v - 1,
  };
})();
if (typeof module !== 'undefined') module.exports = StockfihTB;
