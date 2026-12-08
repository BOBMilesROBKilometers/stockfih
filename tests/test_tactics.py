"""Quick sanity tests: mates and simple tactics the engine must find."""
import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import chess
from stockfih.search import Searcher, Limits

CASES = [
    ("mate in 1", "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", {"d1d8"}),
    ("scholar's mate", "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4", {"h5f7"}),
    ("knight fork", "q3k3/8/8/1N6/8/8/8/4K3 w - - 0 1", {"b5c7"}),
    ("hanging queen", "rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", {"f3h4"}),
    ("forced mate", "r5rk/5p1p/5R2/4B3/8/8/7P/7K w - - 0 1", "MATE"),
]

def main():
    ok = 0
    for name, fen, expected in CASES:
        b = chess.Board(fen)
        s = Searcher()
        t = time.time()
        mv, score = s.search(b, Limits(movetime=3000))
        good = score >= 99000 if expected == "MATE" else mv.uci() in expected
        ok += good
        print(f"{'PASS' if good else 'FAIL'} {name:18s} {mv.uci()} score={score} nodes={s.nodes} {time.time()-t:.1f}s")
    print(f"{ok}/{len(CASES)} passed")
    return ok == len(CASES)

if __name__ == "__main__":
    sys.exit(0 if main() else 1)
