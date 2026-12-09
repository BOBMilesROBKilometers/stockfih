#!/usr/bin/env python3
"""Collect training positions for the NNUE: sample from master PGNs and self-play files.
  python extract_positions.py --pgn games/*.pgn --selfplay round0.txt --out positions.txt
Output lines: FEN|result   (result from White's view: 1, 0.5, 0)"""
import argparse, random, chess.pgn

ap = argparse.ArgumentParser()
ap.add_argument('--pgn', nargs='*', default=[])
ap.add_argument('--selfplay', nargs='*', default=[])
ap.add_argument('--every', type=int, default=3, help='keep about 1 in N plies of master games')
ap.add_argument('--out', required=True)
ap.add_argument('--seed', type=int, default=1)
a = ap.parse_args()
rnd = random.Random(a.seed)
seen = set(); out = []
RES = {'1-0': 1, '0-1': 0, '1/2-1/2': 0.5}
for path in a.pgn:
    with open(path, encoding='utf-8', errors='replace') as f:
        while True:
            g = chess.pgn.read_game(f)
            if g is None: break
            r = RES.get(g.headers.get('Result'))
            if r is None: continue
            b = g.board()
            for ply, mv in enumerate(g.mainline_moves()):
                b.push(mv)
                if ply < 8 or b.is_check() or rnd.randrange(a.every): continue
                key = b.board_fen() + (' w' if b.turn else ' b')
                if key in seen: continue
                seen.add(key); out.append(f'{b.fen()}|{r}')
    print(path, len(out), flush=True)
for path in a.selfplay:
    for line in open(path):
        p = line.strip().split('|')
        if len(p) < 3: continue
        key = ' '.join(p[0].split()[:2])
        if key in seen: continue
        seen.add(key); out.append(f'{p[0]}|{p[2]}')
    print(path, len(out), flush=True)
rnd.shuffle(out)
open(a.out, 'w').write('\n'.join(out) + '\n')
