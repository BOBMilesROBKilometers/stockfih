#!/usr/bin/env python3
"""Build one Polyglot book from the merged master tree plus Stockfish's verdict on every move.

A master move is kept only if Stockfish rates it close to the best master move in that
position (within --margin centipawns) and it does not leave the mover clearly worse
(--floor). Kept moves are weighted by how often masters played them, how well they
scored with them, and how close they are to the best move.

    python data/make_analyzed_book.py data/analysis/tree.json data/analysis/evals.jsonl \
        data/books/masters_analyzed.bin
"""
import argparse, json, math, os, struct, sys
import chess, chess.polyglot

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_polyglot import polyglot_move


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("tree"); ap.add_argument("evals"); ap.add_argument("out")
    ap.add_argument("--margin", type=int, default=35, help="max cp behind the best master move")
    ap.add_argument("--floor", type=int, default=-120, help="drop moves scoring below this for the mover")
    ap.add_argument("--min-count", type=int, default=2, help="min times played (Stockfish's top pick is exempt)")
    ap.add_argument("--report", default=None, help="write a summary of dropped moves here")
    a = ap.parse_args()

    tree = json.load(open(a.tree))
    entries = []
    kept = dropped = positions = 0
    worst = []  # (games, fen, move, loss)
    for line in open(a.evals):
        rec = json.loads(line)
        fen, evals = rec["fen"], rec["evals"]
        if not evals or fen not in tree:
            continue
        positions += 1
        board = chess.Board(fen + " 0 1")
        key = chess.polyglot.zobrist_hash(board)
        best = max(evals.values())
        for uci, (count, score_sum) in tree[fen].items():
            if uci not in evals:
                continue
            e = evals[uci]
            loss = best - e
            if loss > a.margin or e < a.floor or (count < a.min_count and e != best):
                dropped += 1
                if count >= 5 and (loss > a.margin or e < a.floor):
                    worst.append((count, fen, uci, loss, e))
                continue
            results = (score_sum + 1) / (count + 2)        # smoothed score for the mover
            quality = math.exp(-loss / 15)                 # 1.0 for the best move, ~0.14 at 30cp
            w = count * quality * (0.5 + results)
            entries.append((key, polyglot_move(board, chess.Move.from_uci(uci)), w))
            kept += 1

    # Scale weights per position into 1..65535.
    by_key = {}
    for k, m, w in entries:
        by_key.setdefault(k, []).append((m, w))
    out = []
    for k, lst in by_key.items():
        top = max(w for _, w in lst)
        for m, w in lst:
            out.append((k, m, max(1, round(w / top * 1000))))
    out.sort(key=lambda e: (e[0], -e[2]))
    with open(a.out, "wb") as f:
        for k, m, w in out:
            f.write(struct.pack(">QHHI", k, m, w, 0))
    msg = (f"{positions} positions analyzed, {kept} moves kept, {dropped} dropped "
           f"-> {a.out} ({len(by_key)} book positions)")
    print(msg)
    if a.report:
        worst.sort(reverse=True)
        with open(a.report, "w") as r:
            r.write(msg + "\n\nMost-played master moves that Stockfish rejected:\n")
            for count, fen, uci, loss, e in worst[:40]:
                b = chess.Board(fen + " 0 1")
                r.write(f"  {b.san(chess.Move.from_uci(uci)):8s} played {count:4d}x, {loss:4d}cp worse than best, "
                        f"eval {e:+d}   {fen}\n")


if __name__ == "__main__":
    main()
