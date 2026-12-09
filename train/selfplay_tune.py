#!/usr/bin/env python3
"""Texel-tune Stockfih's whole evaluation (piece-square tables included) on self-play data.

Input: lines "FEN|score|result" written by train/selfplay_gen.js (score = search score in cp,
White's view; result = 1 / 0.5 / 0 for White). The evaluation is linear in its weights, so
each position becomes a sparse feature row and we minimise
    mean((sigmoid(X w) - target)^2) + reg * |w - w0|^2,
where target = lam * game result + (1 - lam) * sigmoid(search score). Mixing in the search
score (as Leela/NNUE trainers do) gives a much less noisy signal than the result alone.

    python train/selfplay_tune.py data/*.txt --start params.json --out new_params.json
"""
import argparse
import json
import random
import sys
from multiprocessing import Pool

import chess
import numpy as np
import scipy.sparse as sp

PIECES = 6
N_PST = PIECES * 64          # per phase
I_MG, I_EG = 0, N_PST
I_BP = 2 * N_PST             # bishop pair mg, eg
I_DB = I_BP + 2              # doubled mg, eg
I_ISO = I_DB + 2             # isolated mg, eg
I_PASS = I_ISO + 2           # passed rank 1..6 (eg full, mg half)
I_ROOK = I_PASS + 6          # rook open, semi-open (mg)
I_TEMPO = I_ROOK + 2
I_MOB_MG = I_TEMPO + 1       # mobility per safe square, knight..queen
I_MOB_EG = I_MOB_MG + 4
I_KATT = I_MOB_EG + 4        # attacks on enemy king zone, knight..queen (mg)
I_SHIELD = I_KATT + 4        # pawn shield (mg)
N = I_SHIELD + 1
EXTRA = list(range(I_MOB_MG, N))
MG_VALUE = [0, 82, 337, 365, 477, 1025, 0]
EG_VALUE = [0, 94, 281, 297, 512, 936, 0]
PHASE_INC = [0, 0, 1, 1, 2, 4, 0]
ADJ = [(chess.BB_FILES[f - 1] if f else 0) | (chess.BB_FILES[f + 1] if f < 7 else 0) for f in range(8)]


def params_to_vec(p):
    w = np.zeros(N)
    for pt in range(1, 7):
        for i in range(64):
            w[I_MG + (pt - 1) * 64 + i] = MG_VALUE[pt] + p["mgPst"][pt - 1][i]
            w[I_EG + (pt - 1) * 64 + i] = EG_VALUE[pt] + p["egPst"][pt - 1][i]
    w[I_BP:I_BP + 2] = p["bishopPair"]
    w[I_DB:I_DB + 2] = p["doubled"]
    w[I_ISO:I_ISO + 2] = p["isolated"]
    w[I_PASS:I_PASS + 6] = p["passed"][1:7]
    w[I_ROOK:I_ROOK + 2] = [p["rookOpen"], p["rookSemi"]]
    w[I_TEMPO] = p["tempo"]
    w[I_MOB_MG:I_MOB_MG + 4] = p.get("mobMg", [0] * 7)[2:6]
    w[I_MOB_EG:I_MOB_EG + 4] = p.get("mobEg", [0] * 7)[2:6]
    w[I_KATT:I_KATT + 4] = p.get("kingAtt", [0] * 7)[2:6]
    w[I_SHIELD] = p.get("shield", 0)
    return w


def vec_to_params(w):
    r = lambda x: int(round(float(x)))
    p = {"mgPst": [], "egPst": []}
    for pt in range(1, 7):
        mg = [r(w[I_MG + (pt - 1) * 64 + i] - MG_VALUE[pt]) for i in range(64)]
        eg = [r(w[I_EG + (pt - 1) * 64 + i] - EG_VALUE[pt]) for i in range(64)]
        if pt == 1:  # pawns never stand on the first or last rank
            for i in list(range(8)) + list(range(56, 64)):
                mg[i] = eg[i] = 0
        p["mgPst"].append(mg)
        p["egPst"].append(eg)
    p["bishopPair"] = [r(w[I_BP]), r(w[I_BP + 1])]
    p["doubled"] = [r(w[I_DB]), r(w[I_DB + 1])]
    p["isolated"] = [r(w[I_ISO]), r(w[I_ISO + 1])]
    p["passed"] = [0] + [r(x) for x in w[I_PASS:I_PASS + 6]] + [0]
    p["rookOpen"], p["rookSemi"] = r(w[I_ROOK]), r(w[I_ROOK + 1])
    p["tempo"] = r(w[I_TEMPO])
    p["mobMg"] = [0, 0] + [r(x) for x in w[I_MOB_MG:I_MOB_MG + 4]] + [0]
    p["mobEg"] = [0, 0] + [r(x) for x in w[I_MOB_EG:I_MOB_EG + 4]] + [0]
    p["kingAtt"] = [0, 0] + [r(x) for x in w[I_KATT:I_KATT + 4]] + [0]
    p["shield"] = r(w[I_SHIELD])
    return p


