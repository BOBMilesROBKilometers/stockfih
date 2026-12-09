#!/usr/bin/env python3
"""Merge all master games into one opening tree.

For each position (first --plies half-moves) and each move played there, records
how often it was played and the score for the side that moved (win 1, draw 0.5, loss 0).
Output: JSON {fen_key: {uci: [count, score_sum]}}.

    python data/build_tree.py data/analysis/tree.json data/games/*.pgn --plies 24
"""
import argparse, collections, json, sys
import chess, chess.pgn

def key(board):
    return " ".join(board.fen().split()[:4])

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out"); ap.add_argument("pgns", nargs="+")
    ap.add_argument("--plies", type=int, default=24)
    a = ap.parse_args()
    tree = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0.0]))
    seen = set(); n = 0
    for path in a.pgns:
        with open(path, encoding="utf-8", errors="replace") as f:
            while True:
                g = chess.pgn.read_game(f)
                if g is None: break
                res = g.headers.get("Result", "*")
                if res not in ("1-0", "0-1", "1/2-1/2"): continue
                moves = list(g.mainline_moves())
                sig = (g.headers.get("White"), g.headers.get("Black"), g.headers.get("Date"), tuple(m.uci() for m in moves[:30]))
                if sig in seen: continue  # same game in two players' files
                seen.add(sig); n += 1
                white_score = {"1-0": 1.0, "0-1": 0.0}.get(res, 0.5)
                b = g.board()
                for ply, m in enumerate(moves[:a.plies]):
                    e = tree[key(b)][m.uci()]
                    e[0] += 1
                    e[1] += white_score if b.turn == chess.WHITE else 1 - white_score
                    b.push(m)
    json.dump(tree, open(a.out, "w"))
    print(f"{n} unique games, {len(tree)} positions")

if __name__ == "__main__":
    main()
