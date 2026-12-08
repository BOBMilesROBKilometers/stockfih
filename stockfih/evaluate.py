"""Handcrafted evaluation: tapered material + piece-square tables (PeSTO values)
plus a few cheap positional terms.

Scores are in centipawns from the side to move's point of view.
"""
import chess

PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING = range(1, 7)

MG_VALUE = [0, 82, 337, 365, 477, 1025, 0]
EG_VALUE = [0, 94, 281, 297, 512, 936, 0]
PHASE_INC = [0, 0, 1, 1, 2, 4, 0]
MAX_PHASE = 24

# Tables are written rank 8 first (as seen from White), index with sq ^ 56 for White.
_MG_PST = {
    PAWN: [
        0, 0, 0, 0, 0, 0, 0, 0,
        98, 134, 61, 95, 68, 126, 34, -11,
        -6, 7, 26, 31, 65, 56, 25, -20,
        -14, 13, 6, 21, 23, 12, 17, -23,
        -27, -2, -5, 12, 17, 6, 10, -25,
        -26, -4, -4, -10, 3, 3, 33, -12,
        -35, -1, -20, -23, -15, 24, 38, -22,
        0, 0, 0, 0, 0, 0, 0, 0],
    KNIGHT: [
        -167, -89, -34, -49, 61, -97, -15, -107,
        -73, -41, 72, 36, 23, 62, 7, -17,
        -47, 60, 37, 65, 84, 129, 73, 44,
        -9, 17, 19, 53, 37, 69, 18, 22,
        -13, 4, 16, 13, 28, 19, 21, -8,
        -23, -9, 12, 10, 19, 17, 25, -16,
        -29, -53, -12, -3, -1, 18, -14, -19,
        -105, -21, -58, -33, -17, -28, -19, -23],
    BISHOP: [
        -29, 4, -82, -37, -25, -42, 7, -8,
        -26, 16, -18, -13, 30, 59, 18, -47,
        -16, 37, 43, 40, 35, 50, 37, -2,
        -4, 5, 19, 50, 37, 37, 7, -2,
        -6, 13, 13, 26, 34, 12, 10, 4,
        0, 15, 15, 15, 14, 27, 18, 10,
        4, 15, 16, 0, 7, 21, 33, 1,
        -33, -3, -14, -21, -13, -12, -39, -21],
    ROOK: [
        32, 42, 32, 51, 63, 9, 31, 43,
        27, 32, 58, 62, 80, 67, 26, 44,
        -5, 19, 26, 36, 17, 45, 61, 16,
        -24, -11, 7, 26, 24, 35, -8, -20,
        -36, -26, -12, -1, 9, -7, 6, -23,
        -45, -25, -16, -17, 3, 0, -5, -33,
        -44, -16, -20, -9, -1, 11, -6, -71,
        -19, -13, 1, 17, 16, 7, -37, -26],
    QUEEN: [
        -28, 0, 29, 12, 59, 44, 43, 45,
        -24, -39, -5, 1, -16, 57, 28, 54,
        -13, -17, 7, 8, 29, 56, 47, 57,
        -27, -27, -16, -16, -1, 17, -2, 1,
        -9, -26, -9, -10, -2, -4, 3, -3,
        -14, 2, -11, -2, -5, 2, 14, 5,
        -35, -8, 11, 2, 8, 15, -3, 1,
        -1, -18, -9, 10, -15, -25, -31, -50],
    KING: [
        -65, 23, 16, -15, -56, -34, 2, 13,
        29, -1, -20, -7, -8, -4, -38, -29,
        -9, 24, 2, -16, -20, 6, 22, -22,
        -17, -20, -12, -27, -30, -25, -14, -36,
        -49, -1, -27, -39, -46, -44, -33, -51,
        -14, -14, -22, -46, -44, -30, -15, -27,
        1, 7, -8, -64, -43, -16, 9, 8,
        -15, 36, 12, -54, 8, -28, 24, 14],
}
_EG_PST = {
    PAWN: [
        0, 0, 0, 0, 0, 0, 0, 0,
        178, 173, 158, 134, 147, 132, 165, 187,
        94, 100, 85, 67, 56, 53, 82, 84,
        32, 24, 13, 5, -2, 4, 17, 17,
        13, 9, -3, -7, -7, -8, 3, -1,
        4, 7, -6, 1, 0, -5, -1, -8,
        13, 8, 8, 10, 13, 0, 2, -7,
        0, 0, 0, 0, 0, 0, 0, 0],
    KNIGHT: [
        -58, -38, -13, -28, -31, -27, -63, -99,
        -25, -8, -25, -2, -9, -25, -24, -52,
        -24, -20, 10, 9, -1, -9, -19, -41,
        -17, 3, 22, 22, 22, 11, 8, -18,
        -18, -6, 16, 25, 16, 17, 4, -18,
        -23, -3, -1, 15, 10, -3, -20, -22,
        -42, -20, -10, -5, -2, -20, -23, -44,
        -29, -51, -23, -15, -22, -18, -50, -64],
    BISHOP: [
        -14, -21, -11, -8, -7, -9, -17, -24,
        -8, -4, 7, -12, -3, -13, -4, -14,
        2, -8, 0, -1, -2, 6, 0, 4,
        -3, 9, 12, 9, 14, 10, 3, 2,
        -6, 3, 13, 19, 7, 10, -3, -9,
        -12, -3, 8, 10, 13, 3, -7, -15,
        -14, -18, -7, -1, 4, -9, -15, -27,
        -23, -9, -23, -5, -9, -16, -5, -17],
    ROOK: [
        13, 10, 18, 15, 12, 12, 8, 5,
        11, 13, 13, 11, -3, 3, 8, 3,
        7, 7, 7, 5, 4, -3, -5, -3,
        4, 3, 13, 1, 2, 1, -1, 2,
        3, 5, 8, 4, -5, -6, -8, -11,
        -4, 0, -5, -1, -7, -12, -8, -16,
        -6, -6, 0, 2, -9, -9, -11, -3,
        -9, 2, 3, -1, -5, -13, 4, -20],
    QUEEN: [
        -9, 22, 22, 27, 27, 19, 10, 20,
        -17, 20, 32, 41, 58, 25, 30, 0,
        -20, 6, 9, 49, 47, 35, 19, 9,
        3, 22, 24, 45, 57, 40, 57, 36,
        -18, 28, 19, 47, 31, 34, 39, 23,
        -16, -27, 15, 6, 9, 17, 10, 5,
        -22, -23, -30, -16, -16, -23, -36, -32,
        -33, -28, -22, -43, -5, -32, -20, -41],
    KING: [
        -74, -35, -18, -18, -11, 15, 4, -17,
        -12, 17, 14, 17, 17, 38, 23, 11,
        10, 17, 23, 15, 20, 45, 44, 13,
        -8, 22, 24, 27, 26, 33, 26, 3,
        -18, -4, 21, 24, 27, 23, 9, -11,
        -19, -3, 11, 21, 23, 16, 7, -9,
        -27, -11, 4, 13, 14, 4, -5, -17,
        -53, -34, -21, -11, -28, -14, -24, -43],
}

