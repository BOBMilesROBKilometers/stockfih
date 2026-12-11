#!/usr/bin/env python3
"""Label endgame positions with Stockfish *search* scores (fixed nodes) and its static eval, in parallel.
  python label_endgame.py --in positions.txt --out labeled.txt --nodes 50000 --workers 4 [--stockfish PATH]
Input lines: FEN[|result]. Output lines: FEN|search score(cp, White's view)|result|static score(cp, White's view).
Unlike label.py nothing is dropped: mate scores become +/-CLIP and big scores are clipped to +/-CLIP, so the
net learns that won endings are won. Resumable: each worker skips the lines its .part file already holds."""
import argparse, os, subprocess
from multiprocessing import Process

CLIP = 2500

def worker(lines, out_path, sf, nodes, hash_mb):
    p = subprocess.Popen([sf], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    def send(s): p.stdin.write(s + '\n'); p.stdin.flush()
    send('uci'); send('setoption name Threads value 1'); send(f'setoption name Hash value {hash_mb}'); send('isready')
    while p.stdout.readline().strip() != 'readyok': pass
    with open(out_path, 'a') as out:
        for k, line in enumerate(lines):
            parts = line.strip().split('|'); fen = parts[0].strip(); res = parts[1] if len(parts) > 1 else '0.5'
            send('ucinewgame'); send('position fen ' + fen); send('eval'); send(f'go nodes {nodes}')
            static = None; score = None
            while True:
                l = p.stdout.readline()
                if l.startswith('Final evaluation'):
                    t = l.split(); static = 0 if t[2] == 'none' else round(float(t[2]) * 100)  # White's view
                elif l.startswith('bestmove'): break
                elif ' score ' in l and 'upperbound' not in l and 'lowerbound' not in l:
                    t = l.split(); i = t.index('score')
                    if t[i + 1] == 'mate': v = int(t[i + 2]); score = CLIP if v > 0 else -CLIP
                    else: score = max(-CLIP, min(CLIP, int(t[i + 2])))
            if score is None: continue
            if fen.split()[1] == 'b': score = -score
            out.write(f'{fen}|{score}|{res}|{static}\n')
            if k % 500 == 0: out.flush()
    send('quit')

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--in', dest='inp', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--nodes', type=int, default=50000); ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--hash', type=int, default=16)
    ap.add_argument('--stockfish', default='/usr/games/stockfish')
    a = ap.parse_args()
    lines = [l.strip() for l in open(a.inp) if l.strip()]
    procs = []
    for w in range(a.workers):
        part = f'{a.out}.part{w}'
        done = sum(1 for _ in open(part)) if os.path.exists(part) else 0
        mine = lines[w::a.workers]
        pr = Process(target=worker, args=(mine[done:], part, a.stockfish, a.nodes, a.hash)); pr.start(); procs.append(pr)
    for pr in procs: pr.join()
    with open(a.out, 'w') as out:
        for w in range(a.workers): out.write(open(f'{a.out}.part{w}').read())
