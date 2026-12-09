#!/usr/bin/env python3
"""Find Stockfihbot's mistakes in its Lichess games with Stockfish.

  python3 data/analyze_losses.py games.pgn [--seconds 0.5] [--all] [--bot Stockfihbot]

For each of the bot's moves it prints the ones where Stockfish's eval (bot's point of view) dropped by
80+ cp (?) or 200+ cp (??), with the clock and the FEN, so the position can be fed back to the engine.
Losses only unless --all. Get the PGN with the "Export bot games" workflow (branch bot-games) or from
https://lichess.org/api/games/user/Stockfihbot?clocks=true
"""
import argparse, shutil, chess, chess.pgn, chess.engine

ap = argparse.ArgumentParser()
ap.add_argument('pgn'); ap.add_argument('--seconds', type=float, default=0.5)
ap.add_argument('--all', action='store_true'); ap.add_argument('--bot', default='Stockfihbot')
ap.add_argument('--stockfish', default=shutil.which('stockfish') or '/usr/games/stockfish')
a = ap.parse_args()
eng = chess.engine.SimpleEngine.popen_uci(a.stockfish)
lim = chess.engine.Limit(time=a.seconds)

def ev(b):
    i = eng.analyse(b, lim)
    return i['score'].white().score(mate_score=10000), (i.get('pv') or [None])[0]

with open(a.pgn) as f:
    while (g := chess.pgn.read_game(f)):
        h = g.headers
        if a.bot not in (h.get('White'), h.get('Black')): continue
        col = chess.WHITE if h['White'] == a.bot else chess.BLACK
        lost = h.get('Result') == ('0-1' if col == chess.WHITE else '1-0')
        if not (lost or a.all): continue
        print(f"\n=== {h.get('Site')} {h['White']} vs {h['Black']} {h['Result']} {h.get('TimeControl')} {h.get('Opening', '')}")
        b = g.board(); prev, best = ev(b); node = g; s = 1 if col == chess.WHITE else -1
        for mv in g.mainline_moves():
            node = node.next(); mover = b.turn; san = b.san(mv); fen = b.fen(); n = b.fullmove_number
            bestsan = b.san(best) if best else '?'
            b.push(mv); cur, nb = ev(b)
            if mover == col:
                drop = (prev - cur) * s
                mark = '??' if drop >= 200 else '?' if drop >= 80 else ''
                if mark:
                    print(f"{n}{'.' if col == chess.WHITE else '...'}{san}{mark}  eval {prev * s:+} -> {cur * s:+}  best {bestsan}  clock {node.clock()}  | {fen}")
            prev, best = cur, nb
eng.quit()