# Precomputed [color][piece][square] -> value + pst, square in python-chess numbering (a1 = 0).
MG = [[[0] * 64 for _ in range(7)] for _ in range(2)]
EG = [[[0] * 64 for _ in range(7)] for _ in range(2)]
for _pt in range(1, 7):
    for _sq in range(64):
        MG[chess.WHITE][_pt][_sq] = MG_VALUE[_pt] + _MG_PST[_pt][_sq ^ 56]
        EG[chess.WHITE][_pt][_sq] = EG_VALUE[_pt] + _EG_PST[_pt][_sq ^ 56]
        MG[chess.BLACK][_pt][_sq] = MG_VALUE[_pt] + _MG_PST[_pt][_sq]
        EG[chess.BLACK][_pt][_sq] = EG_VALUE[_pt] + _EG_PST[_pt][_sq]

BISHOP_PAIR_MG, BISHOP_PAIR_EG = 30, 50
DOUBLED_PAWN_MG, DOUBLED_PAWN_EG = -10, -20
ISOLATED_PAWN_MG, ISOLATED_PAWN_EG = -12, -15
PASSED_PAWN_EG = [0, 10, 15, 25, 45, 75, 120, 0]  # by relative rank
ROOK_OPEN_FILE = 25
ROOK_SEMI_OPEN_FILE = 12
TEMPO = 12

_FILE_MASKS = [chess.BB_FILES[f] for f in range(8)]
_ADJ_FILES = [
    (chess.BB_FILES[f - 1] if f > 0 else 0) | (chess.BB_FILES[f + 1] if f < 7 else 0)
    for f in range(8)
]


