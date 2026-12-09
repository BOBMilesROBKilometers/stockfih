"""UCI protocol front end, so the engine works in any chess GUI (Arena, Cute Chess, BanksiaGUI...)."""
import os
import sys
import threading

import chess

from .search import Searcher, Limits, MATE_BOUND, MATE
from .tablebase import Tablebases, OwnTables

# Stockfih's own <=4-piece tables (built by web/build_tables.js); used when present.
OWN_TB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web", "tb")

NAME = "Stockfih 0.1"
AUTHOR = "William"


def _send(line):
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def _format_score(score):
    if abs(score) >= MATE_BOUND:
        plies = MATE - abs(score)
        moves = (plies + 1) // 2
        return f"mate {moves if score > 0 else -moves}"
    return f"cp {score}"


def _on_info(info):
    pv = " ".join(m.uci() for m in info["pv"])
    _send(f"info depth {info['depth']} seldepth {info['seldepth']} score {_format_score(info['score'])} "
          f"nodes {info['nodes']} nps {info['nps']} time {info['time']} pv {pv}")


def _parse_position(tokens):
    board = chess.Board()
    i = 1
    if i < len(tokens) and tokens[i] == "startpos":
        i += 1
    elif i < len(tokens) and tokens[i] == "fen":
        fen = " ".join(tokens[i + 1:i + 7])
        board = chess.Board(fen)
        i += 7
    if i < len(tokens) and tokens[i] == "moves":
        for mv in tokens[i + 1:]:
            board.push_uci(mv)
    return board


def _parse_go(tokens):
    kw = {}
    ints = {"wtime", "btime", "winc", "binc", "movestogo", "depth", "nodes", "movetime"}
    i = 1
    while i < len(tokens):
        t = tokens[i]
        if t in ints and i + 1 < len(tokens):
            kw[t] = int(tokens[i + 1])
            i += 2
        elif t == "infinite":
            kw["infinite"] = True
            i += 1
        else:
            i += 1
    return Limits(**kw)


def main():
    tables = Tablebases(own_folder=OWN_TB)
    searcher = Searcher(tablebases=tables if tables.own else None)
    searcher.on_info = _on_info
    board = chess.Board()
    thread = None

    def run(b, lim):
        move, _ = searcher.search(b, lim)
        _send(f"bestmove {move.uci() if move else '0000'}")

    def wait():
        nonlocal thread
        if thread is not None:
            thread.join()
            thread = None

    for line in sys.stdin:
        tokens = line.strip().split()
        if not tokens:
            continue
        cmd = tokens[0]
        if cmd == "uci":
            _send(f"id name {NAME}")
            _send(f"id author {AUTHOR}")
            _send("option name Hash type spin default 256 min 1 max 4096")
            _send("option name SyzygyPath type string default <empty>")
            _send("option name OwnTablebases type check default true")
            _send("uciok")
        elif cmd == "isready":
            _send("readyok")
        elif cmd == "setoption":
            # setoption name Hash value N  -> roughly 100 bytes per Python TT entry
            if "Hash" in tokens and "value" in tokens:
                mb = int(tokens[tokens.index("value") + 1])
                searcher.hash_entries = max(10_000, mb * 10_000)
            elif "SyzygyPath" in tokens and "value" in tokens:
                path = " ".join(tokens[tokens.index("value") + 1:])
                tables.set_syzygy("" if path == "<empty>" else path)
                searcher.tb = tables if (tables.own or tables.syzygy) else None
            elif "OwnTablebases" in tokens and "value" in tokens:
                on = tokens[tokens.index("value") + 1].lower() == "true"
                tables.own = OwnTables(OWN_TB) if on and os.path.isdir(OWN_TB) else None
                searcher.tb = tables if (tables.own or tables.syzygy) else None
        elif cmd == "ucinewgame":
            wait()
            searcher.new_game()
        elif cmd == "position":
            wait()
            board = _parse_position(tokens)
        elif cmd == "go":
            wait()
            lim = _parse_go(tokens)
            thread = threading.Thread(target=run, args=(board.copy(), lim), daemon=True)
            thread.start()
        elif cmd == "stop":
            searcher.stop()
            wait()
        elif cmd == "quit":
            searcher.stop()
            wait()
            break
        elif cmd == "d":
            _send(str(board))
            _send(board.fen())


if __name__ == "__main__":
    main()