def features(fen):
    """Sparse row (indices, values) with eval_white = row . w (before integer rounding)."""
    b = chess.Board(fen)
    phase = min(24, sum(PHASE_INC[pt] * chess.popcount(b.pieces_mask(pt, c)) for pt in range(2, 6) for c in (0, 1)))
    a, e = phase / 24.0, 1 - phase / 24.0
    f = {}

    def add(i, v):
        f[i] = f.get(i, 0.0) + v

    for sq, pc in b.piece_map().items():
        pt = pc.piece_type
        if pc.color == chess.WHITE:
            idx, s = sq ^ 56, 1.0
        else:
            idx, s = sq, -1.0
        add(I_MG + (pt - 1) * 64 + idx, s * a)
        add(I_EG + (pt - 1) * 64 + idx, s * e)
    wp, bp = b.pieces_mask(1, True), b.pieces_mask(1, False)
    for color, s in ((True, 1.0), (False, -1.0)):
        if chess.popcount(b.pieces_mask(chess.BISHOP, color)) >= 2:
            add(I_BP, s * a); add(I_BP + 1, s * e)
        own, opp = (wp, bp) if color else (bp, wp)
        for fl in range(8):
            n = chess.popcount(own & chess.BB_FILES[fl])
            if n > 1:
                add(I_DB, s * a * (n - 1)); add(I_DB + 1, s * e * (n - 1))
            if n and not own & ADJ[fl]:
                add(I_ISO, s * a * n); add(I_ISO + 1, s * e * n)
        for sq in chess.scan_forward(own):
            fl, rk = sq & 7, sq >> 3
            files = chess.BB_FILES[fl] | ADJ[fl]
            front = 0
            for rr in (range(rk + 1, 8) if color else range(0, rk)):
                front |= chess.BB_RANKS[rr]
            if not opp & files & front:
                rel = rk if color else 7 - rk
                if 1 <= rel <= 6:
                    add(I_PASS + rel - 1, s * (e + a * 0.5))
        for sq in chess.scan_forward(b.pieces_mask(chess.ROOK, color)):
            fm = chess.BB_FILES[sq & 7]
            if not (wp | bp) & fm:
                add(I_ROOK, s * a)
            elif not own & fm:
                add(I_ROOK + 1, s * a)
    # mobility / king-zone attacks / pawn shield (same definitions as engine.js)
    pawn_att = [0, 0]
    for sq in chess.scan_forward(wp):
        pawn_att[1] |= chess.BB_PAWN_ATTACKS[chess.WHITE][sq]
    for sq in chess.scan_forward(bp):
        pawn_att[0] |= chess.BB_PAWN_ATTACKS[chess.BLACK][sq]
    zone = {}
    for color in (True, False):
        ks = b.king(color)
        zone[color] = chess.BB_KING_ATTACKS[ks] | chess.BB_SQUARES[ks]
        own = wp if color else bp
        kf, kr = ks & 7, ks >> 3
        d = 8 if color else -8
        sh = 0
        for fl in range(max(0, kf - 1), min(7, kf + 1) + 1):
            s1 = kr * 8 + fl + d
            s2 = s1 + d
            if 0 <= s1 < 64 and own & chess.BB_SQUARES[s1]:
                sh += 1
            elif 0 <= s2 < 64 and own & chess.BB_SQUARES[s2]:
                sh += 1
        if sh:
            add(I_SHIELD, (1.0 if color else -1.0) * a * sh)
    for color, s in ((True, 1.0), (False, -1.0)):
        own_occ = b.occupied_co[color]
        bad = pawn_att[0] if color else pawn_att[1]  # squares attacked by enemy pawns
        ez = zone[not color]
        for pt in range(2, 6):
            for sq in chess.scan_forward(b.pieces_mask(pt, color)):
                att = b.attacks_mask(sq)
                cnt = chess.popcount(att & ~own_occ & ~bad)
                za = chess.popcount(att & ez)
                if cnt:
                    add(I_MOB_MG + pt - 2, s * a * cnt); add(I_MOB_EG + pt - 2, s * e * cnt)
                if za:
                    add(I_KATT + pt - 2, s * a * za)
    if not (wp | bp):
        nm = [sum(MG_VALUE[pt] * chess.popcount(b.pieces_mask(pt, c)) for pt in range(2, 6)) for c in (True, False)]
        if abs(nm[0] - nm[1]) < 400:
            f = {k: v / 8 for k, v in f.items()}
    f[I_TEMPO] = 1.0 if b.turn else -1.0
    return list(f.keys()), list(f.values())