def _front_span(color, sq):
    """Squares in front of sq on its file and adjacent files (for passed-pawn test)."""
    f, r = chess.square_file(sq), chess.square_rank(sq)
    files = _FILE_MASKS[f] | _ADJ_FILES[f]
    if color == chess.WHITE:
        ranks = 0
        for rr in range(r + 1, 8):
            ranks |= chess.BB_RANKS[rr]
    else:
        ranks = 0
        for rr in range(0, r):
            ranks |= chess.BB_RANKS[rr]
    return files & ranks


PASSED_MASK = [[_front_span(c, sq) for sq in range(64)] for c in (chess.BLACK, chess.WHITE)]

# Pawn-structure cache: pawn bitboards rarely change, so cache (white_pawns, black_pawns).
_pawn_cache = {}


def _pawn_structure(wp, bp):
    key = (wp, bp)
    hit = _pawn_cache.get(key)
    if hit is not None:
        return hit
    mg = eg = 0
    for color, own, opp, sign in ((chess.WHITE, wp, bp, 1), (chess.BLACK, bp, wp, -1)):
        for f in range(8):
            n = chess.popcount(own & _FILE_MASKS[f])
            if n:
                if n > 1:
                    mg += sign * DOUBLED_PAWN_MG * (n - 1)
                    eg += sign * DOUBLED_PAWN_EG * (n - 1)
                if not own & _ADJ_FILES[f]:
                    mg += sign * ISOLATED_PAWN_MG * n
                    eg += sign * ISOLATED_PAWN_EG * n
        for sq in chess.scan_forward(own):
            if not opp & PASSED_MASK[color][sq]:
                rel = chess.square_rank(sq) if color == chess.WHITE else 7 - chess.square_rank(sq)
                eg += sign * PASSED_PAWN_EG[rel]
                mg += sign * (PASSED_PAWN_EG[rel] // 2)
    res = (mg, eg)
    if len(_pawn_cache) > 200_000:
        _pawn_cache.clear()
    _pawn_cache[key] = res
    return res


def evaluate(board: chess.Board) -> int:
    mg = eg = 0
    phase = 0
    occ_w = board.occupied_co[chess.WHITE]
    occ_b = board.occupied_co[chess.BLACK]
    for pt, bb in ((PAWN, board.pawns), (KNIGHT, board.knights), (BISHOP, board.bishops),
                   (ROOK, board.rooks), (QUEEN, board.queens), (KING, board.kings)):
        mgw, egw = MG[chess.WHITE][pt], EG[chess.WHITE][pt]
        mgb, egb = MG[chess.BLACK][pt], EG[chess.BLACK][pt]
        w = bb & occ_w
        b = bb & occ_b
        for sq in chess.scan_forward(w):
            mg += mgw[sq]
            eg += egw[sq]
        for sq in chess.scan_forward(b):
            mg -= mgb[sq]
            eg -= egb[sq]
        if PHASE_INC[pt]:
            phase += PHASE_INC[pt] * chess.popcount(bb)

    wb = board.bishops & occ_w
    bb_ = board.bishops & occ_b
    if wb & (wb - 1):
        mg += BISHOP_PAIR_MG
        eg += BISHOP_PAIR_EG
    if bb_ & (bb_ - 1):
        mg -= BISHOP_PAIR_MG
        eg -= BISHOP_PAIR_EG

    wp = board.pawns & occ_w
    bp = board.pawns & occ_b
    pmg, peg = _pawn_structure(wp, bp)
    mg += pmg
    eg += peg

    all_pawns = wp | bp
    for color, own_p, sign in ((chess.WHITE, wp, 1), (chess.BLACK, bp, -1)):
        rooks = board.rooks & board.occupied_co[color]
        for sq in chess.scan_forward(rooks):
            fm = _FILE_MASKS[sq & 7]
            if not all_pawns & fm:
                mg += sign * ROOK_OPEN_FILE
            elif not own_p & fm:
                mg += sign * ROOK_SEMI_OPEN_FILE

    if phase > MAX_PHASE:
        phase = MAX_PHASE
    score = (mg * phase + eg * (MAX_PHASE - phase)) // MAX_PHASE

    # Scale down drawish endings: no pawns and a minor-piece-or-less advantage.
    if not all_pawns:
        wmat = sum(MG_VALUE[pt] * chess.popcount(board.pieces_mask(pt, chess.WHITE)) for pt in range(2, 6))
        bmat = sum(MG_VALUE[pt] * chess.popcount(board.pieces_mask(pt, chess.BLACK)) for pt in range(2, 6))
        if abs(wmat - bmat) < 400:
            score //= 8

    return (score if board.turn == chess.WHITE else -score) + TEMPO
