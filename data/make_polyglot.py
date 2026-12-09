#!/usr/bin/env python3
"""Build a Polyglot (.bin) opening book from PGN files. Needs python-chess.

    python data/make_polyglot.py out.bin games1.pgn [games2.pgn ...] [--plies 20] [--min 1]
                                 [--player Tal] [--results]

--plies N     only record the first N half-moves of each game (default 20)
--min K       drop moves seen fewer than K times (default 1)
--player NAME only record moves played by this player (matched in the White/Black tags)
--results     weight moves by result: win 2, draw 1, loss 0 (for the side that moved), as
              the original polyglot tool does; otherwise every occurrence counts 1

Any Polyglot-aware program (python-chess's chess.polyglot, Cute Chess, Arena, BanksiaGUI)
can read the result. In Stockfih: chess.polyglot.open_reader(path).weighted_choice(board).
"""
import argparse
import collections
import struct
import sys

import chess
import chess.pgn
import chess.polyglot


def polyglot_move(board, move):
    """Encode a move the Polyglot way (castling written as king-takes-rook)."""
    from_sq, to_sq = move.from_square, move.to_square
    if board.is_castling(move):
        rank = chess.square_rank(from_sq)
        to_sq = chess.square(7 if chess.square_file(to_sq) > chess.square_file(from_sq) else 0, rank)
    promo = {None: 0, chess.KNIGHT: 1, chess.BISHOP: 2, chess.ROOK: 3, chess.QUEEN: 4}[move.promotion]
    return (chess.square_file(to_sq) | chess.square_rank(to_sq) << 3 |
            chess.square_file(from_sq) << 6 | chess.square_rank(from_sq) << 9 | promo << 12)


class BookBuilder:
    def __init__(self, plies=20, player=None, results=False):
        self.plies, self.player, self.results = plies, player, results
        self.counts = collections.defaultdict(collections.Counter)  # zobrist key -> {move16: weight}

    def add_game(self, game):
        only = None
        if self.player:
            p = self.player.lower()
            if p in game.headers.get("White", "").lower():
                only = chess.WHITE
            elif p in game.headers.get("Black", "").lower():
                only = chess.BLACK
            else:
                return
        result = game.headers.get("Result", "*")
        board = game.board()
        for ply, move in enumerate(game.mainline_moves()):
            if ply >= self.plies:
                break
            if only is None or board.turn == only:
                w = 1
                if self.results:
                    if result == "1/2-1/2":
                        w = 1
                    elif result in ("1-0", "0-1"):
                        w = 2 if (result == "1-0") == (board.turn == chess.WHITE) else 0
                if w:
                    self.counts[chess.polyglot.zobrist_hash(board)][polyglot_move(board, move)] += w
            board.push(move)

    def add_pgn(self, path):
        n = 0
        with open(path, encoding="utf-8", errors="replace") as f:
            while True:
                game = chess.pgn.read_game(f)
                if game is None:
                    break
                self.add_game(game)
                n += 1
        return n

    def write(self, path, min_count=1):
        entries = []
        for key, moves in self.counts.items():
            top = max(moves.values())
            for mv, c in moves.items():
                if c < min_count:
                    continue
                weight = max(1, round(c * 65535 / top)) if top > 65535 else c
                entries.append((key, mv, min(weight, 65535)))
        entries.sort(key=lambda e: (e[0], -e[2]))
        with open(path, "wb") as f:
            for key, mv, w in entries:
                f.write(struct.pack(">QHHI", key, mv, w, 0))
        return len(entries)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("pgns", nargs="+")
    ap.add_argument("--plies", type=int, default=20)
    ap.add_argument("--min", type=int, default=1)
    ap.add_argument("--player")
    ap.add_argument("--results", action="store_true")
    a = ap.parse_args()
    b = BookBuilder(a.plies, a.player, a.results)
    games = sum(b.add_pgn(p) for p in a.pgns)
    n = b.write(a.out, a.min)
    print(f"{a.out}: {games} games -> {len(b.counts)} positions, {n} book entries")


if __name__ == "__main__":
    sys.exit(main())
