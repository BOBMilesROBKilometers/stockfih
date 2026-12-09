#!/usr/bin/env python3
"""Positions from big master-game dumps (e.g. rozim/ChessData mega2400_part_*.pgn, both players 2400+), in parallel.
  python extract_gm.py --every 3 --outdir pos/ mega2400_part_*.pgn
Writes <outdir>/<file>.pos with lines FEN|result (White's view). Skips the first 8 plies, checks and games
with a FEN start; deduplicates within each file. Then: dedupe across files, quiet_filter.js, label_static.py."""
import argparse, os, random, chess.pgn
from multiprocessing import Pool
RES = {'1-0': '1', '0-1': '0', '1/2-1/2': '0.5'}

def work(job):
    path, out, every = job
    rnd = random.Random(path); seen = set(); games = n = 0
    with open(path, encoding='utf-8', errors='replace') as f, open(out, 'w') as o:
        while True:
            try: g = chess.pgn.read_game(f)
            except Exception: continue
            if g is None: break
            r = RES.get(g.headers.get('Result'))
            if r is None or g.headers.get('FEN') or g.errors: continue
            games += 1; b = g.board()
            for ply, mv in enumerate(g.mainline_moves()):
                b.push(mv)
                if ply < 8 or rnd.randrange(every) or b.is_check(): continue
                key = b.board_fen() + (' w' if b.turn else ' b')
                if key in seen: continue
                seen.add(key); o.write(f'{b.fen()}|{r}\n'); n += 1
    return path, games, n

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--every', type=int, default=3); ap.add_argument('--outdir', required=True)
    ap.add_argument('--procs', type=int, default=os.cpu_count()); ap.add_argument('pgn', nargs='+')
    a = ap.parse_args(); os.makedirs(a.outdir, exist_ok=True)
    jobs = [(p, os.path.join(a.outdir, os.path.basename(p) + '.pos'), a.every) for p in a.pgn]
    with Pool(a.procs) as pool:
        for r in pool.imap_unordered(work, jobs): print(*r, flush=True)
