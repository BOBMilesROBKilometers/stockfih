#!/usr/bin/env python3
"""Find the sacrifices in the Romantic games and ask Stockfish which ones were sound.

Step 1 (candidates): a move by the Romantic player is a sacrifice when the mover's material
(P=1, N=B=3, R=5, Q=9) is at least --min-loss lower after the opponent's reply and stays that
low 4 and 6 plies later (so plain exchanges and quick recaptures don't count).
Step 2 (verdict): Stockfish 16 searches the position before the move twice: once freely (best
score) and once restricted to the played move. Labels, scores for the mover:
  brilliant  the sacrifice is Stockfish's own choice or within 30 cp of it, and scores >= -30
  sound      within 100 cp of best and scores >= -100
  unsound    anything else (the opponent could have refuted it)
Output: JSONL, one record per sacrifice (resumable), plus an EPD of brilliant moves (bm = the
sacrifice) usable as a test suite.

    python data/romantic/find_sacrifices.py data/games/romantic.pgn data/romantic/sacrifices.jsonl \
        --epd data/romantic/brilliant.epd --nodes 2000000 --workers 4
"""
import argparse, concurrent.futures as cf, json, os, re
import chess, chess.engine, chess.pgn

SF = "/usr/games/stockfish" if os.path.exists("/usr/games/stockfish") else "stockfish"
VAL = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}


def material(b, color):
    s = 0
    for p in b.piece_map().values(): s += VAL[p.piece_type] if p.color == color else -VAL[p.piece_type]
    return s


def candidates(pgn, min_loss, min_ply):
    out = []
    with open(pgn, encoding="utf-8", errors="replace") as f:
        while (g := chess.pgn.read_game(f)) is not None:
            hero = g.headers.get("Romantic", "")
            w, bl = g.headers.get("White", ""), g.headers.get("Black", "")
            colors = [c for c, name in ((chess.WHITE, w), (chess.BLACK, bl)) if hero and hero in name]
            if len(colors) != 1: continue
            color = colors[0]
            moves = list(g.mainline_moves()); b = g.board(); boards = []
            for m in moves: boards.append(b.copy(stack=False)); b.push(m)
            boards.append(b.copy(stack=False))
            res = g.headers["Result"]
            won = (res == "1-0") == (color == chess.WHITE) if res != "1/2-1/2" else None
            skip = -1
            for t, m in enumerate(moves):
                if t < min_ply or t <= skip or boards[t].turn != color or t + 6 >= len(boards): continue
                b0 = material(boards[t], color)
                if all(material(boards[t + k], color) <= b0 - min_loss for k in (2, 4, 6)):
                    out.append({"fen": boards[t].fen(), "move": m.uci(), "san": boards[t].san(m), "player": hero,
                                "white": w.strip(), "black": bl.strip(), "date": g.headers.get("Date", "?"),
                                "event": g.headers.get("Event", "?"), "ply": t, "won": won,
                                "loss": b0 - min(material(boards[t + k], color) for k in (2, 4, 6))})
                    skip = t + 6
    return out


def judge(item, nodes):
    with chess.engine.SimpleEngine.popen_uci(SF) as sf:
        sf.configure({"Threads": 1, "Hash": 64})
        b = chess.Board(item["fen"]); m = chess.Move.from_uci(item["move"])
        free = sf.analyse(b, chess.engine.Limit(nodes=nodes))
        played = sf.analyse(b, chess.engine.Limit(nodes=nodes), root_moves=[m])
    best = free["score"].relative.score(mate_score=10000); score = played["score"].relative.score(mate_score=10000)
    best = max(best, score)
    item.update(best_move=free["pv"][0].uci(), best_cp=best, move_cp=score)
    gap = best - score
    item["label"] = "brilliant" if gap <= 30 and score >= -30 else "sound" if gap <= 100 and score >= -100 else "unsound"
    return item


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pgn"); ap.add_argument("out"); ap.add_argument("--epd")
    ap.add_argument("--min-loss", type=int, default=2); ap.add_argument("--min-ply", type=int, default=6)
    ap.add_argument("--nodes", type=int, default=2_000_000); ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--list-only", action="store_true")
    a = ap.parse_args()
    cands = candidates(a.pgn, a.min_loss, a.min_ply)
    print(f"{len(cands)} candidate sacrifices")
    if a.list_only: return
    done = set()
    if os.path.exists(a.out):
        for line in open(a.out): r = json.loads(line); done.add((r["fen"], r["move"]))
    todo = [c for c in cands if (c["fen"], c["move"]) not in done]
    with open(a.out, "a") as f, cf.ThreadPoolExecutor(a.workers) as ex:
        for i, r in enumerate(ex.map(lambda c: judge(c, a.nodes), todo)):
            f.write(json.dumps(r) + "\n"); f.flush()
            if i % 200 == 0: print(f"{i}/{len(todo)}", flush=True)
    if a.epd:
        rows = [json.loads(l) for l in open(a.out)]
        with open(a.epd, "w") as f:
            for r in rows:
                if r["label"] != "brilliant": continue
                b = chess.Board(r["fen"])
                f.write(f'{" ".join(r["fen"].split()[:4])} bm {r["san"]}; id "{r["player"]}: {r["white"]} - {r["black"]}, {r["date"]}"; c0 "sf {r["move_cp"]} best {r["best_cp"]} loss {r["loss"]}";\n')


if __name__ == "__main__":
    main()