def load(paths, limit):
    seen, rows = set(), []
    for pth in paths:
        with open(pth) as fh:
            for line in fh:
                parts = line.strip().split("|")
                if len(parts) != 3:
                    continue
                key = " ".join(parts[0].split()[:4])
                if key in seen:
                    continue
                seen.add(key)
                rows.append((parts[0], float(parts[1]), float(parts[2])))
    random.Random(1).shuffle(rows)
    return rows[:limit] if limit else rows


def build(rows, procs):
    with Pool(procs) as pool:
        feats = pool.map(features, [r[0] for r in rows], chunksize=2000)
    ind, val, ptr = [], [], [0]
    for i, v in feats:
        ind.extend(i); val.extend(v); ptr.append(len(ind))
    return sp.csr_matrix((np.array(val), np.array(ind), np.array(ptr)), shape=(len(rows), N))


def sig(x, k):
    return 1.0 / (1.0 + np.power(10.0, -k * x / 400.0))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data", nargs="+")
    ap.add_argument("--start", required=True, help="params JSON to start from")
    ap.add_argument("--out", required=True)
    ap.add_argument("--lam", type=float, default=0.5, help="weight of game result vs search score")
    ap.add_argument("--reg", type=float, default=2e-9)
    ap.add_argument("--epochs", type=int, default=3000)
    ap.add_argument("--lr", type=float, default=1.0)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--procs", type=int, default=4)
    ap.add_argument("--no-extra", action="store_true", help="keep mobility/king terms fixed (old engine code)")
    a = ap.parse_args()

    rows = load(a.data, a.limit)
    print(f"{len(rows)} unique positions", flush=True)
    X = build(rows, a.procs)
    res = np.array([r[2] for r in rows])
    score = np.array([r[1] for r in rows])
    w0 = params_to_vec(json.load(open(a.start)))
    n_val = len(rows) // 10
    Xt, Xv = X[n_val:], X[:n_val]

    # Scaling constant K: best fit of the current eval to game results.
    base = X @ w0
    ks = np.linspace(0.5, 2.5, 81)
    k = ks[int(np.argmin([np.mean((sig(base, kk) - res) ** 2) for kk in ks]))]
    print(f"K = {k:.3f}", flush=True)
    target = a.lam * res + (1 - a.lam) * sig(score, k)
    tt, tv = target[n_val:], target[:n_val]

    def loss(w, Xm, t):
        return float(np.mean((sig(Xm @ w, k) - t) ** 2))

    print(f"start: train {loss(w0, Xt, tt):.6f} val {loss(w0, Xv, tv):.6f}", flush=True)
    # Adam on the full batch. Only weights that actually occur get updated.
    w = w0.copy()
    m = np.zeros(N); v = np.zeros(N)
    c = k * np.log(10) / 400.0
    XtT = Xt.T.tocsr()
    for ep in range(1, a.epochs + 1):
        s = sig(Xt @ w, k)
        g = XtT @ ((s - tt) * s * (1 - s) * c) * (2.0 / len(tt)) + 2 * a.reg * (w - w0)
        if a.no_extra:
            g[EXTRA] = 0
        m = 0.9 * m + 0.1 * g
        v = 0.999 * v + 0.001 * g * g
        mh = m / (1 - 0.9 ** ep); vh = v / (1 - 0.999 ** ep)
        w -= a.lr * mh / (np.sqrt(vh) + 1e-12)
        if ep % 250 == 0:
            print(f"epoch {ep}: train {loss(w, Xt, tt):.6f} val {loss(w, Xv, tv):.6f}", flush=True)
    p = vec_to_params(w)
    json.dump(p, open(a.out, "w"))
    w_r = params_to_vec(p)
    print(f"final (rounded): train {loss(w_r, Xt, tt):.6f} val {loss(w_r, Xv, tv):.6f}")
    print("bishopPair", p["bishopPair"], "doubled", p["doubled"], "isolated", p["isolated"],
          "passed", p["passed"], "rook", p["rookOpen"], p["rookSemi"], "tempo", p["tempo"])
    mat = [round(float(np.mean(w[I_MG + i * 64 + 8:I_MG + i * 64 + 56] if i == 0 else w[I_MG + i * 64:I_MG + i * 64 + 64]))) for i in range(5)]
    mat_eg = [round(float(np.mean(w[I_EG + i * 64 + 8:I_EG + i * 64 + 56] if i == 0 else w[I_EG + i * 64:I_EG + i * 64 + 64]))) for i in range(5)]
    print("avg piece value mg", mat, "eg", mat_eg)


if __name__ == "__main__":
    sys.exit(main())
