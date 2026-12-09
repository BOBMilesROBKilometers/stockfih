#!/usr/bin/env python3
"""Play Stockfih against Stockfish (strength-limited) and estimate Elo.

Example:
    python match.py --games 20 --elo 1320 --tc 10+0.1 --concurrency 4
Stockfish's UCI_Elo minimum is 1320; for weaker opponents use --skill 0..20 instead.
"""
import argparse, math, os, sys, random
from concurrent.futures import ThreadPoolExecutor
import chess, chess.engine, chess.pgn

HERE = os.path.dirname(os.path.abspath(__file__))
OPENINGS = [  # short, balanced openings; each played with both colors
    "e2e4 e7e5 g1f3 b8c6", "d2d4 d7d5 c2c4 e7e6", "e2e4 c7c5 g1f3 d7d6",
    "d2d4 g8f6 c2c4 g7g6", "e2e4 e7e6 d2d4 d7d5", "c2c4 e7e5 b1c3 g8f6",
    "e2e4 c7c6 d2d4 d7d5", "g1f3 d7d5 g2g3 g8f6", "d2d4 g8f6 c2c4 e7e6 g1f3 b7b6",
    "e2e4 e7e5 f1c4 g8f6",
]

def play_game(i, args):
    opening = [] if args.no_openings else OPENINGS[(i // 2) % len(OPENINGS)].split()
    ours_white = i % 2 == 0
    ours = chess.engine.SimpleEngine.popen_uci([sys.executable, os.path.join(HERE, "stockfih.py")])
    sf = chess.engine.SimpleEngine.popen_uci(args.stockfish)
    if args.book == "none":
        ours.configure({"OwnBook": False})
    elif args.book:
        ours.configure({"BookFile": args.book})
    try:
        opts = {"Threads": 1, "Hash": 16}
        if args.skill is not None:
            opts["Skill Level"] = args.skill
        else:
            opts.update({"UCI_LimitStrength": True, "UCI_Elo": args.elo})
        sf.configure(opts)
        base, inc = (float(x) for x in args.tc.split("+"))
        clock = {chess.WHITE: base, chess.BLACK: base}
        board = chess.Board()
        for mv in opening:
            board.push_uci(mv)
        white, black = (ours, sf) if ours_white else (sf, ours)
        result = None
        while not board.is_game_over(claim_draw=True):
            eng = white if board.turn == chess.WHITE else black
            lim = chess.engine.Limit(white_clock=clock[chess.WHITE], black_clock=clock[chess.BLACK],
                                     white_inc=inc, black_inc=inc)
            import time; t = time.time()
            res = eng.play(board, lim)
            clock[board.turn] -= time.time() - t
            if clock[board.turn] < 0:
                result = "0-1" if board.turn == chess.WHITE else "1-0"
                break
            clock[board.turn] += inc
            board.push(res.move)
        if result is None:
            result = board.result(claim_draw=True)
        game = chess.pgn.Game.from_board(board)
        game.headers["White"] = "Stockfih" if ours_white else "Stockfish"
        game.headers["Black"] = "Stockfish" if ours_white else "Stockfih"
        game.headers["Result"] = result
        score = {"1-0": 1.0, "0-1": 0.0}.get(result, 0.5)
        return (score if ours_white else 1 - score), str(game)
    finally:
        ours.quit(); sf.quit()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--games", type=int, default=20)
    ap.add_argument("--elo", type=int, default=1320)
    ap.add_argument("--skill", type=int, default=None)
    ap.add_argument("--tc", default="10+0.1", help="base seconds + increment")
    ap.add_argument("--concurrency", type=int, default=2)
    ap.add_argument("--stockfish", default="stockfish")
    ap.add_argument("--book", default=None, help="Polyglot book for Stockfih, or 'none' (default: engine's own)")
    ap.add_argument("--no-openings", action="store_true", help="start from the initial position so the book picks the opening")
    ap.add_argument("--pgn", default=os.path.join(HERE, "games.pgn"))
    args = ap.parse_args()
    if args.stockfish == "stockfish" and os.path.exists("/usr/games/stockfish"):
        args.stockfish = "/usr/games/stockfish"
    w = d = l = 0
    with ThreadPoolExecutor(args.concurrency) as ex, open(args.pgn, "a") as out:
        for n, (s, pgn) in enumerate(ex.map(lambda i: play_game(i, args), range(args.games)), 1):
            w += s == 1; d += s == 0.5; l += s == 0
            out.write(pgn + "\n\n"); out.flush()
            print(f"game {n}: {'win' if s == 1 else 'draw' if s == 0.5 else 'loss'}  (+{w} ={d} -{l})", flush=True)
    score = (w + d / 2) / max(1, w + d + l)
    opp = f"skill {args.skill}" if args.skill is not None else f"Elo {args.elo}"
    if 0 < score < 1:
        diff = -400 * math.log10(1 / score - 1)
        print(f"Score {score:.1%} vs Stockfish {opp}: about {diff:+.0f} Elo relative")
    else:
        print(f"Score {score:.1%} vs Stockfish {opp} (too lopsided to estimate Elo; try a different level)")

if __name__ == "__main__":
    main()
