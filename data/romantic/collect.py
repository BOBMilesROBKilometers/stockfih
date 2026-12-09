#!/usr/bin/env python3
"""Merge Romantic-era players' PGN files into one deduplicated collection.

The Romantic school (roughly 1830-1880, with later attacking players in the same spirit) played for
the initiative at almost any material cost: gambits, early sacrifices, direct king hunts.
Players kept here: Morphy, Anderssen, Blackburne, Bird, Zukertort, Chigorin, Janowski, Marshall,
Spielmann, and Steinitz's games before 1873 (he became the founder of positional play after that).
Source: PgnMentor player files (mirrored at github.com/rozim/ChessData/PgnMentor).

    python data/romantic/collect.py data/romantic/raw/*.pgn --out data/games/romantic.pgn
"""
import argparse, collections, io, os, re
import chess.pgn

ROMANTICS = {"Morphy", "Anderssen", "Blackburne", "Bird", "Zukertort", "Chigorin", "Janowski",
             "Marshall", "Spielmann", "Steinitz"}
CUTOFF = {"Steinitz": 1873}  # keep only games before this year


def year(g):
    m = re.match(r"(\d{4})", g.headers.get("Date", ""))
    return int(m.group(1)) if m else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pgns", nargs="+"); ap.add_argument("--out", required=True)
    a = ap.parse_args()
    seen, kept, per = set(), [], collections.Counter()
    for path in a.pgns:
        player = os.path.splitext(os.path.basename(path))[0]
        if player not in ROMANTICS: continue
        with open(path, encoding="utf-8", errors="replace") as f:
            while (g := chess.pgn.read_game(f)) is not None:
                if g.headers.get("Result") not in ("1-0", "0-1", "1/2-1/2"): continue
                y = year(g)
                if player in CUTOFF and (y is None or y >= CUTOFF[player]): continue
                moves = tuple(m.uci() for m in g.mainline_moves())
                if len(moves) < 10 or g.errors: continue
                sig = (g.headers.get("Date"), moves)
                if sig in seen: continue
                seen.add(sig)
                g.headers["Romantic"] = player  # whose file the game came from
                kept.append(str(g)); per[player] += 1
    with open(a.out, "w") as f: f.write("\n\n".join(kept) + "\n")
    print(f"{len(kept)} games -> {a.out}")
    for p, n in per.most_common(): print(f"  {p}: {n}")


if __name__ == "__main__":
    main()
