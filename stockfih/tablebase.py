"""Endgame tablebases for the Python engine.

Two sources, both optional:
  * Syzygy files (the standard format, e.g. the 3-4-5 piece set from tablebase.sesse.net or
    syzygy-tables.info), read with python-chess. Set the UCI option SyzygyPath to the folder.
  * Stockfih's own distance-to-mate tables for every ending with up to 4 pieces, made by
    web/build_tables.js (web/tb/<sig>.bin.gz). Used by default when that folder exists.

Scores follow search.py: mate in n plies from the root = MATE - n.
"""
import gzip
import os

import chess

ILL = -128
MAX_PIECES_OWN = 4
LETTERS = " PNBRQK"
ORDER = "KQRBNP"
WORTH = {"K": 0, "Q": 9, "R": 5, "B": 3, "N": 3, "P": 1}

# Same symmetry tables and indexing as web/tablebase.js.
TR = []
for t in range(8):
    m = []
    for s in range(64):
        f, r = s & 7, s >> 3
        if t & 4:
            f, r = r, f
        if t & 1:
            f = 7 - f
        if t & 2:
            r = 7 - r
        m.append(r * 8 + f)
    TR.append(m)
TRI_IDX = [-1] * 64
_n = 0
for s in range(64):
    if (s & 7) <= 3 and (s >> 3) <= (s & 7):
        TRI_IDX[s] = _n
        _n += 1
KT = [next(t for t in range(8) if TRI_IDX[TR[t][s]] >= 0) for s in range(64)]
HALF_IDX = [-1] * 64
_n = 0
for s in range(64):
    if (s & 7) <= 3:
        HALF_IDX[s] = _n
        _n += 1


def sig_of(codes):
    """Canonical material key, stronger side first, e.g. 'KQvKR'. Returns (sig, flip)."""
    w = "".join(sorted((LETTERS[c] for c in codes if c > 0), key=ORDER.index))
    b = "".join(sorted((LETTERS[-c] for c in codes if c < 0), key=ORDER.index))
    vw, vb = sum(WORTH[x] for x in w), sum(WORTH[x] for x in b)
    flip = vw < vb or (vw == vb and (len(w) < len(b) or (len(w) == len(b) and w < b)))
    return (b + "v" + w, True) if flip else (w + "v" + b, False)


def codes_of(sig):
    w, b = sig.split("v")
    return [6, -6] + [LETTERS.index(c) for c in w[1:]] + [-LETTERS.index(c) for c in b[1:]]


class OwnTables:
    """Reader for Stockfih's .bin.gz tables (loaded lazily, kept in memory)."""

    def __init__(self, folder):
        self.folder = folder
        self.tables = {}

    def _table(self, sig):
        if sig not in self.tables:
            path = os.path.join(self.folder, sig + ".bin.gz")
            if not os.path.exists(path):
                self.tables[sig] = None
            else:
                codes = codes_of(sig)
                with gzip.open(path, "rb") as fh:
                    self.tables[sig] = (codes, any(abs(c) == 1 for c in codes), fh.read())
        return self.tables[sig]

    def probe(self, board):
        """Stored value for the side to move (see web/tablebase.js) or None."""
        pieces = [(sq, (1 if p.color else -1) * p.piece_type) for sq, p in board.piece_map().items()]
        if len(pieces) > MAX_PIECES_OWN:
            return None
        if len(pieces) == 2:
            return 0
        sig, flip = sig_of([c for _, c in pieces])
        t = self._table(sig)
        if t is None:
            return None
        codes, pawns, data = t
        used = [False] * len(pieces)
        sqs = []
        for want in codes:
            for j, (sq, c) in enumerate(pieces):
                if not used[j] and (-c if flip else c) == want:
                    used[j] = True
                    sqs.append(sq ^ 56 if flip else sq)
                    break
        side = (0 if board.turn == chess.WHITE else 1) ^ (1 if flip else 0)
        if pawns:
            tr = TR[1 if (sqs[0] & 7) > 3 else 0]
            i = HALF_IDX[tr[sqs[0]]]
        else:
            tr = TR[KT[sqs[0]]]
            i = TRI_IDX[tr[sqs[0]]]
        for s in sqs[1:]:
            i = i * 64 + tr[s]
        v = data[i * 2 + side]
        return v - 256 if v > 127 else v


