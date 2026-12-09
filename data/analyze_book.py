#!/usr/bin/env python3
"""Check every common book move with Stockfish.

For each position in the merged tree played at least --min-games times, Stockfish
searches all candidate moves (MultiPV restricted to the moves masters played) and
records each move's score in centipawns for the side to move. Resumable: results are
appended to a JSONL file and already-analyzed positions are skipped.

    python data/analyze_book.py data/analysis/tree.json data/analysis/evals.jsonl \
        --min-games 4 --depth 18 --workers 4
"""
import argparse, json, os, sys, time
import queue, threading
import chess, chess.engine

SF = "/usr/games/stockfish" if os.path.exists("/usr/games/stockfish") else "stockfish"

def _analyze(_engine, _depth, item):
    fen_key, moves = item
    board = chess.Board(fen_key + " 0 1")
    cands = [chess.Move.from_uci(m) for m in moves]
    cands = [m for m in cands if board.is_legal(m)]
    if not cands:
        return fen_key, {}
    infos = _engine.analyse(board, chess.engine.Limit(depth=_depth), multipv=len(cands), root_moves=cands)
    out = {}
    for info in infos:
        if "pv" in info and info["pv"]:
            out[info["pv"][0].uci()] = info["score"].relative.score(mate_score=10000)
    return fen_key, out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("tree"); ap.add_argument("out")
    ap.add_argument("--min-games", type=int, default=4)
    ap.add_argument("--depth", type=int, default=18)
    ap.add_argument("--workers", type=int, default=os.cpu_count())
    ap.add_argument("--limit", type=int, default=None)
    a = ap.parse_args()
    tree = json.load(open(a.tree))
    done = set()
    if os.path.exists(a.out):
        for line in open(a.out):
            done.add(json.loads(line)["fen"])
    items = [(k, list(v)) for k, v in tree.items()
             if sum(x[0] for x in v.values()) >= a.min_games and k not in done]
    items.sort(key=lambda kv: -sum(x[0] for x in tree[kv[0]].values()))  # most common first
    if a.limit: items = items[:a.limit]
    print(f"{len(items)} positions to analyze ({len(done)} already done)", flush=True)
    t0 = time.time()
    todo = queue.Queue()
    for it in items:
        todo.put(it)
    lock = threading.Lock()
    count = [0]
    f = open(a.out, "a")

    def worker():
        eng = chess.engine.SimpleEngine.popen_uci(SF)
        eng.configure({"Threads": 1, "Hash": 64})
        try:
            while True:
                try:
                    it = todo.get_nowait()
                except queue.Empty:
                    return
                k, evals = _analyze(eng, a.depth, it)
                with lock:
                    f.write(json.dumps({"fen": k, "evals": evals}) + "\n")
                    count[0] += 1
                    i = count[0]
                    if i % 200 == 0:
                        f.flush()
                        el = time.time() - t0
                        print(f"{i}/{len(items)}  {el/60:.1f} min, eta {(len(items)-i)*el/i/60:.0f} min", flush=True)
        finally:
            eng.quit()

    threads = [threading.Thread(target=worker) for _ in range(a.workers)]
    for t in threads: t.start()
    for t in threads: t.join()
    f.close()
    print(f"done in {(time.time()-t0)/60:.1f} min", flush=True)

if __name__ == "__main__":
    main()
