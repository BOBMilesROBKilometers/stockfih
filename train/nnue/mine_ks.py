#!/usr/bin/env python3
"""Pick middlegame positions where king safety / stranded pieces matter.
  python mine_ks.py --out ks.txt [--workers 4] [--stats] files...   (lines FEN|...; gz ok)
Keeps: not in check, at least one queen, >= 18 men, and either king exposed:
  score >= 2 from: open/half-open file on or next to king (own pawn missing) with an enemy rook/queen on board (1 each, max 2),
  enemy queen within 3 squares of the king (1), >= 2 enemy pieces attacking the king zone (1), missing 2+ shield pawns (1),
  kings castled on opposite wings with pawn storm (enemy pawn on 4th/5th rank in front of king) (1),
  a queen deep in enemy half on a/b/g/h files or far (>=5) from both kings' zones (stranded) while the other side's king is exposed (1)."""
THR = 2
import sys, gzip, argparse, chess
from multiprocessing import Pool

def kzone(k):
    f, r = chess.square_file(k), chess.square_rank(k)
    return [chess.square(ff, rr) for ff in range(max(0,f-1), min(7,f+1)+1) for rr in range(max(0,r-1), min(7,r+1)+1)]

def exposure(b, c):
    k = b.king(c); f, r = chess.square_file(k), chess.square_rank(k); enemy = not c
    own_p = b.pieces(chess.PAWN, c); s = 0
    heavy = b.pieces(chess.ROOK, enemy) | b.pieces(chess.QUEEN, enemy)
    if heavy:
        openf = sum(1 for ff in range(max(0,f-1), min(7,f+1)+1) if not (own_p & chess.BB_FILES[ff]))
        s += min(2, openf)
    q = b.pieces(chess.QUEEN, enemy)
    if any(chess.square_distance(x, k) <= 3 for x in q): s += 1
    att = set()
    for sq in kzone(k):
        for a in b.attackers(enemy, sq):
            if b.piece_type_at(a) != chess.KING: att.add(a)
    if len(att) >= 2: s += 1
    fwd = 1 if c == chess.WHITE else -1
    shield = 0
    for ff in range(max(0,f-1), min(7,f+1)+1):
        for dr in (1, 2):
            rr = r + fwd*dr
            if 0 <= rr <= 7 and chess.square(ff, rr) in own_p: shield += 1; break
    if shield <= 1 and (r == (0 if c else 7)): s += 1
    return s

def stranded(b, c):
    # queen of colour c far from home action: deep in enemy half and far from both kings
    for q in b.pieces(chess.QUEEN, c):
        r = chess.square_rank(q); deep = r >= 4 if c else r <= 3
        far = min(chess.square_distance(q, b.king(c)), chess.square_distance(q, b.king(not c))) >= 4
        if deep and (chess.square_file(q) in (0,1,6,7) or far): return True
    return False

def keep(line):
    fen = line.split('|')[0]
    try: b = chess.Board(fen)
    except Exception: return None
    if b.is_check() or not (b.queens) or chess.popcount(b.occupied) < 18: return None
    ew, eb = exposure(b, chess.WHITE), exposure(b, chess.BLACK)
    wk, bk = chess.square_file(b.king(chess.WHITE)), chess.square_file(b.king(chess.BLACK))
    if abs(wk - bk) >= 3:
        if any(chess.square_file(p) in range(max(0,wk-1),min(7,wk+1)+1) and chess.square_rank(p) <= 4 for p in b.pieces(chess.PAWN, chess.BLACK)): ew += 1
        if any(chess.square_file(p) in range(max(0,bk-1),min(7,bk+1)+1) and chess.square_rank(p) >= 3 for p in b.pieces(chess.PAWN, chess.WHITE)): eb += 1
    if eb >= 1 and stranded(b, chess.WHITE): ew += 1   # White's queen away while its king can be hit
    if ew >= 1 and stranded(b, chess.BLACK): eb += 1
    return line if max(ew, eb) >= THR else None

def lines(files):
    for fn in files:
        f = gzip.open(fn, 'rt') if fn.endswith('.gz') else open(fn)
        for l in f:
            if l.strip(): yield l.strip()

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--out', required=True); ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--limit', type=int, default=0); ap.add_argument('files', nargs='+'); a = ap.parse_args()
    n = k = 0
    with open(a.out, 'w') as out, Pool(a.workers) as pool:
        for r in pool.imap(keep, lines(a.files), chunksize=2000):
            n += 1
            if r: out.write(r + '\n'); k += 1
            if a.limit and n >= a.limit: break
    print(f'{n} read, {k} kept ({100*k/max(1,n):.1f}%)', file=sys.stderr)
