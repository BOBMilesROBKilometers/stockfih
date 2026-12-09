"""UCI protocol front end, so the engine works in any chess GUI (Arena, Cute Chess, BanksiaGUI...)."""
import os
import sys
import threading
import random

import chess
import chess.polyglot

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


_BOOKS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "books")
# Prefer the Stockfish-checked master book; fall back to the raw master book.
DEFAULT_BOOK = next((p for p in (os.path.join(_BOOKS, "masters_analyzed.bin"), os.path.join(_BOOKS, "masters.bin"))
                     if os.path.exists(p)), os.path.join(_BOOKS, "masters_analyzed.bin"))


def book_move(path, board):
    """Pick a move from a Polyglot book (weighted by how often masters played it), or None."""
    if not path or not os.path.exists(path):
        return None
    try:
        with chess.polyglot.open_reader(path) as reader:
            entries = [e for e in reader.find_all(board) if e.weight > 0]
    except (OSError, ValueError):
        return None
    if not entries:
        return None
    return random.choices([e.move for e in entries], weights=[e.weight for e in entries])[0]


def main():
    tables = Tablebases(own_folder=OWN_TB)
    searcher = Searcher(tablebases=tables if tables.own else None)
    own_book = True
    book_file = DEFAULT_BOOK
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
            _send("option name OwnBook type check default true")
            _send(f"option name BookFile type string default {DEFAULT_BOOK}")
            _send("uciok")
        elif cmd == "isready":
            _send("readyok")
        elif cmd == "setoption":
            # setoption name Hash value N  -> roughly 100 bytes per Python TT entry
            if "value" in tokens:
                name = " ".join(tokens[tokens.index("name") + 1:tokens.index("value")]).lower()
                value = " ".join(tokens[tokens.index("value") + 1:])
                if name == "hash":
                    searcher.hash_entries = max(10_000, int(value) * 10_000)
                elif name == "syzygypath":
                    tables.set_syzygy("" if value == "<empty>" else value)
                    searcher.tb = tables if (tables.own or tables.syzygy) else None
                elif name == "owntablebases":
                    on = value.lower() == "true"
                    tables.own = OwnTables(OWN_TB) if on and os.path.isdir(OWN_TB) else None
                    searcher.tb = tables if (tables.own or tables.syzygy) else None
                elif name == "ownbook":
                    own_book = value.lower() == "true"
                elif name == "bookfile":
                    book_file = value
        elif cmd == "ucinewgame":
            wait()
            searcher.new_game()
        elif cmd == "position":
            wait()
            board = _parse_position(tokens)
        elif cmd == "go":
            wait()
            lim = _parse_go(tokens)
            mv = book_move(book_file, board) if own_book else None
            if mv is not None:
                _send(f"info string book move {mv.uci()}")
                _send(f"bestmove {mv.uci()}")
                continue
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