class Tablebases:
    def __init__(self, own_folder=None, syzygy_path=None):
        self.own = OwnTables(own_folder) if own_folder and os.path.isdir(own_folder) else None
        self.syzygy = None
        self.syzygy_max = 0
        if syzygy_path:
            self.set_syzygy(syzygy_path)
        self.hits = 0

    def set_syzygy(self, path):
        import chess.syzygy
        if self.syzygy:
            self.syzygy.close()
            self.syzygy = None
            self.syzygy_max = 0
        paths = [p for p in path.split(os.pathsep) if p and os.path.isdir(p)]
        if not paths:
            return
        tb = chess.syzygy.Tablebase()
        for p in paths:
            tb.add_directory(p)
        self.syzygy = tb
        self.syzygy_max = max(
            (sum(len(part) for part in name.split("v")) for name in tb.wdl), default=0)

    @property
    def max_pieces(self):
        return max(self.syzygy_max, MAX_PIECES_OWN if self.own else 0)

    def score(self, board, ply, mate, tb_win):
        """Search score for the side to move, or None if no table covers the position."""
        if board.castling_rights or board.ep_square is not None:
            return None
        n = chess.popcount(board.occupied)
        if n > self.max_pieces:
            return None
        if self.own and n <= MAX_PIECES_OWN:
            v = self.own.probe(board)
            if v is not None and v != ILL:
                self.hits += 1
                if v > 0:
                    return mate - ply - (v - 1)
                if v < 0:
                    return -(mate - ply - (-v - 1))
                return 0
        if self.syzygy and n <= self.syzygy_max:
            try:
                wdl = self.syzygy.probe_wdl(board)
            except (KeyError, IndexError):
                return None
            self.hits += 1
            # 2 = win, 1 = win spoiled by the 50-move rule, 0 = draw, -1/-2 the mirror image.
            return {2: tb_win - ply, 1: 1, 0: 0, -1: -1, -2: -(tb_win - ply)}[wdl]
        return None

    def root_move(self, board, mate, tb_win):
        """Best move straight from the tables at a covered root, as (move, score), or None."""
        if self.score(board, 0, mate, tb_win) is None:
            return None
        n = chess.popcount(board.occupied)
        best = None
        if self.own and n <= MAX_PIECES_OWN:
            for m in board.legal_moves:
                board.push(m)
                s = self.score(board, 1, mate, tb_win)
                board.pop()
                if s is None:
                    return None
                if best is None or -s > best[1]:
                    best = (m, -s)
            return best
        # Syzygy: keep the best WDL, then the shortest way to a zeroing move when winning
        # (longest when losing), using DTZ.
        for m in board.legal_moves:
            board.push(m)
            try:
                wdl = -self.syzygy.probe_wdl(board)
                dtz = self.syzygy.probe_dtz(board)
            except (KeyError, IndexError):
                board.pop()
                return None
            mated = board.is_checkmate()
            board.pop()
            zeroing = board.is_zeroing(m)
            if mated:
                key = (3, 0)
            elif wdl > 0:
                key = (wdl, 1 if zeroing else 0, dtz)  # dtz < 0 for the side now to move; nearer 0 is faster
            elif wdl < 0:
                key = (wdl, 0, dtz)  # dtz > 0: larger = slower loss
            else:
                key = (0, 0, 0)
            if best is None or key > best[2]:
                score = {2: tb_win, 1: 1, 0: 0, -1: -1, -2: -tb_win}.get(wdl, 0) if not mated else mate - 1
                best = (m, score, key)
        return (best[0], best[1]) if best else None
