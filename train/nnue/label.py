#!/usr/bin/env python3
"""Label positions with Stockfish search scores (fixed nodes), in parallel.
  python label.py --in positions.txt --out labeled.txt --nodes 3000 --workers 4 [--stockfish /usr/games/stockfish]
Input lines: FEN|result. Output lines: FEN|score(cp, White's view)|result|bestmove.
Positions where Stockfish's best move is a capture or promotion, or the score is a mate, are dropped
(the net should learn quiet evaluations). Resumable: skips lines already in --out."""
import argparse, os, subprocess, sys, time
from multiprocessing import Process

def worker(lines, out_path, sf, nodes):
    p = subprocess.Popen([sf], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    def send(s): p.stdin.write(s + '\n'); p.stdin.flush()
    send('uci'); send('setoption name Threads value 1'); send('setoption name Hash value 16'); send('isready')
    while p.stdout.readline().strip() != 'readyok': pass
    with open(out_path, 'a') as out:
        for k, line in enumerate(lines):
            fen, res = line.split('|')[:2]
            if k % 200 == 0: send('ucinewgame')
            send('position fen ' + fen); send(f'go nodes {nodes}')
            score = None; mate = False
            while True:
                l = p.stdout.readline()
                if l.startswith('bestmove'): best = l.split()[1]; break
                if ' score ' in l and 'upperbound' not in l and 'lowerbound' not in l:
                    t = l.split(); i = t.index('score')
                    mate = t[i + 1] == 'mate'; score = int(t[i + 2])
            if score is None or mate or best == '(none)': continue
            board = fen.split()[0].split('/'); side = fen.split()[1]
            # capture test: destination square occupied (or en passant square)
            to = best[2:4]; f = ord(to[0]) - 97; r = int(to[1])
            row = board[8 - r]; c = 0; occ = False
            for ch in row:
                if ch.isdigit(): c += int(ch)
                else:
                    if c == f: occ = True
                    c += 1
            ep = fen.split()[3]
            if occ or len(best) == 5 or to == ep: continue
            if side == 'b': score = -score
            out.write(f'{fen}|{score}|{res}|{best}\n')
            if k % 500 == 0: out.flush()
    send('quit')

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--in', dest='inp', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--nodes', type=int, default=3000); ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--start', type=int, default=0); ap.add_argument('--count', type=int, default=0)
    ap.add_argument('--stockfish', default='/usr/games/stockfish')
    a = ap.parse_args()
    lines = [l.strip() for l in open(a.inp) if l.strip()][a.start:]
    if a.count: lines = lines[:a.count]
    procs = []
    for w in range(a.workers):
        part = f'{a.out}.part{w}'
        done = sum(1 for _ in open(part)) if os.path.exists(part) else 0  # rough resume (dropped lines not counted)
        mine = lines[w::a.workers]
        pr = Process(target=worker, args=(mine[done:], part, a.stockfish, a.nodes)); pr.start(); procs.append(pr)
    for pr in procs: pr.join()
    with open(a.out, 'w') as out:
        for w in range(a.workers):
            out.write(open(f'{a.out}.part{w}').read())
