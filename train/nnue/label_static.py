#!/usr/bin/env python3
"""Label positions with Stockfish's static evaluation (its own NNUE, via the 'eval' command): about
3000 positions/s per process, so millions of positions are cheap. Best on quiet positions.
  python label_static.py --in fens.txt --out labeled.txt --workers 4
Input lines: FEN[|result]. Output lines: FEN|score(cp, White's view)|result (0.5 if none)|-"""
import argparse, subprocess
from multiprocessing import Process

def worker(lines, out_path, sf):
    p = subprocess.Popen([sf], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    p.stdin.write('uci\nisready\n'); p.stdin.flush()
    while p.stdout.readline().strip() != 'readyok': pass
    with open(out_path, 'w') as out:
        for line in lines:
            parts = line.strip().split('|'); fen = parts[0].strip(); res = parts[1] if len(parts) > 1 else '0.5'
            p.stdin.write(f'position fen {fen}\neval\n'); p.stdin.flush()
            while True:
                l = p.stdout.readline()
                if l.startswith('Final evaluation'):
                    t = l.split()
                    if t[2] != 'none': out.write(f'{fen}|{round(float(t[2]) * 100)}|{res}|-\n')
                    break
    p.stdin.write('quit\n'); p.stdin.flush()

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--in', dest='inp', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--workers', type=int, default=4); ap.add_argument('--stockfish', default='/usr/games/stockfish')
    a = ap.parse_args()
    lines = [l for l in open(a.inp) if l.strip()]
    procs = [Process(target=worker, args=(lines[w::a.workers], f'{a.out}.part{w}', a.stockfish)) for w in range(a.workers)]
    for pr in procs: pr.start()
    for pr in procs: pr.join()
    with open(a.out, 'w') as out:
        for w in range(a.workers): out.write(open(f'{a.out}.part{w}').read())
