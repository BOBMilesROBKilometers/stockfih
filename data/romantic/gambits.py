#!/usr/bin/env python3
"""Report on the Romantic players' gambits: how often each was played in data/games/romantic.pgn,
how the gambiteer scored, and what Stockfish 16 thinks of the gambit move (cp for the gambiteer,
from data/romantic/evals.jsonl, made by data/analyze_book.py) next to the best move in that position.

    python data/romantic/gambits.py data/romantic/tree.json data/romantic/evals.jsonl > data/romantic/gambits.txt
"""
import json, sys
import chess

GAMBITS = [
    ("King's Gambit", "e4 e5 f4"),
    ("King's Gambit Accepted, Kieseritzky", "e4 e5 f4 exf4 Nf3 g5 h4"),
    ("King's Gambit Accepted, Muzio", "e4 e5 f4 exf4 Nf3 g5 Bc4 g4 O-O"),
    ("King's Gambit Accepted, Bishop's Gambit", "e4 e5 f4 exf4 Bc4"),
    ("Falkbeer Countergambit", "e4 e5 f4 d5"),
    ("Evans Gambit", "e4 e5 Nf3 Nc6 Bc4 Bc5 b4"),
    ("Scotch Gambit", "e4 e5 Nf3 Nc6 d4 exd4 Bc4"),
    ("Danish / Goring Gambit", "e4 e5 d4 exd4 c3"),
    ("Two Knights, Ng5", "e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5"),
    ("Two Knights, Max Lange", "e4 e5 Nf3 Nc6 Bc4 Nf6 d4 exd4 O-O Bc5 e5"),
    ("Vienna Gambit", "e4 e5 Nc3 Nf6 f4"),
    ("Vienna, Steinitz Gambit", "e4 e5 Nc3 Nc6 f4 exf4 d4"),
    ("Center Game / Center Gambit", "e4 e5 d4 exd4 Bc4"),
    ("Latvian Gambit", "e4 e5 Nf3 f5"),
    ("Elephant Gambit", "e4 e5 Nf3 d5"),
    ("Smith-Morra Gambit", "e4 c5 d4 cxd4 c3"),
    ("Marshall Attack", "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O c3 d5"),
    ("Albin Countergambit", "d4 d5 c4 e5"),
    ("Queen's Gambit", "d4 d5 c4"),
    ("From's Gambit", "f4 e5"),
    ("Staunton Gambit", "d4 f5 e4"),
    ("Blackmar Gambit", "d4 d5 e4"),
]


def key(b): return " ".join(b.fen().split()[:4])


def main():
    tree = json.load(open(sys.argv[1]))
    evals = {}
    for line in open(sys.argv[2]):
        r = json.loads(line); evals[r["fen"] if "fen" in r else r["key"]] = r.get("evals", r.get("moves", {}))
    print(f"{'Gambit':42} {'games':>5} {'score':>6} {'SF cp':>6} {'best':>6}  best move")
    for name, line in GAMBITS:
        b = chess.Board(); moves = line.split()
        for san in moves[:-1]: b.push_san(san)
        m = b.parse_san(moves[-1]); k = key(b)
        cnt, sc = tree.get(k, {}).get(m.uci(), [0, 0])
        ev = evals.get(k, {})
        cp = ev.get(m.uci()); best = max(ev.items(), key=lambda kv: kv[1]) if ev else None
        score = f"{100 * sc / cnt:5.0f}%" if cnt else "    -"
        cps = f"{cp:+6d}" if cp is not None else "     -"
        bests = f"{best[1]:+6d}  {b.san(chess.Move.from_uci(best[0]))}" if best else "     -"
        print(f"{name:42} {cnt:5d} {score:>6} {cps} {bests}")
    print("\nscore: the gambiteer's result in these games. SF cp: Stockfish 16 (depth 15) on the gambit move, for the side")
    print("playing it, among the moves these players chose in that position (positions played 4+ times only).")


if __name__ == "__main__":
    main()
