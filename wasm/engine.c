// Stockfih core in C, compiled to WebAssembly (clang --target=wasm32, no libc).
// A line-by-line port of web/engine.js: same board layout, move encoding, zobrist keys,
// evaluation and search, so a fixed-node search returns the same move and node count as the JS engine.
// Each search thread owns a Thread struct; the transposition table is shared (Lazy SMP).
#include <stdint.h>
typedef uint32_t u32; typedef int32_t i32; typedef int16_t i16; typedef int8_t i8; typedef uint8_t u8; typedef uint64_t u64; typedef int64_t i64;

#define EXPORT(name) __attribute__((export_name(#name)))
#define IMPORT(name) __attribute__((import_module("env"), import_name(#name)))
IMPORT(now) double host_now(void);
#ifdef TRACE
IMPORT(trace) void host_trace(u32 h, i32 depth, i32 alpha, i32 beta);
IMPORT(trace2) void host_trace2(u32 h, i32 m, i32 s);
#endif
IMPORT(info) void host_info(i32 depth, i32 seldepth, i32 score, double nodes, double ms, i32 *pv, i32 npv);

void *memset(void *d, int c, unsigned long n) { u8 *p = d; while (n--) *p++ = (u8)c; return d; }
void *memcpy(void *d, const void *s, unsigned long n) { u8 *p = d; const u8 *q = s; while (n--) *p++ = *q++; return d; }

enum { PAWN = 1, KNIGHT, BISHOP, ROOK, QUEEN, KING };
enum { FLAG_EP = 1, FLAG_CASTLE = 2, FLAG_DOUBLE = 4 };
#define MK(f, t, promo, flag) ((f) | ((t) << 6) | ((promo) << 12) | ((flag) << 15))
#define FILE_(s) ((s) & 7)
#define RANK_(s) ((s) >> 3)
static inline int iabs(int x) { return x < 0 ? -x : x; }
static inline int imax(int a, int b) { return a > b ? a : b; }
static inline int imin(int a, int b) { return a < b ? a : b; }
static inline int fdiv(int a, int b) { int q = a / b; if ((a % b) && ((a < 0) != (b < 0))) q--; return q; }

