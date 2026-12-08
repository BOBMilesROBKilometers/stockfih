// Stockfih in JavaScript: a faithful port of engine/stockfih (evaluate.py + search.py).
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
  class Board {
    constructor(fen) { this.load(fen || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'); }
    load(fen) {
      const parts = fen.trim().split(/\s+/);
      this.sq = new Int8Array(64);
      let r = 7, f = 0;
      const map = { p: PAWN, n: KNIGHT, b: BISHOP, r: ROOK, q: QUEEN, k: KING };
      for (const ch of parts[0]) {
        if (ch === '/') { r--; f = 0; }
        else if (/\d/.test(ch)) f += +ch;
        else { const t = map[ch.toLowerCase()]; this.sq[r * 8 + f] = ch === ch.toUpperCase() ? t : -t; f++; }
      }
      this.side = parts[1] === 'b' ? 1 : 0;
      const c = parts[2] || '-';
      this.castle = (c.includes('K') ? 1 : 0) | (c.includes('Q') ? 2 : 0) | (c.includes('k') ? 4 : 0) | (c.includes('q') ? 8 : 0);
      this.ep = parts[3] && parts[3] !== '-' ? (parts[3].charCodeAt(0) - 97) + (parts[3].charCodeAt(1) - 49) * 8 : -1;
      this.half = +(parts[4] || 0); this.full = +(parts[5] || 1);
      this.king = [0, 0];
      for (let s = 0; s < 64; s++) { if (this.sq[s] === KING) this.king[0] = s; if (this.sq[s] === -KING) this.king[1] = s; }
      this.stack = []; this.moves = [];
      this.computeHash();
      this.hashes = [this.h0 + ':' + this.h1];
    }
    computeHash() {
      let a = 0, b = 0;
      for (let s = 0; s < 64; s++) if (this.sq[s]) { a ^= ZP[0][pidx(this.sq[s]) + s]; b ^= ZP[1][pidx(this.sq[s]) + s]; }
      a ^= ZC[0][this.castle]; b ^= ZC[1][this.castle];
      if (this.ep >= 0) { a ^= ZE[0][FILE(this.ep)]; b ^= ZE[1][FILE(this.ep)]; }
      if (this.side) { a ^= ZS[0]; b ^= ZS[1]; }
      this.h0 = a >>> 0; this.h1 = b >>> 0;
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
    // Is square s attacked by side `by`?
    attacked(s, by) {
      const sq = this.sq, sg = by === 0 ? 1 : -1;
      // pawns
      const pr = RANK(s) - sg, f = FILE(s);
      if (pr >= 0 && pr < 8) {
        if (f > 0 && sq[pr * 8 + f - 1] === sg * PAWN) return true;
        if (f < 7 && sq[pr * 8 + f + 1] === sg * PAWN) return true;
      }
      for (const t of KNIGHT_T[s]) if (sq[t] === sg * KNIGHT) return true;
      for (const t of KING_T[s]) if (sq[t] === sg * KING) return true;
      for (const ray of DIAG_R[s]) for (const t of ray) { const p = sq[t]; if (p) { if (p === sg * BISHOP || p === sg * QUEEN) return true; break; } }
      for (const ray of ORTH_R[s]) for (const t of ray) { const p = sq[t]; if (p) { if (p === sg * ROOK || p === sg * QUEEN) return true; break; } }
      return false;
    }
    inCheck() { return this.attacked(this.king[this.side], this.side ^ 1); }
    // Pseudo-legal moves; capturesOnly for quiescence (captures + promotions to queen).
    pseudo(capturesOnly) {
      const out = [], sq = this.sq, us = this.side, sg = us ? -1 : 1;
      for (let s = 0; s < 64; s++) {
        const p = sq[s] * sg;
        if (p <= 0) continue;
        if (p === PAWN) {
          const dir = us ? -8 : 8, r = RANK(s), promoRank = us ? 1 : 6, startRank = us ? 6 : 1, f = FILE(s);
          const t = s + dir;
          if (!sq[t]) {
            if (r === promoRank) { out.push(mkMove(s, t, QUEEN)); if (!capturesOnly) for (const pp of [KNIGHT, ROOK, BISHOP]) out.push(mkMove(s, t, pp)); }
            else if (!capturesOnly) { out.push(mkMove(s, t)); if (r === startRank && !sq[t + dir]) out.push(mkMove(s, t + dir, 0, FLAG_DOUBLE)); }
          }
          for (const df of [-1, 1]) {
            if (f + df < 0 || f + df > 7) continue;
            const c = t + df;
            if (sq[c] * sg < 0) {
              if (r === promoRank) { out.push(mkMove(s, c, QUEEN)); if (!capturesOnly) for (const pp of [KNIGHT, ROOK, BISHOP]) out.push(mkMove(s, c, pp)); }
              else out.push(mkMove(s, c));
            } else if (c === this.ep) out.push(mkMove(s, c, 0, FLAG_EP));
          }
        } else if (p === KNIGHT || p === KING) {
          for (const t of (p === KNIGHT ? KNIGHT_T : KING_T)[s]) {
            const q = sq[t] * sg;
            if (q > 0) continue;
            if (capturesOnly && !q) continue;
            out.push(mkMove(s, t));
          }
          if (p === KING && !capturesOnly) {
            const them = us ^ 1;
            if (us === 0 && s === 4) {
              if (this.castle & 1 && !sq[5] && !sq[6] && sq[7] === ROOK && !this.attacked(4, them) && !this.attacked(5, them) && !this.attacked(6, them)) out.push(mkMove(4, 6, 0, FLAG_CASTLE));
              if (this.castle & 2 && !sq[3] && !sq[2] && !sq[1] && sq[0] === ROOK && !this.attacked(4, them) && !this.attacked(3, them) && !this.attacked(2, them)) out.push(mkMove(4, 2, 0, FLAG_CASTLE));
            } else if (us === 1 && s === 60) {
              if (this.castle & 4 && !sq[61] && !sq[62] && sq[63] === -ROOK && !this.attacked(60, them) && !this.attacked(61, them) && !this.attacked(62, them)) out.push(mkMove(60, 62, 0, FLAG_CASTLE));
              if (this.castle & 8 && !sq[59] && !sq[58] && !sq[57] && sq[56] === -ROOK && !this.attacked(60, them) && !this.attacked(59, them) && !this.attacked(58, them)) out.push(mkMove(60, 58, 0, FLAG_CASTLE));
            }
          }
        } else {
          const rs = p === BISHOP ? [DIAG_R] : p === ROOK ? [ORTH_R] : [DIAG_R, ORTH_R];
          for (const R of rs) for (const ray of R[s]) for (const t of ray) {
            const q = sq[t] * sg;
            if (q > 0) break;
            if (q < 0) { out.push(mkMove(s, t)); break; }
            if (!capturesOnly) out.push(mkMove(s, t));
          }
        }
      }
      return out;
    }
    legal(capturesOnly) {
      const res = [];
      for (const m of this.pseudo(capturesOnly)) { if (this.make(m)) { res.push(m); this.unmake(); } }
      return res;
    }
    // Returns false (and leaves the board unchanged) if the move leaves our king in check.
    make(m) {
      const sq = this.sq, f = mFrom(m), t = mTo(m), fl = mFlag(m), promo = mPromo(m), us = this.side, sg = us ? -1 : 1;
      const p = sq[f];
      let cap = sq[t], capSq = t;
      if (fl & FLAG_EP) { capSq = t - 8 * sg; cap = sq[capSq]; }
      this.stack.push([m, cap, this.castle, this.ep, this.half, this.h0, this.h1]);
      let a = this.h0, b = this.h1;
      a ^= ZC[0][this.castle]; b ^= ZC[1][this.castle];
      if (this.ep >= 0) { a ^= ZE[0][FILE(this.ep)]; b ^= ZE[1][FILE(this.ep)]; }
      if (cap) { sq[capSq] = 0; a ^= ZP[0][pidx(cap) + capSq]; b ^= ZP[1][pidx(cap) + capSq]; }
      sq[f] = 0; a ^= ZP[0][pidx(p) + f]; b ^= ZP[1][pidx(p) + f];
      const np = promo ? promo * sg : p;
      sq[t] = np; a ^= ZP[0][pidx(np) + t]; b ^= ZP[1][pidx(np) + t];
      if (fl & FLAG_CASTLE) {
        const rf = t > f ? f + 3 : f - 4, rt = t > f ? f + 1 : f - 1, rp = ROOK * sg;
        sq[rf] = 0; sq[rt] = rp;
        a ^= ZP[0][pidx(rp) + rf] ^ ZP[0][pidx(rp) + rt]; b ^= ZP[1][pidx(rp) + rf] ^ ZP[1][pidx(rp) + rt];
      }
      if (p * sg === KING) this.king[us] = t;
      this.castle &= CASTLE_MASK[f] & CASTLE_MASK[t];
      this.ep = fl & FLAG_DOUBLE ? f + 8 * sg : -1;
      a ^= ZC[0][this.castle]; b ^= ZC[1][this.castle];
      if (this.ep >= 0) { a ^= ZE[0][FILE(this.ep)]; b ^= ZE[1][FILE(this.ep)]; }
      this.half = (cap || p * sg === PAWN) ? 0 : this.half + 1;
      if (us) this.full++;
      this.side ^= 1; a ^= ZS[0]; b ^= ZS[1];
      this.h0 = a >>> 0; this.h1 = b >>> 0;
      if (this.attacked(this.king[us], us ^ 1)) { this.unmake(); return false; }
      return true;
    }
    unmake() {
      const [m, cap, castle, ep, half, h0, h1] = this.stack.pop();
      this.side ^= 1;
      const us = this.side, sg = us ? -1 : 1, sq = this.sq, f = mFrom(m), t = mTo(m), fl = mFlag(m);
      if (us) this.full--;
      const p = mPromo(m) ? PAWN * sg : sq[t];
      sq[f] = p; sq[t] = 0;
      if (fl & FLAG_EP) sq[t - 8 * sg] = cap; else sq[t] = cap;
      if (fl & FLAG_CASTLE) {
        const rf = t > f ? f + 3 : f - 4, rt = t > f ? f + 1 : f - 1;
        sq[rf] = ROOK * sg; sq[rt] = 0;
      }
      if (p * sg === KING) this.king[us] = f;
      this.castle = castle; this.ep = ep; this.half = half; this.h0 = h0; this.h1 = h1;
    }
    makeNull() {
      this.stack.push([0, 0, this.castle, this.ep, this.half, this.h0, this.h1]);
      let a = this.h0, b = this.h1;
      if (this.ep >= 0) { a ^= ZE[0][FILE(this.ep)]; b ^= ZE[1][FILE(this.ep)]; }
      a ^= ZS[0]; b ^= ZS[1];
      this.ep = -1; this.half++; this.side ^= 1;
      this.h0 = a >>> 0; this.h1 = b >>> 0;
    }
    unmakeNull() {
      const [, , castle, ep, half, h0, h1] = this.stack.pop();
      this.side ^= 1; this.castle = castle; this.ep = ep; this.half = half; this.h0 = h0; this.h1 = h1;
    }
    // Game-level move (keeps repetition history and move list).
    play(m) { if (!this.make(m)) return false; this.moves.push(m); this.hashes.push(this.h0 + ':' + this.h1); return true; }
    undo() { if (!this.moves.length) return; this.unmake(); this.moves.pop(); this.hashes.pop(); }
    isCapture(m) { return !!this.sq[mTo(m)] || !!(mFlag(m) & FLAG_EP); }
    insufficient() {
      let minors = 0, other = 0, bishopColors = new Set();
      for (let s = 0; s < 64; s++) {
        const t = Math.abs(this.sq[s]);
        if (!t || t === KING) continue;
        if (t === KNIGHT || t === BISHOP) { minors++; if (t === BISHOP) bishopColors.add((FILE(s) + RANK(s)) & 1); }
        else other++;
      }
      if (other) return false;
      if (minors <= 1) return true;
      // only bishops all on one colour
      let knights = 0; for (let s = 0; s < 64; s++) if (Math.abs(this.sq[s]) === KNIGHT) knights++;
      return knights === 0 && bishopColors.size === 1;
    }
    repetitions() { const k = this.h0 + ':' + this.h1; let n = 0; for (let i = this.hashes.length - 1, c = 0; i >= 0 && c <= this.half; i--, c++) if (this.hashes[i] === k) n++; return n; }
    // 'checkmate' | 'stalemate' | 'repetition' | 'fifty' | 'material' | null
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
  const MG_VALUE = [0, 82, 337, 365, 477, 1025, 0], EG_VALUE = [0, 94, 281, 297, 512, 936, 0];
  const PHASE_INC = [0, 0, 1, 1, 2, 4, 0], MAX_PHASE = 24;
  const MG_PST = [null,
    [0,0,0,0,0,0,0,0,98,134,61,95,68,126,34,-11,-6,7,26,31,65,56,25,-20,-14,13,6,21,23,12,17,-23,-27,-2,-5,12,17,6,10,-25,-26,-4,-4,-10,3,3,33,-12,-35,-1,-20,-23,-15,24,38,-22,0,0,0,0,0,0,0,0],
    [-167,-89,-34,-49,61,-97,-15,-107,-73,-41,72,36,23,62,7,-17,-47,60,37,65,84,129,73,44,-9,17,19,53,37,69,18,22,-13,4,16,13,28,19,21,-8,-23,-9,12,10,19,17,25,-16,-29,-53,-12,-3,-1,18,-14,-19,-105,-21,-58,-33,-17,-28,-19,-23],
    [-29,4,-82,-37,-25,-42,7,-8,-26,16,-18,-13,30,59,18,-47,-16,37,43,40,35,50,37,-2,-4,5,19,50,37,37,7,-2,-6,13,13,26,34,12,10,4,0,15,15,15,14,27,18,10,4,15,16,0,7,21,33,1,-33,-3,-14,-21,-13,-12,-39,-21],
    [32,42,32,51,63,9,31,43,27,32,58,62,80,67,26,44,-5,19,26,36,17,45,61,16,-24,-11,7,26,24,35,-8,-20,-36,-26,-12,-1,9,-7,6,-23,-45,-25,-16,-17,3,0,-5,-33,-44,-16,-20,-9,-1,11,-6,-71,-19,-13,1,17,16,7,-37,-26],
    [-28,0,29,12,59,44,43,45,-24,-39,-5,1,-16,57,28,54,-13,-17,7,8,29,56,47,57,-27,-27,-16,-16,-1,17,-2,1,-9,-26,-9,-10,-2,-4,3,-3,-14,2,-11,-2,-5,2,14,5,-35,-8,11,2,8,15,-3,1,-1,-18,-9,10,-15,-25,-31,-50],
    [-65,23,16,-15,-56,-34,2,13,29,-1,-20,-7,-8,-4,-38,-29,-9,24,2,-16,-20,6,22,-22,-17,-20,-12,-27,-30,-25,-14,-36,-49,-1,-27,-39,-46,-44,-33,-51,-14,-14,-22,-46,-44,-30,-15,-27,1,7,-8,-64,-43,-16,9,8,-15,36,12,-54,8,-28,24,14]];
  const EG_PST = [null,
    [0,0,0,0,0,0,0,0,178,173,158,134,147,132,165,187,94,100,85,67,56,53,82,84,32,24,13,5,-2,4,17,17,13,9,-3,-7,-7,-8,3,-1,4,7,-6,1,0,-5,-1,-8,13,8,8,10,13,0,2,-7,0,0,0,0,0,0,0,0],
    [-58,-38,-13,-28,-31,-27,-63,-99,-25,-8,-25,-2,-9,-25,-24,-52,-24,-20,10,9,-1,-9,-19,-41,-17,3,22,22,22,11,8,-18,-18,-6,16,25,16,17,4,-18,-23,-3,-1,15,10,-3,-20,-22,-42,-20,-10,-5,-2,-20,-23,-44,-29,-51,-23,-15,-22,-18,-50,-64],
    [-14,-21,-11,-8,-7,-9,-17,-24,-8,-4,7,-12,-3,-13,-4,-14,2,-8,0,-1,-2,6,0,4,-3,9,12,9,14,10,3,2,-6,3,13,19,7,10,-3,-9,-12,-3,8,10,13,3,-7,-15,-14,-18,-7,-1,4,-9,-15,-27,-23,-9,-23,-5,-9,-16,-5,-17],
    [13,10,18,15,12,12,8,5,11,13,13,11,-3,3,8,3,7,7,7,5,4,-3,-5,-3,4,3,13,1,2,1,-1,2,3,5,8,4,-5,-6,-8,-11,-4,0,-5,-1,-7,-12,-8,-16,-6,-6,0,2,-9,-9,-11,-3,-9,2,3,-1,-5,-13,4,-20],
    [-9,22,22,27,27,19,10,20,-17,20,32,41,58,25,30,0,-20,6,9,49,47,35,19,9,3,22,24,45,57,40,57,36,-18,28,19,47,31,34,39,23,-16,-27,15,6,9,17,10,5,-22,-23,-30,-16,-16,-23,-36,-32,-33,-28,-22,-43,-5,-32,-20,-41],
    [-74,-35,-18,-18,-11,15,4,-17,-12,17,14,17,17,38,23,11,10,17,23,15,20,45,44,13,-8,22,24,27,26,33,26,3,-18,-4,21,24,27,23,9,-11,-19,-3,11,21,23,16,7,-9,-27,-11,4,13,14,4,-5,-17,-53,-34,-21,-11,-28,-14,-24,-43]];
  // MG[color][pt][sq]
  const MG = [[], []], EG = [[], []];
  for (let pt = 1; pt <= 6; pt++) {
    MG[0][pt] = new Int16Array(64); EG[0][pt] = new Int16Array(64); MG[1][pt] = new Int16Array(64); EG[1][pt] = new Int16Array(64);
    for (let s = 0; s < 64; s++) {
      MG[0][pt][s] = MG_VALUE[pt] + MG_PST[pt][s ^ 56]; EG[0][pt][s] = EG_VALUE[pt] + EG_PST[pt][s ^ 56];
      MG[1][pt][s] = MG_VALUE[pt] + MG_PST[pt][s]; EG[1][pt][s] = EG_VALUE[pt] + EG_PST[pt][s];
    }
  }
  const BISHOP_PAIR_MG = 30, BISHOP_PAIR_EG = 50, DOUBLED_PAWN_MG = -10, DOUBLED_PAWN_EG = -20;
  const ISOLATED_PAWN_MG = -12, ISOLATED_PAWN_EG = -15, PASSED_PAWN_EG = [0, 10, 15, 25, 45, 75, 120, 0];
  const ROOK_OPEN_FILE = 25, ROOK_SEMI_OPEN_FILE = 12, TEMPO = 12;
  const fdiv = (a, b) => Math.floor(a / b);
  const wCnt = new Int8Array(8), bCnt = new Int8Array(8), wMin = new Int8Array(8), bMax = new Int8Array(8);

  function evaluate(bd) {
    const sq = bd.sq;
    let mg = 0, eg = 0, phase = 0, wb = 0, bb = 0, anyPawn = false;
    const wNon = [0, 0], nonMat = [0, 0];
    wCnt.fill(0); bCnt.fill(0); wMin.fill(8); bMax.fill(-1);
    for (let s = 0; s < 64; s++) {
      const p = sq[s];
      if (!p) continue;
      if (p > 0) {
        mg += MG[0][p][s]; eg += EG[0][p][s]; phase += PHASE_INC[p];
        if (p === BISHOP) wb++;
        if (p === PAWN) { anyPawn = true; const f = s & 7, r = s >> 3; wCnt[f]++; if (r < wMin[f]) wMin[f] = r; }
        else if (p !== KING) nonMat[0] += MG_VALUE[p];
      } else {
        const t = -p;
        mg -= MG[1][t][s]; eg -= EG[1][t][s]; phase += PHASE_INC[t];
        if (t === BISHOP) bb++;
        if (t === PAWN) { anyPawn = true; const f = s & 7, r = s >> 3; bCnt[f]++; if (r > bMax[f]) bMax[f] = r; }
        else if (t !== KING) nonMat[1] += MG_VALUE[t];
      }
    }
    if (wb >= 2) { mg += BISHOP_PAIR_MG; eg += BISHOP_PAIR_EG; }
    if (bb >= 2) { mg -= BISHOP_PAIR_MG; eg -= BISHOP_PAIR_EG; }
    // pawn structure
    for (let f = 0; f < 8; f++) {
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
    for (let s = 0; s < 64; s++) {
      const p = sq[s];
      if (p === PAWN) {
        const f = s & 7, r = s >> 3; let passed = true;
        for (let ff = Math.max(0, f - 1); ff <= Math.min(7, f + 1); ff++) if (bMax[ff] > r) { passed = false; break; }
        if (passed) { eg += PASSED_PAWN_EG[r]; mg += PASSED_PAWN_EG[r] >> 1; }
      } else if (p === -PAWN) {
        const f = s & 7, r = s >> 3; let passed = true;
        for (let ff = Math.max(0, f - 1); ff <= Math.min(7, f + 1); ff++) if (wMin[ff] < r) { passed = false; break; }
        if (passed) { const rel = 7 - r; eg -= PASSED_PAWN_EG[rel]; mg -= PASSED_PAWN_EG[rel] >> 1; }
      } else if (p === ROOK || p === -ROOK) {
        const f = s & 7, sign = p > 0 ? 1 : -1, own = p > 0 ? wCnt[f] : bCnt[f];
        if (!wCnt[f] && !bCnt[f]) mg += sign * ROOK_OPEN_FILE;
        else if (!own) mg += sign * ROOK_SEMI_OPEN_FILE;
      }
    }
    if (phase > MAX_PHASE) phase = MAX_PHASE;
    let score = fdiv(mg * phase + eg * (MAX_PHASE - phase), MAX_PHASE);
    if (!anyPawn && Math.abs(nonMat[0] - nonMat[1]) < 400) score = fdiv(score, 8);
    return (bd.side === 0 ? score : -score) + TEMPO;
  }

  // ---------------------------------------------------------------- search.py
  const INF = 1000000, MATE = 100000, MATE_BOUND = MATE - 1000, MAX_PLY = 128;
  const EXACT = 0, LOWER = 1, UPPER = 2;
  const PIECE_VAL = [0, 100, 320, 330, 500, 900, 20000];
  const STOP = { stopped: true };

  class Searcher {
    constructor(ttBits) {
      this.ttSize = 1 << (ttBits || 20);
      this.ttKey = new Uint32Array(this.ttSize); this.ttLock = new Uint32Array(this.ttSize);
      this.ttScore = new Int32Array(this.ttSize); this.ttMove = new Int32Array(this.ttSize);
      this.ttDepth = new Int8Array(this.ttSize); this.ttFlag = new Int8Array(this.ttSize);
      this.history = [new Int32Array(4096), new Int32Array(4096)];
      this.onInfo = null;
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
    // limits: { movetime (ms), depth, nodes }
    search(board, limits) {
      const b = new Board(board.fen()); b.hashes = []; // fresh copy for searching
      this.stopFlag = false; this.nodes = 0; this.seldepth = 0; this.start = Date.now();
      const mt = limits.movetime ? Math.max(1, limits.movetime - 20) : 0;
      this.softDeadline = mt ? this.start + mt : 0; this.hardDeadline = mt ? this.start + mt : 0;
      this.nodeLimit = limits.nodes || 0;
      let maxDepth = limits.depth || MAX_PLY - 1;
      for (const h of this.history) for (let i = 0; i < 4096; i++) h[i] >>= 3;
      this.killers = []; for (let i = 0; i <= MAX_PLY; i++) this.killers.push([0, 0]);
      // repetition window: positions since the last irreversible move (keys as numbers h0 only is too weak; use pairs)
      const hs = board.hashes, n = hs.length;
      this.keyStack = [];
      for (let i = Math.max(0, n - 1 - board.half); i < n - 1; i++) { const [x, y] = hs[i].split(':'); this.keyStack.push(+x, +y); }
      const legal = b.legal();
      if (!legal.length) return { move: 0, score: 0 };
      let bestMove = legal[0], bestScore = 0, lastInfo = null;
      if (legal.length === 1 && !limits.depth) maxDepth = 1;
      for (let depth = 1; depth <= maxDepth; depth++) {
        let score;
        try {
          if (depth >= 4) {
            let window = 30, alpha = bestScore - window, beta = bestScore + window;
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
          while (b.stack.length) b.unmake();
          if (this.rootBest && this.rootBestScore > -INF && depth > 1) bestMove = this.rootBest;
          break;
        }
        bestMove = this.rootBest; bestScore = score;
        lastInfo = this.report(b, depth, bestScore);
        if (Math.abs(bestScore) >= MATE_BOUND && !limits.depth && MATE - Math.abs(bestScore) <= depth) break;
        if (this.softDeadline && Date.now() > this.start + (this.softDeadline - this.start) * 0.6) break;
      }
      return { move: bestMove, score: bestScore, info: lastInfo };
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
    order(b, moves, ttMove, ply) {
      const killers = this.killers[Math.min(ply, MAX_PLY)], hist = this.history[b.side], sq = b.sq;
      const scored = new Array(moves.length);
      for (let k = 0; k < moves.length; k++) {
        const m = moves[k]; let s;
        if (m === ttMove) s = 10000000;
        else {
          const to = mTo(m), victim = sq[to];
          if (victim) s = 1000000 + PIECE_VAL[Math.abs(victim)] * 10 - (PIECE_VAL[Math.abs(sq[mFrom(m)])] / 10 | 0);
          else if (mFlag(m) & FLAG_EP) s = 1000000 + 1000 - 10;
          else if (mPromo(m)) s = 950000 + mPromo(m);
          else if (m === killers[0]) s = 900000;
          else if (m === killers[1]) s = 800000;
          else s = hist[mFrom(m) * 64 + to];
        }
        scored[k] = [s, m];
      }
      scored.sort((x, y) => y[0] - x[0]);
      return scored;
    }
    root(b, depth, alpha, beta) {
      this.rootBest = 0; this.rootBestScore = -INF;
      const ti = this.ttGet(b), ttMove = ti >= 0 ? this.ttMove[ti] : 0;
      this.keyStack.push(b.h0, b.h1);
      let best = -INF; const orig = alpha;
      try {
        const ordered = this.order(b, b.legal(), ttMove, 0);
        for (let i = 0; i < ordered.length; i++) {
          const m = ordered[i][1]; let score;
          b.make(m);
          try {
            if (i === 0) score = -this.negamax(b, depth - 1, -beta, -alpha, 1, true);
            else {
              score = -this.negamax(b, depth - 1, -alpha - 1, -alpha, 1, true);
              if (alpha < score && score < beta) score = -this.negamax(b, depth - 1, -beta, -alpha, 1, true);
            }
          } finally { b.unmake(); }
          if (score > best) { best = score; this.rootBest = m; this.rootBestScore = score; }
          if (score > alpha) alpha = score;
          if (alpha >= beta) break;
        }
      } finally { this.keyStack.length -= 2; }
      this.ttPut(b, depth, orig < best && best < beta ? EXACT : best >= beta ? LOWER : UPPER, best, this.rootBest);
      return best;
    }
    isRepetition(b) {
      const ks = this.keyStack, n = ks.length / 2, lo = Math.max(0, n - b.half);
      for (let i = n - 2; i >= lo; i -= 2) if (ks[2 * i] === b.h0 && ks[2 * i + 1] === b.h1) return true;
      return false;
    }
    negamax(b, depth, alpha, beta, ply, canNull) {
      this.nodes++;
      if ((this.nodes & 2047) === 0) this.checkTime();
      if (ply > this.seldepth) this.seldepth = ply;
      if (b.half >= 100 || this.isRepetition(b)) return 0;
      if (ply >= MAX_PLY) return evaluate(b);
      alpha = Math.max(alpha, -MATE + ply); beta = Math.min(beta, MATE - ply - 1);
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
        if (depth <= 6 && staticEval - 90 * depth >= beta && Math.abs(beta) < MATE_BOUND) return staticEval;
        if (canNull && depth >= 3 && staticEval >= beta && this.hasPieces(b)) {
          const r = 3 + (depth / 6 | 0); let score;
          this.keyStack.push(b.h0, b.h1); b.makeNull();
          try { score = -this.negamax(b, depth - 1 - r, -beta, -beta + 1, ply + 1, false); }
          finally { b.unmakeNull(); this.keyStack.length -= 2; }
          if (score >= beta) return score >= MATE_BOUND ? beta : score;
        }
      }
      if (!ttMove && depth >= 5) depth--;
      const moves = b.legal();
      if (!moves.length) return inCheck ? -MATE + ply : 0;
      let futile = false;
      if (!inCheck && !pvNode && depth <= 3) {
        if (staticEval === null) staticEval = evaluate(b);
        futile = staticEval + 100 + 120 * depth <= alpha;
      }
      const ordered = this.order(b, moves, ttMove, ply);
      const orig = alpha; let best = -INF, bestMove = 0;
      this.keyStack.push(b.h0, b.h1);
      const quiets = [];
      try {
        for (let i = 0; i < ordered.length; i++) {
          const [s, m] = ordered[i];
          const quiet = !b.isCapture(m) && !mPromo(m);
          b.make(m);
          const givesCheck = b.inCheck();
          if (quiet && !givesCheck && best > -MATE_BOUND && i > 0) {
            if (futile || (!pvNode && depth <= 3 && i >= 4 + 4 * depth * depth)) { b.unmake(); continue; }
          }
          const nd = depth - 1; let score;
          try {
            if (i === 0) score = -this.negamax(b, nd, -beta, -alpha, ply + 1, true);
            else {
              let red = 0;
              if (depth >= 3 && i >= 3 && quiet && !inCheck && !givesCheck) {
                red = 1 + (i >= 8 ? 1 : 0) + (depth >= 8 ? 1 : 0);
                if (pvNode) red--;
                if (s >= 800000) red = Math.max(0, red - 1);
                red = Math.min(red, nd - 1);
                if (red < 0) red = 0;
              }
              score = -this.negamax(b, nd - red, -alpha - 1, -alpha, ply + 1, true);
              if (red && score > alpha) score = -this.negamax(b, nd, -alpha - 1, -alpha, ply + 1, true);
              if (alpha < score && score < beta) score = -this.negamax(b, nd, -beta, -alpha, ply + 1, true);
            }
          } finally { b.unmake(); }
          if (score > best) {
            best = score; bestMove = m;
            if (score > alpha) {
              alpha = score;
              if (score >= beta) {
                if (quiet) {
                  const k = this.killers[ply];
                  if (k[0] !== m) { k[1] = k[0]; k[0] = m; }
                  const h = this.history[b.side], bonus = depth * depth;
                  h[mFrom(m) * 64 + mTo(m)] += bonus;
                  for (const q of quiets) h[mFrom(q) * 64 + mTo(q)] -= bonus;
                }
                break;
              }
            }
          }
          if (quiet) quiets.push(m);
        }
      } finally { this.keyStack.length -= 2; }
      if (!bestMove) return alpha;
      let store = best;
      if (store >= MATE_BOUND) store += ply; else if (store <= -MATE_BOUND) store -= ply;
      this.ttPut(b, depth, orig < best && best < beta ? EXACT : best >= beta ? LOWER : UPPER, store, bestMove);
      return best;
    }
    hasPieces(b) {
      const sg = b.side ? -1 : 1;
      for (let s = 0; s < 64; s++) { const p = b.sq[s] * sg; if (p > PAWN && p < KING) return true; }
      return false;
    }
    qsearch(b, alpha, beta, ply) {
      this.nodes++;
      if ((this.nodes & 2047) === 0) this.checkTime();
      if (ply > this.seldepth) this.seldepth = ply;
      if (ply >= MAX_PLY) return evaluate(b);
      if (b.inCheck()) {
        const moves = b.legal();
        if (!moves.length) return -MATE + ply;
        let best = -INF;
        for (const [, m] of this.order(b, moves, 0, ply)) {
          b.make(m); let score;
          try { score = -this.qsearch(b, -beta, -alpha, ply + 1); } finally { b.unmake(); }
          if (score > best) { best = score; if (score > alpha) { alpha = score; if (score >= beta) break; } }
        }
        return best;
      }
      const stand = evaluate(b);
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;
      const scored = [], sq = b.sq, them = b.side ^ 1;
      for (const m of b.legal(true)) {
        const victim = Math.abs(sq[mTo(m)]) || PAWN, pr = mPromo(m);
        const gain = PIECE_VAL[victim] + (pr ? PIECE_VAL[pr] - 100 : 0);
        if (stand + gain + 200 < alpha) continue;
        const attacker = Math.abs(sq[mFrom(m)]);
        if (PIECE_VAL[attacker] > PIECE_VAL[victim] + 50 && b.attacked(mTo(m), them)) continue;
        scored.push([gain * 10 - (PIECE_VAL[attacker] / 10 | 0), m]);
      }
      scored.sort((x, y) => y[0] - x[0]);
      let best = stand;
      for (const [, m] of scored) {
        b.make(m); let score;
        try { score = -this.qsearch(b, -beta, -alpha, ply + 1); } finally { b.unmake(); }
        if (score > best) { best = score; if (score > alpha) { alpha = score; if (score >= beta) break; } }
      }
      return best;
    }
  }

  return { Board, Searcher, evaluate, uci, sqName, mFrom, mTo, mPromo, mFlag, mkMove, MATE, MATE_BOUND };
})();
if (typeof module !== 'undefined') module.exports = Stockfih;