// ---------------------------------------------------------------- geometry (same order as engine.js)
static const i8 KN[8][2] = {{1, 2}, {2, 1}, {2, -1}, {1, -2}, {-1, -2}, {-2, -1}, {-2, 1}, {-1, 2}};
static const i8 KG[8][2] = {{1, 0}, {1, 1}, {0, 1}, {-1, 1}, {-1, 0}, {-1, -1}, {0, -1}, {1, -1}};
static const i8 DIAG[4][2] = {{1, 1}, {1, -1}, {-1, 1}, {-1, -1}}, ORTH[4][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
static u8 KNIGHT_T[64][9], KING_T[64][9];      // [0] = count
static u8 DIAG_R[64][4][8], ORTH_R[64][4][8];  // squares along each ray
static u8 DIAG_N[64][4], ORTH_N[64][4], DIAG_D[64], ORTH_D[64]; // ray lengths, number of non-empty rays

static u32 ZP0[13 * 64], ZP1[13 * 64], ZC0[16], ZC1[16], ZE0[8], ZE1[8], ZS0, ZS1;
static u8 CASTLE_MASK[64];
// Bitboard tables for attack tests. RAY dirs: 0 N, 1 E, 2 S, 3 W, 4 NE, 5 NW, 6 SE, 7 SW
// (0, 1, 4, 5 run towards higher squares, so their nearest blocker is the lowest set bit).
static u64 RAY[64][8], KNIGHT_BB[64], KING_BB[64], PAWN_ATK[2][64], BISHOP_BB[64], ROOK_BB[64];
static void initBitboards(void) {
  static const i8 RD[8][2] = {{0, 1}, {1, 0}, {0, -1}, {-1, 0}, {1, 1}, {-1, 1}, {1, -1}, {-1, -1}};
  for (int s = 0; s < 64; s++) {
    for (int d = 0; d < 8; d++) { u64 m = 0; int f = FILE_(s) + RD[d][0], r = RANK_(s) + RD[d][1]; while (f >= 0 && f < 8 && r >= 0 && r < 8) { m |= 1ull << (r * 8 + f); f += RD[d][0]; r += RD[d][1]; } RAY[s][d] = m; }
    ROOK_BB[s] = RAY[s][0] | RAY[s][1] | RAY[s][2] | RAY[s][3]; BISHOP_BB[s] = RAY[s][4] | RAY[s][5] | RAY[s][6] | RAY[s][7];
    u64 kn = 0, kg = 0;
    for (int k = 1; k <= KNIGHT_T[s][0]; k++) kn |= 1ull << KNIGHT_T[s][k];
    for (int k = 1; k <= KING_T[s][0]; k++) kg |= 1ull << KING_T[s][k];
    KNIGHT_BB[s] = kn; KING_BB[s] = kg;
    u64 w = 0, bl = 0; int f = FILE_(s), r = RANK_(s);
    if (r < 7) { if (f > 0) w |= 1ull << (s + 7); if (f < 7) w |= 1ull << (s + 9); }
    if (r > 0) { if (f > 0) bl |= 1ull << (s - 9); if (f < 7) bl |= 1ull << (s - 7); }
    PAWN_ATK[0][s] = w; PAWN_ATK[1][s] = bl;  // squares a pawn of that colour on s attacks
  }
}

static void jumps(const i8 d[8][2], u8 T[64][9]) {
  for (int s = 0; s < 64; s++) {
    int n = 0;
    for (int k = 0; k < 8; k++) { int f = FILE_(s) + d[k][0], r = RANK_(s) + d[k][1]; if (f >= 0 && f < 8 && r >= 0 && r < 8) T[s][1 + n++] = r * 8 + f; }
    T[s][0] = n;
  }
}
static void rays(const i8 d[4][2], u8 R[64][4][8], u8 N[64][4], u8 D[64]) {
  for (int s = 0; s < 64; s++) {
    int nd = 0;
    for (int k = 0; k < 4; k++) {
      int n = 0, f = FILE_(s) + d[k][0], r = RANK_(s) + d[k][1];
      while (f >= 0 && f < 8 && r >= 0 && r < 8) { R[s][nd][n++] = r * 8 + f; f += d[k][0]; r += d[k][1]; }
      if (n) N[s][nd++] = n;
    }
    D[s] = nd;
  }
}

// ---------------------------------------------------------------- evaluation tables (PeSTO, same as evaluate.py)
static const int MG_VALUE[7] = {0, 82, 337, 365, 477, 1025, 0}, EG_VALUE[7] = {0, 94, 281, 297, 512, 936, 0};
static const int PHASE_INC[7] = {0, 0, 1, 1, 2, 4, 0};
#define MAX_PHASE 24
static const i16 MG_PST[7][64] = {{0},
  {0,0,0,0,0,0,0,0,98,134,61,95,68,126,34,-11,-6,7,26,31,65,56,25,-20,-14,13,6,21,23,12,17,-23,-27,-2,-5,12,17,6,10,-25,-26,-4,-4,-10,3,3,33,-12,-35,-1,-20,-23,-15,24,38,-22,0,0,0,0,0,0,0,0},
  {-167,-89,-34,-49,61,-97,-15,-107,-73,-41,72,36,23,62,7,-17,-47,60,37,65,84,129,73,44,-9,17,19,53,37,69,18,22,-13,4,16,13,28,19,21,-8,-23,-9,12,10,19,17,25,-16,-29,-53,-12,-3,-1,18,-14,-19,-105,-21,-58,-33,-17,-28,-19,-23},
  {-29,4,-82,-37,-25,-42,7,-8,-26,16,-18,-13,30,59,18,-47,-16,37,43,40,35,50,37,-2,-4,5,19,50,37,37,7,-2,-6,13,13,26,34,12,10,4,0,15,15,15,14,27,18,10,4,15,16,0,7,21,33,1,-33,-3,-14,-21,-13,-12,-39,-21},
  {32,42,32,51,63,9,31,43,27,32,58,62,80,67,26,44,-5,19,26,36,17,45,61,16,-24,-11,7,26,24,35,-8,-20,-36,-26,-12,-1,9,-7,6,-23,-45,-25,-16,-17,3,0,-5,-33,-44,-16,-20,-9,-1,11,-6,-71,-19,-13,1,17,16,7,-37,-26},
  {-28,0,29,12,59,44,43,45,-24,-39,-5,1,-16,57,28,54,-13,-17,7,8,29,56,47,57,-27,-27,-16,-16,-1,17,-2,1,-9,-26,-9,-10,-2,-4,3,-3,-14,2,-11,-2,-5,2,14,5,-35,-8,11,2,8,15,-3,1,-1,-18,-9,10,-15,-25,-31,-50},
  {-65,23,16,-15,-56,-34,2,13,29,-1,-20,-7,-8,-4,-38,-29,-9,24,2,-16,-20,6,22,-22,-17,-20,-12,-27,-30,-25,-14,-36,-49,-1,-27,-39,-46,-44,-33,-51,-14,-14,-22,-46,-44,-30,-15,-27,1,7,-8,-64,-43,-16,9,8,-15,36,12,-54,8,-28,24,14}};
static const i16 EG_PST[7][64] = {{0},
  {0,0,0,0,0,0,0,0,178,173,158,134,147,132,165,187,94,100,85,67,56,53,82,84,32,24,13,5,-2,4,17,17,13,9,-3,-7,-7,-8,3,-1,4,7,-6,1,0,-5,-1,-8,13,8,8,10,13,0,2,-7,0,0,0,0,0,0,0,0},
  {-58,-38,-13,-28,-31,-27,-63,-99,-25,-8,-25,-2,-9,-25,-24,-52,-24,-20,10,9,-1,-9,-19,-41,-17,3,22,22,22,11,8,-18,-18,-6,16,25,16,17,4,-18,-23,-3,-1,15,10,-3,-20,-22,-42,-20,-10,-5,-2,-20,-23,-44,-29,-51,-23,-15,-22,-18,-50,-64},
  {-14,-21,-11,-8,-7,-9,-17,-24,-8,-4,7,-12,-3,-13,-4,-14,2,-8,0,-1,-2,6,0,4,-3,9,12,9,14,10,3,2,-6,3,13,19,7,10,-3,-9,-12,-3,8,10,13,3,-7,-15,-14,-18,-7,-1,4,-9,-15,-27,-23,-9,-23,-5,-9,-16,-5,-17},
  {13,10,18,15,12,12,8,5,11,13,13,11,-3,3,8,3,7,7,7,5,4,-3,-5,-3,4,3,13,1,2,1,-1,2,3,5,8,4,-5,-6,-8,-11,-4,0,-5,-1,-7,-12,-8,-16,-6,-6,0,2,-9,-9,-11,-3,-9,2,3,-1,-5,-13,4,-20},
  {-9,22,22,27,27,19,10,20,-17,20,32,41,58,25,30,0,-20,6,9,49,47,35,19,9,3,22,24,45,57,40,57,36,-18,28,19,47,31,34,39,23,-16,-27,15,6,9,17,10,5,-22,-23,-30,-16,-16,-23,-36,-32,-33,-28,-22,-43,-5,-32,-20,-41},
  {-74,-35,-18,-18,-11,15,4,-17,-12,17,14,17,17,38,23,11,10,17,23,15,20,45,44,13,-8,22,24,27,26,33,26,3,-18,-4,21,24,27,23,9,-11,-19,-3,11,21,23,16,7,-9,-27,-11,4,13,14,4,-5,-17,-53,-34,-21,-11,-28,-14,-24,-43}};
static i16 MG[2][7][64], EG[2][7][64];
#define BISHOP_PAIR_MG 30
#define BISHOP_PAIR_EG 50
#define DOUBLED_PAWN_MG (-10)
#define DOUBLED_PAWN_EG (-20)
#define ISOLATED_PAWN_MG (-12)
#define ISOLATED_PAWN_EG (-15)
static const int PASSED_PAWN_EG[8] = {0, 10, 15, 25, 45, 75, 120, 0};
#define ROOK_OPEN_FILE 25
#define ROOK_SEMI_OPEN_FILE 12
#define TEMPO 12

// ---------------------------------------------------------------- NNUE (format from the NNUE thread, see README)
#define NN_MAXH 512
#define QA 255
#define QB 64
#define NN_SCALE 400
static int nnH = 0;           // 0 = no net loaded, use the classical eval
static int nnHA = 0;          // accumulator lanes: H (SFN1) or H + 8 (SFN2: lane H is a piece-square value in quarter-cp)
static int nnPsq = 0, nnMul = 128;  // nnMul: output scale in 1/128ths, like setNetScale in engine.js
static i16 *nnW1, *nnB1, *nnW2; static i32 nnB2;

// ---------------------------------------------------------------- board
#define UNDO 512
typedef struct {
  u64 bb[13], occ;  // bitboards per piece code (p + 6) and all pieces, used for attack tests
  i8 sq[64], plist[13 * 16], pcount[13], pidx[64];
  i32 mg, eg, phase, nonMat[2], king[2];
  u32 h0, h1, ph0, ph1;
  i32 side, castle, ep, half, full, sp;
  i32 uMove[UNDO]; i8 uCap[UNDO], uCastle[UNDO], uEp[UNDO]; i16 uHalf[UNDO];
  u32 uH0[UNDO], uH1[UNDO], uP0[UNDO], uP1[UNDO];
  i16 *acc;  // NNUE accumulators: [UNDO][2][NN_MAXH], indexed by sp, null when no net
} Board;

static inline i16 *accAt(Board *b, int c) { return b->acc + ((b->sp * 2 + c) * NN_MAXH); }
static inline void nnAdd(Board *b, int p, int s, int sign) {
  if (!b->acc) return;
  int pt = p > 0 ? p : -p, white = p > 0, H = nnHA;
  int fw = ((white ? 0 : 1) * 6 + pt - 1) * 64 + s, fb = ((white ? 1 : 0) * 6 + pt - 1) * 64 + (s ^ 56);
  i16 *a = accAt(b, 0), *c = accAt(b, 1); const i16 *w = nnW1 + fw * H, *v = nnW1 + fb * H;
  if (sign > 0) { for (int j = 0; j < H; j++) { a[j] += w[j]; c[j] += v[j]; } }
  else { for (int j = 0; j < H; j++) { a[j] -= w[j]; c[j] -= v[j]; } }
}

// Copy the accumulators of the previous ply (sp - 1) to the new one (sp).
static inline void accPush(Board *b) {
  i16 *d = accAt(b, 0); const i16 *src = d - 2 * NN_MAXH;
  for (int j = 0; j < nnHA; j++) { d[j] = src[j]; d[NN_MAXH + j] = src[NN_MAXH + j]; }
}
static void bAdd(Board *b, int p, int s) {
  int c = p + 6;
  b->plist[c * 16 + b->pcount[c]] = s; b->pidx[s] = b->pcount[c]++; b->sq[s] = p;
  b->bb[c] |= 1ull << s; b->occ |= 1ull << s;
  int z = c * 64 + s; b->h0 ^= ZP0[z]; b->h1 ^= ZP1[z];
  if (p > 0) { b->mg += MG[0][p][s]; b->eg += EG[0][p][s]; b->phase += PHASE_INC[p]; if (p == PAWN) { b->ph0 ^= ZP0[z]; b->ph1 ^= ZP1[z]; } else if (p != KING) b->nonMat[0] += MG_VALUE[p]; else b->king[0] = s; }
  else { int t = -p; b->mg -= MG[1][t][s]; b->eg -= EG[1][t][s]; b->phase += PHASE_INC[t]; if (t == PAWN) { b->ph0 ^= ZP0[z]; b->ph1 ^= ZP1[z]; } else if (t != KING) b->nonMat[1] += MG_VALUE[t]; else b->king[1] = s; }
  nnAdd(b, p, s, 1);
}
static void bRemove(Board *b, int s) {
  int p = b->sq[s], c = p + 6, last = b->plist[c * 16 + --b->pcount[c]];
  b->plist[c * 16 + b->pidx[s]] = last; b->pidx[last] = b->pidx[s]; b->sq[s] = 0;
  b->bb[c] &= ~(1ull << s); b->occ &= ~(1ull << s);
  int z = c * 64 + s; b->h0 ^= ZP0[z]; b->h1 ^= ZP1[z];
  if (p > 0) { b->mg -= MG[0][p][s]; b->eg -= EG[0][p][s]; b->phase -= PHASE_INC[p]; if (p == PAWN) { b->ph0 ^= ZP0[z]; b->ph1 ^= ZP1[z]; } else if (p != KING) b->nonMat[0] -= MG_VALUE[p]; }
  else { int t = -p; b->mg += MG[1][t][s]; b->eg += EG[1][t][s]; b->phase -= PHASE_INC[t]; if (t == PAWN) { b->ph0 ^= ZP0[z]; b->ph1 ^= ZP1[z]; } else if (t != KING) b->nonMat[1] -= MG_VALUE[t]; }
  nnAdd(b, p, s, -1);
}
static void bShift(Board *b, int f, int t) {
  int p = b->sq[f], c = p + 6;
  b->plist[c * 16 + b->pidx[f]] = t; b->pidx[t] = b->pidx[f]; b->sq[t] = p; b->sq[f] = 0;
  { u64 x = (1ull << f) | (1ull << t); b->bb[c] ^= x; b->occ ^= x; }
  int zf = c * 64 + f, zt = c * 64 + t;
  u32 x0 = ZP0[zf] ^ ZP0[zt], x1 = ZP1[zf] ^ ZP1[zt];
  b->h0 ^= x0; b->h1 ^= x1;
  if (p > 0) { b->mg += MG[0][p][t] - MG[0][p][f]; b->eg += EG[0][p][t] - EG[0][p][f]; if (p == PAWN) { b->ph0 ^= x0; b->ph1 ^= x1; } else if (p == KING) b->king[0] = t; }
  else { int q = -p; b->mg -= MG[1][q][t] - MG[1][q][f]; b->eg -= EG[1][q][t] - EG[1][q][f]; if (q == PAWN) { b->ph0 ^= x0; b->ph1 ^= x1; } else if (q == KING) b->king[1] = t; }
  if (b->acc) { nnAdd(b, p, f, -1); nnAdd(b, p, t, 1); }
}

static int loadFen(Board *b, const char *fen) {
  i16 *acc = b->acc;
  memset(b, 0, sizeof(Board) - sizeof(i16 *));
  b->acc = acc;
  i8 init[64] = {0};
  const char *p = fen;
  int r = 7, f = 0;
  while (*p == ' ') p++;
  for (; *p && *p != ' '; p++) {
    char ch = *p;
    if (ch == '/') { r--; f = 0; }
    else if (ch >= '1' && ch <= '8') f += ch - '0';
    else {
      char lo = ch | 32; int t = lo == 'p' ? PAWN : lo == 'n' ? KNIGHT : lo == 'b' ? BISHOP : lo == 'r' ? ROOK : lo == 'q' ? QUEEN : lo == 'k' ? KING : 0;
      if (!t || r < 0 || f > 7) return 0;
      init[r * 8 + f] = (ch >= 'A' && ch <= 'Z') ? t : -t; f++;
    }
  }
  while (*p == ' ') p++;
  b->side = *p == 'b' ? 1 : 0; if (*p) p++;
  while (*p == ' ') p++;
  for (; *p && *p != ' '; p++) b->castle |= *p == 'K' ? 1 : *p == 'Q' ? 2 : *p == 'k' ? 4 : *p == 'q' ? 8 : 0;
  while (*p == ' ') p++;
  b->ep = -1;
  if (*p && *p != '-') { b->ep = (p[0] - 'a') + (p[1] - '1') * 8; p += 2; } else if (*p) p++;
  while (*p == ' ') p++;
  int half = 0; while (*p >= '0' && *p <= '9') half = half * 10 + (*p++ - '0');
  while (*p == ' ') p++;
  int full = 0; while (*p >= '0' && *p <= '9') full = full * 10 + (*p++ - '0');
  b->half = half; b->full = full ? full : 1;
  if (b->acc && nnH) {
    for (int c = 0; c < 2; c++) { i16 *a = accAt(b, c); for (int j = 0; j < nnHA; j++) a[j] = nnB1[j]; }
  }
  for (int s = 0; s < 64; s++) if (init[s]) bAdd(b, init[s], s);
  u32 a = b->h0 ^ ZC0[b->castle], c = b->h1 ^ ZC1[b->castle];
  if (b->ep >= 0) { a ^= ZE0[FILE_(b->ep)]; c ^= ZE1[FILE_(b->ep)]; }
  if (b->side) { a ^= ZS0; c ^= ZS1; }
  b->h0 = a; b->h1 = c;
  return 1;
}

static int attacked(const Board *b, int s, int by) {
  const u64 *bb = b->bb; u64 occ = b->occ;
  int sg = by == 0 ? 1 : -1;
  if (PAWN_ATK[by ^ 1][s] & bb[sg * PAWN + 6]) return 1;
  if (KNIGHT_BB[s] & bb[sg * KNIGHT + 6]) return 1;
  if (KING_BB[s] & bb[sg * KING + 6]) return 1;
  u64 q = bb[sg * QUEEN + 6], d = bb[sg * BISHOP + 6] | q, o = bb[sg * ROOK + 6] | q;
  if (d & BISHOP_BB[s]) {
    u64 r;
    r = RAY[s][4] & occ; if (r && ((1ull << __builtin_ctzll(r)) & d)) return 1;        // NE
    r = RAY[s][5] & occ; if (r && ((1ull << __builtin_ctzll(r)) & d)) return 1;        // NW
    r = RAY[s][6] & occ; if (r && ((1ull << (63 - __builtin_clzll(r))) & d)) return 1; // SE
    r = RAY[s][7] & occ; if (r && ((1ull << (63 - __builtin_clzll(r))) & d)) return 1; // SW
  }
  if (o & ROOK_BB[s]) {
    u64 r;
    r = RAY[s][0] & occ; if (r && ((1ull << __builtin_ctzll(r)) & o)) return 1;        // N
    r = RAY[s][1] & occ; if (r && ((1ull << __builtin_ctzll(r)) & o)) return 1;        // E
    r = RAY[s][2] & occ; if (r && ((1ull << (63 - __builtin_clzll(r))) & o)) return 1; // S
    r = RAY[s][3] & occ; if (r && ((1ull << (63 - __builtin_clzll(r))) & o)) return 1; // W
  }
  return 0;
}
static inline int inCheck(const Board *b) { return attacked(b, b->king[b->side], b->side ^ 1); }

static int gen(const Board *b, i32 *buf, int off, int capturesOnly) {
  const i8 *sq = b->sq, *pl = b->plist, *pc = b->pcount; int us = b->side, sg = us ? -1 : 1;
  int n = off;
  {
    int c = PAWN * sg + 6, dir = us ? -8 : 8, promoRank = us ? 1 : 6, startRank = us ? 6 : 1;
    for (int k = 0; k < pc[c]; k++) {
      int s = pl[c * 16 + k], r = s >> 3, f = s & 7, t = s + dir;
      if (!sq[t]) {
        if (r == promoRank) { buf[n++] = MK(s, t, QUEEN, 0); if (!capturesOnly) { buf[n++] = MK(s, t, KNIGHT, 0); buf[n++] = MK(s, t, ROOK, 0); buf[n++] = MK(s, t, BISHOP, 0); } }
        else if (!capturesOnly) { buf[n++] = s | (t << 6); if (r == startRank && !sq[t + dir]) buf[n++] = MK(s, t + dir, 0, FLAG_DOUBLE); }
      }
      for (int df = -1; df <= 1; df += 2) {
        if (f + df < 0 || f + df > 7) continue;
        int x = t + df;
        if (sq[x] * sg < 0) {
          if (r == promoRank) { buf[n++] = MK(s, x, QUEEN, 0); if (!capturesOnly) { buf[n++] = MK(s, x, KNIGHT, 0); buf[n++] = MK(s, x, ROOK, 0); buf[n++] = MK(s, x, BISHOP, 0); } }
          else buf[n++] = s | (x << 6);
        } else if (x == b->ep) buf[n++] = MK(s, x, 0, FLAG_EP);
      }
    }
  }
  for (int pt = KNIGHT; pt <= KING; pt += KING - KNIGHT) {
    int c = pt * sg + 6; u8 (*TT)[9] = pt == KNIGHT ? KNIGHT_T : KING_T;
    for (int k = 0; k < pc[c]; k++) {
      int s = pl[c * 16 + k]; const u8 *T = TT[s];
      for (int i = 1; i <= T[0]; i++) {
        int t = T[i], q = sq[t] * sg;
        if (q > 0 || (capturesOnly && !q)) continue;
        buf[n++] = s | (t << 6);
      }
    }
  }
  for (int pt = BISHOP; pt <= QUEEN; pt++) {
    int c = pt * sg + 6;
    for (int k = 0; k < pc[c]; k++) {
      int s = pl[c * 16 + k];
      for (int pass = 0; pass < 2; pass++) {
        if ((pass == 0 && pt == ROOK) || (pass == 1 && pt == BISHOP)) continue;
        int nd = pass == 0 ? DIAG_D[s] : ORTH_D[s];
        for (int d = 0; d < nd; d++) {
          const u8 *ray = pass == 0 ? DIAG_R[s][d] : ORTH_R[s][d]; int len = pass == 0 ? DIAG_N[s][d] : ORTH_N[s][d];
          for (int i = 0; i < len; i++) {
            int t = ray[i], q = sq[t] * sg;
            if (q > 0) break;
            if (q < 0) { buf[n++] = s | (t << 6); break; }
            if (!capturesOnly) buf[n++] = s | (t << 6);
          }
        }
      }
    }
  }
  if (!capturesOnly && b->castle) {
    int them = us ^ 1, cs = b->castle;
    if (us == 0 && b->king[0] == 4 && (cs & 3) && !attacked(b, 4, them)) {
      if ((cs & 1) && !sq[5] && !sq[6] && sq[7] == ROOK && !attacked(b, 5, them) && !attacked(b, 6, them)) buf[n++] = MK(4, 6, 0, FLAG_CASTLE);
      if ((cs & 2) && !sq[3] && !sq[2] && !sq[1] && sq[0] == ROOK && !attacked(b, 3, them) && !attacked(b, 2, them)) buf[n++] = MK(4, 2, 0, FLAG_CASTLE);
    } else if (us == 1 && b->king[1] == 60 && (cs & 12) && !attacked(b, 60, them)) {
      if ((cs & 4) && !sq[61] && !sq[62] && sq[63] == -ROOK && !attacked(b, 61, them) && !attacked(b, 62, them)) buf[n++] = MK(60, 62, 0, FLAG_CASTLE);
      if ((cs & 8) && !sq[59] && !sq[58] && !sq[57] && sq[56] == -ROOK && !attacked(b, 59, them) && !attacked(b, 58, them)) buf[n++] = MK(60, 58, 0, FLAG_CASTLE);
    }
  }
  return n - off;
}

static void unmake(Board *b);
static int make(Board *b, int m) {
  i8 *sq = b->sq; int f = m & 63, t = (m >> 6) & 63, fl = (m >> 15) & 7, promo = (m >> 12) & 7, us = b->side, sg = us ? -1 : 1;
  int p = sq[f], capSq = t;
  if (fl & FLAG_EP) capSq = t - 8 * sg;
  int cap = sq[capSq], i = b->sp++;
  b->uMove[i] = m; b->uCap[i] = cap; b->uCastle[i] = b->castle; b->uEp[i] = b->ep; b->uHalf[i] = b->half;
  b->uH0[i] = b->h0; b->uH1[i] = b->h1; b->uP0[i] = b->ph0; b->uP1[i] = b->ph1;
  if (b->acc) accPush(b);
  u32 a = b->h0 ^ ZC0[b->castle] ^ ZS0, c = b->h1 ^ ZC1[b->castle] ^ ZS1;
  if (b->ep >= 0) { a ^= ZE0[b->ep & 7]; c ^= ZE1[b->ep & 7]; }
  b->h0 = a; b->h1 = c;
  if (cap) bRemove(b, capSq);
  if (promo) { bRemove(b, f); bAdd(b, promo * sg, t); } else bShift(b, f, t);
  if (fl & FLAG_CASTLE) bShift(b, t > f ? f + 3 : f - 4, t > f ? f + 1 : f - 1);
  b->castle &= CASTLE_MASK[f] & CASTLE_MASK[t];
  b->ep = (fl & FLAG_DOUBLE) ? f + 8 * sg : -1;
  a = b->h0 ^ ZC0[b->castle]; c = b->h1 ^ ZC1[b->castle];
  if (b->ep >= 0) { a ^= ZE0[b->ep & 7]; c ^= ZE1[b->ep & 7]; }
  b->h0 = a; b->h1 = c;
  b->half = (cap || p * sg == PAWN) ? 0 : b->half + 1;
  if (us) b->full++;
  b->side ^= 1;
  if (attacked(b, b->king[us], us ^ 1)) { unmake(b); return 0; }
  return 1;
}
static void unmake(Board *b) {
  i16 *acc = b->acc; b->acc = 0;  // accumulators are restored by popping sp, not by reversing the updates
  int i = --b->sp, m = b->uMove[i], cap = b->uCap[i];
  b->side ^= 1;
  int us = b->side, sg = us ? -1 : 1, f = m & 63, t = (m >> 6) & 63, fl = (m >> 15) & 7;
  if (us) b->full--;
  if (fl & FLAG_CASTLE) bShift(b, t > f ? f + 1 : f - 1, t > f ? f + 3 : f - 4);
  if ((m >> 12) & 7) { bRemove(b, t); bAdd(b, PAWN * sg, f); } else bShift(b, t, f);
  if (cap) bAdd(b, cap, (fl & FLAG_EP) ? t - 8 * sg : t);
  b->castle = b->uCastle[i]; b->ep = b->uEp[i]; b->half = b->uHalf[i];
  b->h0 = b->uH0[i]; b->h1 = b->uH1[i]; b->ph0 = b->uP0[i]; b->ph1 = b->uP1[i];
  b->acc = acc;
}
static void makeNull(Board *b) {
  int i = b->sp++;
  b->uMove[i] = 0; b->uCastle[i] = b->castle; b->uEp[i] = b->ep; b->uHalf[i] = b->half; b->uH0[i] = b->h0; b->uH1[i] = b->h1;
  if (b->acc) accPush(b);
  u32 a = b->h0 ^ ZS0, c = b->h1 ^ ZS1;
  if (b->ep >= 0) { a ^= ZE0[b->ep & 7]; c ^= ZE1[b->ep & 7]; }
  b->ep = -1; b->half++; b->side ^= 1;
  b->h0 = a; b->h1 = c;
}
static void unmakeNull(Board *b) {
  int i = --b->sp;
  b->side ^= 1; b->ep = b->uEp[i]; b->half = b->uHalf[i]; b->h0 = b->uH0[i]; b->h1 = b->uH1[i];
}

// ---------------------------------------------------------------- evaluation
#define PT_BITS 15
#define PT_SIZE (1 << PT_BITS)
typedef struct { u32 k0, k1; i16 mg, eg; u8 wf, bf, ok, pad; } PawnEntry;

typedef struct Thread Thread;
static int pawnProbe(Thread *th, const Board *b);
static PawnEntry *pawnTable(Thread *th);

static int nnEvaluate(const Board *b) {
  const i16 *us = b->acc + (b->sp * 2 + b->side) * NN_MAXH, *them = b->acc + (b->sp * 2 + (b->side ^ 1)) * NN_MAXH;
  int H = nnH; i64 sum = 0;
  for (int j = 0; j < H; j++) { int x = us[j]; x = x < 0 ? 0 : x > QA ? QA : x; sum += (i64)(x * x) * nnW2[j]; }
  for (int j = 0; j < H; j++) { int x = them[j]; x = x < 0 ? 0 : x > QA ? QA : x; sum += (i64)(x * x) * nnW2[H + j]; }
  // trunc((sum/QA + B2) * SCALE / (QA*QB)) computed in float64 like the JS reference
  double v = ((double)sum / QA + nnB2) * NN_SCALE / (QA * QB);
  int e = (int)v;  // C cast truncates toward zero, same as Math.trunc
  if (nnPsq) e += (us[H] - them[H]) >> 2;
  e = (e * nnMul) >> 7;
  return e > 20000 ? 20000 : e < -20000 ? -20000 : e;
}

static int RULE50_FROM = 0, RULE50_DIV = 200, ENDGAME_SCALE = 1;
static int evaluate0(Thread *th, const Board *b);
static inline int sqColor(int q) { return ((q & 7) + (q >> 3)) & 1; }
// Endgame knowledge the net lacks: share of the score (out of 64) the stronger side st keeps.
// Same rules as endgameScale in web/engine.js.
static int endgameScale(const Board *b, int st) {
  int wk = st ^ 1, sg = st == 0 ? 1 : -1; const i8 *pc = b->pcount, *pl = b->plist;
  int sP = pc[sg * PAWN + 6], wP = pc[-sg * PAWN + 6];
  int sN = pc[sg * KNIGHT + 6], sB = pc[sg * BISHOP + 6], sR = pc[sg * ROOK + 6], sQ = pc[sg * QUEEN + 6];
  int wN = pc[-sg * KNIGHT + 6], wB = pc[-sg * BISHOP + 6], wR = pc[-sg * ROOK + 6], wQ = pc[-sg * QUEEN + 6];
  int sM = b->nonMat[st], wM = b->nonMat[wk];
  if (!sP && sM - wM <= MG_VALUE[BISHOP]) return sM < MG_VALUE[ROOK] ? 0 : wM <= MG_VALUE[BISHOP] ? 4 : 14;
  if (sP && sB && !sN && !sR && !sQ) {
    int c = sg * BISHOP + 6, col = -1, same = 1;
    for (int k = 0; k < sB; k++) { int cc = sqColor(pl[c * 16 + k]); if (col < 0) col = cc; else if (cc != col) same = 0; }
    int pcI = sg * PAWN + 6, f0 = pl[pcI * 16] & 7, oneFile = f0 == 0 || f0 == 7;
    for (int k = 1; k < sP && oneFile; k++) if ((pl[pcI * 16 + k] & 7) != f0) oneFile = 0;
    if (same && oneFile) {
      int qs = st == 0 ? 56 + f0 : f0, ks = b->king[wk];
      if (sqColor(qs) != col && imax(iabs((ks & 7) - (qs & 7)), iabs((ks >> 3) - (qs >> 3))) <= 1) return 0;
    }
  }
  if (sB == 1 && wB == 1 && !sN && !sR && !sQ && !wN && !wR && !wQ) {
    int a = pl[(sg * BISHOP + 6) * 16], z = pl[(-sg * BISHOP + 6) * 16];
    if (sqColor(a) != sqColor(z)) { int f = 16 + 8 * imax(0, sP - wP); return f > 64 ? 64 : f; }
  }
  return 64;
}
// Fade the score toward a draw as the 50-move counter grows, then apply endgame knowledge (same as web/engine.js).
static int evaluate(Thread *th, const Board *b) {
  int v = evaluate0(th, b);
  int r = b->half > RULE50_FROM ? v * (RULE50_DIV - b->half) / RULE50_DIV : v;
  if (b->phase <= 6 && r != 0 && ENDGAME_SCALE) r = r * endgameScale(b, r > 0 ? b->side : b->side ^ 1) / 64;
  return r;
}
static int evaluate0(Thread *th, const Board *b) {
  if (nnH && b->acc) return nnEvaluate(b);
  int mg = b->mg, eg = b->eg, phase = b->phase;
  const i8 *pc = b->pcount, *pl = b->plist;
  if (pc[BISHOP + 6] >= 2) { mg += BISHOP_PAIR_MG; eg += BISHOP_PAIR_EG; }
  if (pc[-BISHOP + 6] >= 2) { mg -= BISHOP_PAIR_MG; eg -= BISHOP_PAIR_EG; }
  PawnEntry *e = pawnTable(th) + pawnProbe(th, b);
  mg += e->mg; eg += e->eg;
  int wf = e->wf, bf = e->bf, all = wf | bf;
  for (int k = 0, c = ROOK + 6; k < pc[c]; k++) { int bit = 1 << (pl[c * 16 + k] & 7); if (!(all & bit)) mg += ROOK_OPEN_FILE; else if (!(wf & bit)) mg += ROOK_SEMI_OPEN_FILE; }
  for (int k = 0, c = -ROOK + 6; k < pc[c]; k++) { int bit = 1 << (pl[c * 16 + k] & 7); if (!(all & bit)) mg -= ROOK_OPEN_FILE; else if (!(bf & bit)) mg -= ROOK_SEMI_OPEN_FILE; }
  if (phase > MAX_PHASE) phase = MAX_PHASE;
  int score = fdiv(mg * phase + eg * (MAX_PHASE - phase), MAX_PHASE);
  if (!all && iabs(b->nonMat[0] - b->nonMat[1]) < 400) score = fdiv(score, 8);
  return (b->side == 0 ? score : -score) + TEMPO;
}

// ---------------------------------------------------------------- search
#define INF 1000000
#define MATE 100000
#define MATE_BOUND (MATE - 1000)
#define MAX_PLY 128
#define MB 256
enum { EXACT = 0, LOWER = 1, UPPER = 2 };
static const int PIECE_VAL[7] = {0, 100, 320, 330, 500, 900, 20000};

typedef struct { u32 key, lock; i32 score, move; i8 depth, flag; i16 pad; } TTEntry;
static TTEntry *tt; static u32 ttMask;
static volatile i32 *sharedStop;  // set by the main thread (Atomics) or by a worker that hits its limit

struct Thread {
  Board b;
  i32 history[2][4096], killers[(MAX_PLY + 1) * 2];
  i32 mb[(MAX_PLY + 2) * MB], sb[(MAX_PLY + 2) * MB], quiets[(MAX_PLY + 2) * MB];
  u32 keyStack[2 * (UNDO + MAX_PLY + 8)]; i32 ks;
  PawnEntry pawns[PT_SIZE];
  double nodes, start, softDeadline, hardDeadline, nodeLimit, softTime;
  i32 seldepth, stopped, rootBest, rootBestScore, rootSafe, id, reportInfo;
  i32 pvBuf[MAX_PLY];
  // results of the last search
  i32 bestMove, bestScore, depthDone;
};
static PawnEntry *pawnTable(Thread *th) { return th->pawns; }

static int pawnProbe(Thread *th, const Board *b) {
  int i = b->ph0 & (PT_SIZE - 1);
  PawnEntry *e = &th->pawns[i];
  if (e->ok && e->k0 == b->ph0 && e->k1 == b->ph1) return i;
  i8 wCnt[8] = {0}, bCnt[8] = {0}, wMin[8], bMax[8];
  for (int f = 0; f < 8; f++) { wMin[f] = 8; bMax[f] = -1; }
  const i8 *pl = b->plist; int cw = PAWN + 6, cb = -PAWN + 6, nw = b->pcount[cw], nb = b->pcount[cb];
  for (int k = 0; k < nw; k++) { int s = pl[cw * 16 + k], f = s & 7, r = s >> 3; wCnt[f]++; if (r < wMin[f]) wMin[f] = r; }
  for (int k = 0; k < nb; k++) { int s = pl[cb * 16 + k], f = s & 7, r = s >> 3; bCnt[f]++; if (r > bMax[f]) bMax[f] = r; }
  int mg = 0, eg = 0, wf = 0, bf = 0;
  for (int f = 0; f < 8; f++) {
    if (wCnt[f]) wf |= 1 << f;
    if (bCnt[f]) bf |= 1 << f;
    int wAdj = (f > 0 ? wCnt[f - 1] : 0) + (f < 7 ? wCnt[f + 1] : 0);
    int bAdj = (f > 0 ? bCnt[f - 1] : 0) + (f < 7 ? bCnt[f + 1] : 0);
    if (wCnt[f]) {
      if (wCnt[f] > 1) { mg += DOUBLED_PAWN_MG * (wCnt[f] - 1); eg += DOUBLED_PAWN_EG * (wCnt[f] - 1); }
      if (!wAdj) { mg += ISOLATED_PAWN_MG * wCnt[f]; eg += ISOLATED_PAWN_EG * wCnt[f]; }
    }
    if (bCnt[f]) {
      if (bCnt[f] > 1) { mg -= DOUBLED_PAWN_MG * (bCnt[f] - 1); eg -= DOUBLED_PAWN_EG * (bCnt[f] - 1); }
      if (!bAdj) { mg -= ISOLATED_PAWN_MG * bCnt[f]; eg -= ISOLATED_PAWN_EG * bCnt[f]; }
    }
  }
  for (int k = 0; k < nw; k++) {
    int s = pl[cw * 16 + k], f = s & 7, r = s >> 3, passed = 1;
    for (int ff = imax(0, f - 1); ff <= imin(7, f + 1); ff++) if (bMax[ff] > r) { passed = 0; break; }
    if (passed) { eg += PASSED_PAWN_EG[r]; mg += PASSED_PAWN_EG[r] >> 1; }
  }
  for (int k = 0; k < nb; k++) {
    int s = pl[cb * 16 + k], f = s & 7, r = s >> 3, passed = 1;
    for (int ff = imax(0, f - 1); ff <= imin(7, f + 1); ff++) if (wMin[ff] < r) { passed = 0; break; }
    if (passed) { int rel = 7 - r; eg -= PASSED_PAWN_EG[rel]; mg -= PASSED_PAWN_EG[rel] >> 1; }
  }
  e->k0 = b->ph0; e->k1 = b->ph1; e->mg = mg; e->eg = eg; e->wf = wf; e->bf = bf; e->ok = 1;
  return i;
}

// The lock word mixes in the entry's data, so an entry torn by two threads writing at once fails the check
// (the table is shared by Lazy SMP threads without locks). Single-threaded it behaves like key + lock.
static inline u32 ttCheck(const TTEntry *e) { return (u32)e->score * 0x9E3779B1u ^ (u32)e->move * 0x85EBCA77u ^ ((u32)(u8)e->depth << 8 | (u32)(u8)e->flag); }
static inline int ttGet(const Board *b, TTEntry *out) {
  *out = tt[b->h0 & ttMask];
  return out->key == b->h0 && (out->lock ^ ttCheck(out)) == b->h1 && (b->h0 | b->h1);
}
static inline void ttPut(const Board *b, int depth, int flag, int score, int move) {
  TTEntry *e = &tt[b->h0 & ttMask];
  TTEntry n; n.key = b->h0; n.depth = depth; n.flag = flag; n.score = score; n.move = move; n.pad = 0; n.lock = b->h1 ^ ttCheck(&n);
  *e = n;
}

static int checkTime(Thread *th) {
  if (*sharedStop) return th->stopped = 1;
  if (th->hardDeadline != 0 && host_now() >= th->hardDeadline) { *sharedStop = 1; return th->stopped = 1; }
  if (th->nodeLimit != 0 && th->nodes >= th->nodeLimit) { *sharedStop = 1; return th->stopped = 1; }
  return 0;
}

static void scoreMoves(Thread *th, int off, int n, int ttMove, int ply) {
  const Board *b = &th->b; i32 *mb = th->mb, *sb = th->sb; int k0 = th->killers[ply * 2], k1 = th->killers[ply * 2 + 1]; const i32 *hist = th->history[b->side]; const i8 *sq = b->sq;
  for (int k = off; k < off + n; k++) {
    int m = mb[k], s;
    if (m == ttMove) s = 10000000;
    else {
      int to = (m >> 6) & 63, victim = sq[to];
      if (victim) s = 1000000 + PIECE_VAL[iabs(victim)] * 10 - PIECE_VAL[iabs(sq[m & 63])] / 10;
      else if (m & (FLAG_EP << 15)) s = 1000000 + 1000 - 10;
      else if ((m >> 12) & 7) s = 950000 + ((m >> 12) & 7);
      else if (m == k0) s = 900000;
      else if (m == k1) s = 800000;
      else s = hist[(m & 63) * 64 + to];
    }
    sb[k] = s;
#ifdef TRACE
    host_trace2(b->h0, m, s);
#endif
  }
}
static inline void pick(Thread *th, int i, int end) {
  i32 *mb = th->mb, *sb = th->sb;
  int bi = i, bs = sb[i];
  for (int j = i + 1; j < end; j++) if (sb[j] > bs) { bs = sb[j]; bi = j; }
  if (bi != i) { int m = mb[i]; mb[i] = mb[bi]; mb[bi] = m; sb[bi] = sb[i]; sb[i] = bs; }
}
static int isRepetition(Thread *th) {
  const Board *b = &th->b; const u32 *ks = th->keyStack; int n = th->ks >> 1, lo = imax(0, n - b->half); u32 h0 = b->h0, h1 = b->h1;
  for (int i = n - 2; i >= lo; i -= 2) if (ks[2 * i] == h0 && ks[2 * i + 1] == h1) return 1;
  return 0;
}

static int qsearch(Thread *th, int alpha, int beta, int ply) {
  Board *b = &th->b;
  th->nodes++;
  if (((u64)th->nodes & 2047) == 0 && checkTime(th)) return 0;
  if (ply > th->seldepth) th->seldepth = ply;
  if (ply >= MAX_PLY) return evaluate(th, b);
  int off = ply * MB; i32 *mb = th->mb, *sb = th->sb;
  if (inCheck(b)) {
    int n = gen(b, mb, off, 0), end = off + n;
    scoreMoves(th, off, n, 0, ply);
    int best = -INF, legal = 0;
    for (int i = off; i < end; i++) {
      pick(th, i, end);
      if (!make(b, mb[i])) continue;
      legal++;
      int score = -qsearch(th, -beta, -alpha, ply + 1);
      unmake(b);
      if (th->stopped) return 0;
      if (score > best) { best = score; if (score > alpha) { alpha = score; if (score >= beta) break; } }
    }
    return legal ? best : -MATE + ply;
  }
  int stand = evaluate(th, b);
  if (stand >= beta) return stand;
  if (stand > alpha) alpha = stand;
  const i8 *sq = b->sq; int them = b->side ^ 1;
  int n = gen(b, mb, off, 1), end = off;
  for (int i = off; i < off + n; i++) {
    int m = mb[i], v = sq[(m >> 6) & 63], victim = v ? iabs(v) : PAWN, pr = (m >> 12) & 7;
    int gain = PIECE_VAL[victim] + (pr ? PIECE_VAL[pr] - 100 : 0);
    if (stand + gain + 200 < alpha) continue;
    int attacker = iabs(sq[m & 63]);
    if (PIECE_VAL[attacker] > PIECE_VAL[victim] + 50 && attacked(b, (m >> 6) & 63, them)) continue;
    mb[end] = m; sb[end] = gain * 10 - PIECE_VAL[attacker] / 10; end++;
  }
  int best = stand;
  for (int i = off; i < end; i++) {
    pick(th, i, end);
    if (!make(b, mb[i])) continue;
    int score = -qsearch(th, -beta, -alpha, ply + 1);
    unmake(b);
    if (th->stopped) return 0;
    if (score > best) { best = score; if (score > alpha) { alpha = score; if (score >= beta) break; } }
  }
  return best;
}

static int negamax(Thread *th, int depth, int alpha, int beta, int ply, int canNull) {
  Board *b = &th->b;
#ifdef TRACE
  host_trace(b->h0, depth, alpha, beta);
#endif
  th->nodes++;
  if (((u64)th->nodes & 2047) == 0 && checkTime(th)) return 0;
  if (ply > th->seldepth) th->seldepth = ply;
  if (b->half >= 100 || isRepetition(th)) return 0;
  if (ply >= MAX_PLY) return evaluate(th, b);
  if (alpha < -MATE + ply) alpha = -MATE + ply;
  if (beta > MATE - ply - 1) beta = MATE - ply - 1;
  if (alpha >= beta) return alpha;
  int inChk = inCheck(b);
  if (inChk) depth++;
  if (depth <= 0) return qsearch(th, alpha, beta, ply);
  int pvNode = beta - alpha > 1;
  TTEntry e; int ttMove = 0;
  if (ttGet(b, &e)) {
    ttMove = e.move;
    if (!pvNode && e.depth >= depth) {
      int s = e.score, fl = e.flag;
      if (s >= MATE_BOUND) s -= ply; else if (s <= -MATE_BOUND) s += ply;
      if (fl == EXACT) return s;
      if (fl == LOWER && s >= beta) return s;
      if (fl == UPPER && s <= alpha) return s;
    }
  }
  int staticEval = 0, haveEval = 0;
  if (!inChk && !pvNode) {
    staticEval = evaluate(th, b); haveEval = 1;
    if (depth <= 6 && staticEval - 90 * depth >= beta && iabs(beta) < MATE_BOUND) return staticEval;
    if (canNull && depth >= 3 && staticEval >= beta && b->nonMat[b->side]) {
      int r = 3 + depth / 6;
      th->keyStack[th->ks++] = b->h0; th->keyStack[th->ks++] = b->h1; makeNull(b);
      int score = -negamax(th, depth - 1 - r, -beta, -beta + 1, ply + 1, 0);
      unmakeNull(b); th->ks -= 2;
      if (th->stopped) return 0;
      if (score >= beta) return score >= MATE_BOUND ? beta : score;
    }
  }
  if (!ttMove && depth >= 5) depth--;
  int futile = 0;
  if (!inChk && !pvNode && depth <= 3) {
    if (!haveEval) { staticEval = evaluate(th, b); haveEval = 1; }
    futile = staticEval + 100 + 120 * depth <= alpha;
  }
  int off = ply * MB, n = gen(b, th->mb, off, 0), end = off + n;
  scoreMoves(th, off, n, ttMove, ply);
  int orig = alpha, best = -INF, bestMove = 0, legal = 0, nq = 0, qoff = ply * MB;
  i32 *quiets = th->quiets;
  th->keyStack[th->ks++] = b->h0; th->keyStack[th->ks++] = b->h1;
  for (int i = off; i < end; i++) {
    pick(th, i, end);
    int m = th->mb[i], s = th->sb[i];
    int quiet = !b->sq[(m >> 6) & 63] && !(m & (FLAG_EP << 15)) && !((m >> 12) & 7);
    if (!make(b, m)) continue;
    int idx = legal++;
    int givesCheck = inCheck(b);
    if (quiet && !givesCheck && best > -MATE_BOUND && idx > 0) {
      if (futile || (!pvNode && depth <= 3 && idx >= 4 + 4 * depth * depth)) { unmake(b); continue; }
    }
    int nd = depth - 1, score;
    if (idx == 0) score = -negamax(th, nd, -beta, -alpha, ply + 1, 1);
    else {
      int red = 0;
      if (depth >= 3 && idx >= 3 && quiet && !inChk && !givesCheck) {
        red = 1 + (idx >= 8 ? 1 : 0) + (depth >= 8 ? 1 : 0);
        if (pvNode) red--;
        if (s >= 800000) red = imax(0, red - 1);
        red = imin(red, nd - 1);
        if (red < 0) red = 0;
      }
      score = -negamax(th, nd - red, -alpha - 1, -alpha, ply + 1, 1);
      if (!th->stopped && red && score > alpha) score = -negamax(th, nd, -alpha - 1, -alpha, ply + 1, 1);
      if (!th->stopped && alpha < score && score < beta) score = -negamax(th, nd, -beta, -alpha, ply + 1, 1);
    }
    unmake(b);
    if (th->stopped) { th->ks -= 2; return 0; }
    if (score > best) {
      best = score; bestMove = m;
      if (score > alpha) {
        alpha = score;
        if (score >= beta) {
          if (quiet) {
            int kk = ply * 2;
            if (th->killers[kk] != m) { th->killers[kk + 1] = th->killers[kk]; th->killers[kk] = m; }
            i32 *h = th->history[b->side]; int bonus = depth * depth;
            h[(m & 63) * 64 + ((m >> 6) & 63)] += bonus;
            for (int q = 0; q < nq; q++) { int qm = quiets[qoff + q]; h[(qm & 63) * 64 + ((qm >> 6) & 63)] -= bonus; }
          }
          break;
        }
      }
    }
    if (quiet) quiets[qoff + nq++] = m;
  }
  th->ks -= 2;
  if (!legal) return inChk ? -MATE + ply : 0;
  if (!bestMove) return alpha;
  int store = best;
  if (store >= MATE_BOUND) store += ply; else if (store <= -MATE_BOUND) store -= ply;
  ttPut(b, depth, orig < best && best < beta ? EXACT : best >= beta ? LOWER : UPPER, store, bestMove);
  return best;
}

static int root(Thread *th, int depth, int alpha, int beta) {
  Board *b = &th->b;
  th->rootBest = 0; th->rootBestScore = -INF; th->rootSafe = 0;
  TTEntry e; int ttMove = ttGet(b, &e) ? e.move : 0;
  th->keyStack[th->ks++] = b->h0; th->keyStack[th->ks++] = b->h1;
  int best = -INF, orig = alpha;
  int off = 0, n = gen(b, th->mb, off, 0);
  scoreMoves(th, off, n, ttMove, 0);
  // Helper threads (Lazy SMP) search the root moves in a rotated order so they explore different trees.
  int legal = 0;
  for (int i = off; i < off + n; i++) {
    pick(th, i, off + n);
    int m = th->mb[i];
    if (!make(b, m)) continue;
    int score;
    if (legal++ == 0) score = -negamax(th, depth - 1, -beta, -alpha, 1, 1);
    else {
      score = -negamax(th, depth - 1, -alpha - 1, -alpha, 1, 1);
      if (!th->stopped && alpha < score && score < beta) score = -negamax(th, depth - 1, -beta, -alpha, 1, 1);
    }
    unmake(b);
    if (th->stopped) { th->ks -= 2; return 0; }
    if (score > best) { best = score; th->rootBest = m; th->rootBestScore = score; }
    // Only a move that beat alpha has an exact or lower-bound score; fail-low scores are upper bounds and
    // can't be compared, so an unfinished iteration may only play rootSafe (fix from the NNUE thread).
    if (score > alpha) { th->rootSafe = m; alpha = score; }
    if (alpha >= beta) break;
  }
  th->ks -= 2;
  ttPut(b, depth, orig < best && best < beta ? EXACT : best >= beta ? LOWER : UPPER, best, th->rootBest);
  return best;
}

// Makes and unmakes every pseudo-legal move like Board.legal() in engine.js. That also reorders the piece
// lists the same way, which keeps move order (and so node counts) identical to the JS engine.
static int isLegal(Board *b, int m) {
  i32 buf[256]; int n = gen(b, buf, 0, 0), found = 0;
  for (int i = 0; i < n; i++) if (make(b, buf[i])) { if (buf[i] == m) found = 1; unmake(b); }
  return found;
}
static int collectPv(Thread *th, int depth) {
  Board *b = &th->b; u32 seen0[MAX_PLY], seen1[MAX_PLY]; int made = 0;
  for (int k = 0; k < depth + 8 && k < MAX_PLY - 1; k++) {
    int dup = 0;
    for (int j = 0; j < made; j++) if (seen0[j] == b->h0 && seen1[j] == b->h1) { dup = 1; break; }
    if (dup) break;
    seen0[made] = b->h0; seen1[made] = b->h1;
    TTEntry e; if (!ttGet(b, &e) || !e.move) break;
    int m = e.move;
    if (!isLegal(b, m)) break;
    th->pvBuf[made++] = m; make(b, m);
  }
  for (int k = made; k > 0; k--) unmake(b);
  return made;
}

// ---------------------------------------------------------------- exported API
// Memory layout: the host allocates threads with alloc(); thread 0 is the main thread.
extern unsigned char __heap_base;
static u32 heapTop = 0;
static void *halloc(u32 size) {
  if (!heapTop) heapTop = ((u32)&__heap_base + 63) & ~63u;
  u32 p = heapTop; heapTop = (p + size + 63) & ~63u;
  u32 need = (heapTop + 65535) >> 16, have = __builtin_wasm_memory_size(0);
  if (need > have && __builtin_wasm_memory_grow(0, need - have) == (unsigned long)-1) return 0;
  return (void *)p;
}
static int ready = 0;
static i32 stopWord = 0;
EXPORT(init) void init(void) {
  if (ready) return;
  jumps(KN, KNIGHT_T); jumps(KG, KING_T);
  rays(DIAG, DIAG_R, DIAG_N, DIAG_D); rays(ORTH, ORTH_R, ORTH_N, ORTH_D);
  initBitboards();
  u32 seed = 0x9E3779B9u;
#define RND() (seed ^= seed << 13, seed ^= seed >> 17, seed ^= seed << 5, seed)
  for (int i = 0; i < 13 * 64; i++) { ZP0[i] = RND(); ZP1[i] = RND(); }
  for (int i = 0; i < 16; i++) { ZC0[i] = RND(); ZC1[i] = RND(); }
  for (int i = 0; i < 8; i++) { ZE0[i] = RND(); ZE1[i] = RND(); }
  ZS0 = RND(); ZS1 = RND();
  for (int s = 0; s < 64; s++) CASTLE_MASK[s] = 15;
  CASTLE_MASK[4] = 15 & ~3; CASTLE_MASK[0] = 15 & ~2; CASTLE_MASK[7] = 15 & ~1;
  CASTLE_MASK[60] = 15 & ~12; CASTLE_MASK[56] = 15 & ~8; CASTLE_MASK[63] = 15 & ~4;
  for (int pt = 1; pt <= 6; pt++) for (int s = 0; s < 64; s++) {
    MG[0][pt][s] = MG_VALUE[pt] + MG_PST[pt][s ^ 56]; EG[0][pt][s] = EG_VALUE[pt] + EG_PST[pt][s ^ 56];
    MG[1][pt][s] = MG_VALUE[pt] + MG_PST[pt][s]; EG[1][pt][s] = EG_VALUE[pt] + EG_PST[pt][s];
  }
  if (!sharedStop) sharedStop = &stopWord;
  ready = 1;
}
// Shared state (TT + stop word) lives at addresses the host passes to every instance, so workers
// that share one WebAssembly.Memory also share the table.
EXPORT(alloc) u32 alloc(u32 size) { return (u32)halloc(size); }
EXPORT(thread_size) u32 thread_size(void) { return sizeof(Thread); }
EXPORT(acc_size) u32 acc_size(void) { return sizeof(i16) * UNDO * 2 * NN_MAXH; }
EXPORT(set_shared) void set_shared(u32 ttPtr, u32 ttBits, u32 stopPtr) { tt = (TTEntry *)ttPtr; ttMask = (1u << ttBits) - 1; sharedStop = (volatile i32 *)stopPtr; }
EXPORT(tt_entry_size) u32 tt_entry_size(void) { return sizeof(TTEntry); }
EXPORT(new_game) void new_game(Thread *th) { memset(tt, 0, sizeof(TTEntry) * (ttMask + 1)); memset(th->history, 0, sizeof th->history); }
EXPORT(clear_thread) void clear_thread(Thread *th) { memset(th->history, 0, sizeof th->history); memset(th->pawns, 0, sizeof th->pawns); }
// NNUE: host copies the weight file into memory at ptr (see format in README) and points every instance at it.
EXPORT(set_net) int set_net(u32 ptr, u32 len) {
  if (!ptr) { nnH = 0; return 1; }
  const u8 *p = (const u8 *)ptr; u32 magic = p[0] | p[1] << 8 | p[2] << 16 | (u32)p[3] << 24, H = p[4] | p[5] << 8 | p[6] << 16 | (u32)p[7] << 24;
  if (magic != 0x314E4653u && magic != 0x324E4653u) return 0;  // SFN1 or SFN2 (SFN3 is not supported)
  u32 HA = magic == 0x324E4653u ? H + 8 : H;
  if (H == 0 || HA > NN_MAXH || len != 8 + 2 * (768 * HA + HA + 2 * H) + 4) return 0;
  nnW1 = (i16 *)(p + 8); nnB1 = nnW1 + 768 * HA; nnW2 = nnB1 + HA;
  const u8 *q = (const u8 *)(nnW2 + 2 * H); nnB2 = (i32)(q[0] | q[1] << 8 | q[2] << 16 | (u32)q[3] << 24);
  nnH = H; nnHA = HA; nnPsq = HA > H; return 1;
}
EXPORT(set_net_scale) void set_net_scale(i32 mul128) { nnMul = mul128; }
EXPORT(set_acc) void set_acc(Thread *th, u32 accPtr) { th->b.acc = (i16 *)accPtr; }

// Position: FEN string at fenPtr, plus the zobrist keys (h0,h1 pairs) of earlier positions for repetition detection.
EXPORT(set_position) int set_position(Thread *th, const char *fen, const u32 *keys, i32 nkeys) {
  if (!loadFen(&th->b, fen)) return 0;
  th->ks = 0;
  int lo = imax(0, nkeys - th->b.half);
  for (int i = lo; i < nkeys && th->ks < 2 * UNDO; i++) { th->keyStack[th->ks++] = keys[2 * i]; th->keyStack[th->ks++] = keys[2 * i + 1]; }
  return 1;
}
EXPORT(pos_key0) u32 pos_key0(Thread *th) { return th->b.h0; }
EXPORT(pos_key1) u32 pos_key1(Thread *th) { return th->b.h1; }
EXPORT(eval_pos) int eval_pos(Thread *th) { return evaluate(th, &th->b); }
EXPORT(get_pv) i32 *get_pv(Thread *th) { return th->pvBuf; }
EXPORT(perft) double perft(Thread *th, int depth) {
  if (!depth) return 1;
  i32 buf[256]; int n = gen(&th->b, buf, 0, 0); double total = 0;
  for (int i = 0; i < n; i++) if (make(&th->b, buf[i])) { total += perft(th, depth - 1); unmake(&th->b); }
  return total;
}

// Test helper: perft that checks at every node that the incrementally updated NNUE accumulators equal a
// full refresh. Returns the number of mismatching nodes.
static double nnBad;
static void nnPerft(Board *b, int depth) {
  if (b->acc && nnH) {
    for (int c = 0; c < 2; c++) {
      const i16 *a = accAt(b, c);
      for (int j = 0; j < nnHA; j++) {
        int v = nnB1[j];
        for (int s = 0; s < 64; s++) { int p = b->sq[s]; if (!p) continue; int pt = iabs(p), own = (p > 0) == (c == 0) ? 0 : 1; v += nnW1[((own * 6 + pt - 1) * 64 + (c ? s ^ 56 : s)) * nnHA + j]; }
        if ((i16)v != a[j]) { nnBad++; c = 2; break; }
      }
    }
  }
  if (!depth) return;
  i32 buf[256]; int n = gen(b, buf, 0, 0);
  for (int i = 0; i < n; i++) if (make(b, buf[i])) { nnPerft(b, depth - 1); unmake(b); }
  if (depth >= 2) { makeNull(b); nnPerft(b, depth - 2); unmakeNull(b); }
}
EXPORT(nn_perft_check) double nn_perft_check(Thread *th, int depth) { nnBad = 0; nnPerft(&th->b, depth); return nnBad; }

// Time management after each finished iteration of a clock search: same formula as timeFactor in engine.js.
typedef struct { i32 prevBest, prevScore, stable; double changes; } TimeMan;
static double timeFactor(TimeMan *tm, int depth, i32 move, i32 score) {
  if (depth >= 2 && move != tm->prevBest) { tm->changes += 1; tm->stable = 0; } else tm->stable++;
  double fall = depth >= 2 ? (double)imax(0, imin(250, tm->prevScore - score)) : 0;
  double f = (1 + tm->changes) * (1 + fall / 200) * (tm->stable >= 6 ? 0.65 : tm->stable >= 3 ? 0.85 : 1);
  f = f < 0.35 ? 0.35 : f > 3 ? 3 : f;
  tm->changes *= 0.5; tm->prevBest = move; tm->prevScore = score;
  return f;
}
// Soft time (ms) for the next search on this thread: a clock search where movetime is the hard cap.
// 0 (the default) = movetime is a fixed budget. search() clears it, so set it before every search.
EXPORT(set_soft) void set_soft(Thread *th, double soft) { th->softTime = soft; }

// Iterative deepening, same control flow as Searcher.search in engine.js.
// movetime/nodes 0 = unlimited. helper != 0 marks a Lazy SMP helper (no info output, never stops the others).
EXPORT(search) i32 search(Thread *th, double movetime, i32 maxDepthIn, double nodes, i32 helper) {
  Board *b = &th->b;
  th->stopped = 0; th->nodes = 0; th->seldepth = 0; th->start = host_now();
  double mt = movetime > 0 ? (movetime - 20 > 1 ? movetime - 20 : 1) : 0;
  th->softDeadline = mt ? th->start + mt : 0; th->hardDeadline = mt ? th->start + mt : 0;
  th->nodeLimit = nodes;
  double soft = mt && th->softTime > 0 ? (th->softTime < mt ? th->softTime : mt) : 0;
  th->softTime = 0;
  TimeMan tm = {0, 0, 0, 0};
  int maxDepth = maxDepthIn ? maxDepthIn : MAX_PLY - 1;
  for (int c = 0; c < 2; c++) for (int i = 0; i < 4096; i++) th->history[c][i] >>= 3;
  memset(th->killers, 0, sizeof th->killers);
  i32 legalBuf[256]; int nl = 0;
  { int n = gen(b, legalBuf, 0, 0); for (int i = 0; i < n; i++) if (make(b, legalBuf[i])) { legalBuf[nl++] = legalBuf[i]; unmake(b); } }
  th->depthDone = 0;
  if (!nl) { th->bestMove = 0; th->bestScore = 0; return 0; }
  int bestMove = legalBuf[0], bestScore = 0;
  if (nl == 1 && !maxDepthIn) maxDepth = 1;
  int ks0 = th->ks;
  int startDepth = 1 + (helper ? (th->id & 1) : 0);  // odd helpers start one ply deeper
  for (int depth = startDepth; depth <= maxDepth; depth++) {
    int score;
    if (depth >= 4) {
      int window = 30, alpha = bestScore - window, beta = bestScore + window;
      for (;;) {
        score = root(th, depth, alpha, beta);
        if (th->stopped) break;
        if (score <= alpha) { alpha = imax(-INF, alpha - window); window *= 2; }
        else if (score >= beta) { beta = imin(INF, beta + window); window *= 2; }
        else break;
        if (window > 1000) { alpha = -INF; beta = INF; }
      }
    } else score = root(th, depth, -INF, INF);
    if (th->stopped) {
      th->ks = ks0;
      if (th->rootSafe && depth > 1) bestMove = th->rootSafe;
      break;
    }
    bestMove = th->rootBest; bestScore = score; th->depthDone = depth;
    th->bestMove = bestMove; th->bestScore = bestScore;
    if (!helper) {
      double now = host_now();
      int npv = collectPv(th, depth);
      host_info(depth, th->seldepth, bestScore, th->nodes, now - th->start, th->pvBuf, npv);
    }
    if (iabs(bestScore) >= MATE_BOUND && !maxDepthIn && MATE - iabs(bestScore) <= depth) break;
    if (soft) { if (host_now() - th->start > soft * timeFactor(&tm, depth, bestMove, bestScore) * 0.6) break; }
    else if (th->softDeadline != 0 && host_now() > th->start + (th->softDeadline - th->start) * 0.6) break;
  }
  if (!helper) *sharedStop = 1;  // main thread done: tell helpers to stop
  th->bestMove = bestMove; th->bestScore = bestScore;
  return bestMove;
}
EXPORT(get_nodes) double get_nodes(Thread *th) { return th->nodes; }
EXPORT(get_score) i32 get_score(Thread *th) { return th->bestScore; }
EXPORT(get_depth) i32 get_depth(Thread *th) { return th->depthDone; }
EXPORT(get_seldepth) i32 get_seldepth(Thread *th) { return th->seldepth; }
EXPORT(set_thread_id) void set_thread_id(Thread *th, i32 id) { th->id = id; }
EXPORT(stop_ptr) u32 stop_ptr(void) { return (u32)sharedStop; }
