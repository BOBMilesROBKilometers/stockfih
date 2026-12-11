#!/usr/bin/env python3
"""Train Stockfih's NNUE (768 -> H x2 -> 1, SCReLU) on Stockfish-labelled positions.
  python train.py --data labeled.txt --hidden 128 --epochs 30 --out net.bin [--lambda 0.75]
Data lines: FEN|score(cp, White's view)|result(1/0.5/0)|bestmove (from label.py).
Target = lambda * sigmoid(score/400) + (1 - lambda) * result, from the side to move's view.
Writes the quantised net (format read by loadNet in web/engine.js)."""
import argparse, os, struct, time
import numpy as np, torch, torch.nn as nn

QA, QB, SCALE = 255, 64, 400
PIECES = 'PNBRQKpnbrqk'

def parse(path, cache):
    if cache and os.path.exists(cache):
        d = np.load(cache); return d['wf'], d['bf'], d['stm'], d['score'], d['result']
    with open(path) as f: n = sum(1 for l in f if l.strip())
    lines = (l for l in open(path) if l.strip())  # streamed: big datasets don't fit in memory as a list
    wf = np.full((n, 32), 768, np.int16); bf = np.full((n, 32), 768, np.int16)
    stm = np.zeros(n, np.int8); score = np.zeros(n, np.float32); result = np.zeros(n, np.float32)
    for i, l in enumerate(lines):
        fen, sc, res = l.split('|')[:3]
        parts = fen.split(); k = 0; r = 7; f = 0
        for ch in parts[0]:
            if ch == '/': r -= 1; f = 0
            elif ch.isdigit(): f += int(ch)
            else:
                pi = PIECES.index(ch); c, t = pi // 6, pi % 6; s = r * 8 + f
                wf[i, k] = (c * 6 + t) * 64 + s
                bf[i, k] = ((1 - c) * 6 + t) * 64 + (s ^ 56)
                k += 1; f += 1
        stm[i] = 1 if parts[1] == 'b' else 0
        score[i] = float(sc); result[i] = float(res)
    if cache: np.savez(cache, wf=wf, bf=bf, stm=stm, score=score, result=result)
    return wf, bf, stm, score, result

# PeSTO material + piece-square values (same tables as web/engine.js), used to start the PSQT path.
MG_VALUE = [82, 337, 365, 477, 1025, 0]; EG_VALUE = [94, 281, 297, 512, 936, 0]
def pesto_psqt():
    import re, pathlib
    src = (pathlib.Path(__file__).resolve().parents[2] / 'web' / 'engine.js').read_text()
    def tables(name):
        block = src[src.index(f'{name} = [null,'):]
        rows = re.findall(r'\[([-0-9,\s]+)\]', block[:block.index(']];') + 2])
        return [list(map(int, r.split(','))) for r in rows[:6]]
    mg, eg = tables('MG_PST'), tables('EG_PST')
    v = np.zeros(769, np.float32)
    for t in range(6):
        for s in range(64):
            own = (MG_VALUE[t] + mg[t][s ^ 56] + EG_VALUE[t] + eg[t][s ^ 56]) / 2   # own piece on oriented square s
            opp = (MG_VALUE[t] + mg[t][s] + EG_VALUE[t] + eg[t][s]) / 2
            v[t * 64 + s] = own; v[(6 + t) * 64 + s] = -opp
    return v

class Net(nn.Module):
    def __init__(self, H, psqt=False):
        super().__init__()
        self.ft = nn.EmbeddingBag(769, H, mode='sum', padding_idx=768)
        self.ftb = nn.Parameter(torch.zeros(H))
        self.out = nn.Linear(2 * H, 1)
        self.psqt = None
        with torch.no_grad():
            self.ft.weight.uniform_(-0.1, 0.1); self.ft.weight[768].zero_()
        if psqt:
            self.psqt = nn.EmbeddingBag(769, 1, mode='sum', padding_idx=768)
            with torch.no_grad(): self.psqt.weight.copy_(torch.from_numpy(pesto_psqt())[:, None] / SCALE)
            with torch.no_grad(): self.out.weight.mul_(0.1)
    def forward(self, us, them):
        a = torch.clamp(self.ft(us) + self.ftb, 0, 1) ** 2
        b = torch.clamp(self.ft(them) + self.ftb, 0, 1) ** 2
        y = self.out(torch.cat([a, b], 1)).squeeze(1)
        if self.psqt is not None: y = y + (self.psqt(us) - self.psqt(them)).squeeze(1) / 2
        return y

def export(net, path, magic=0x314e4653):
    H = net.ftb.shape[0]
    if net.psqt is not None: return export_psqt(net, path)
    w1 = np.round(net.ft.weight.detach().numpy()[:768] * QA).clip(-32767, 32767).astype('<i2')
    b1 = np.round(net.ftb.detach().numpy() * QA).clip(-32767, 32767).astype('<i2')
    w2 = np.round(net.out.weight.detach().numpy()[0] * QB).clip(-32767, 32767).astype('<i2')
    b2 = int(round(float(net.out.bias.detach()[0]) * QA * QB))
    with open(path, 'wb') as f:
        f.write(struct.pack('<II', magic, H)); f.write(w1.tobytes()); f.write(b1.tobytes()); f.write(w2.tobytes()); f.write(struct.pack('<i', b2))

def export_psqt(net, path):
    # 'SFN2': each W1 row has H + 8 int16 lanes; lane H holds the PSQT value in cp (scaled by 1/2 for
    # the (us - them) / 2 average), lanes H+1..H+7 are zero. B1 has H + 8 lanes too.
    H = net.ftb.shape[0]; HA = H + 8
    w1 = np.zeros((768, HA), np.float64)
    w1[:, :H] = np.round(net.ft.weight.detach().numpy()[:768] * QA)
    w1[:, H] = np.round(net.psqt.weight.detach().numpy()[:768, 0] * SCALE / 2 * 4)  # quarter-cp units
    b1 = np.zeros(HA); b1[:H] = np.round(net.ftb.detach().numpy() * QA)
    w2 = np.round(net.out.weight.detach().numpy()[0] * QB)
    b2 = int(round(float(net.out.bias.detach()[0]) * QA * QB))
    with open(path, 'wb') as f:
        f.write(struct.pack('<II', 0x324e4653, H))
        f.write(w1.clip(-32767, 32767).astype('<i2').tobytes()); f.write(b1.clip(-32767, 32767).astype('<i2').tobytes())
        f.write(w2.clip(-32767, 32767).astype('<i2').tobytes()); f.write(struct.pack('<i', b2))

def load_bin(net, path):
    # inverse of export_psqt: start from a shipped SFN2 net (quantised, so close to but not exactly the float net)
    raw = open(path, 'rb').read(); magic, H = struct.unpack('<II', raw[:8]); HA = H + 8
    assert magic == 0x324e4653 and H == net.ftb.shape[0] and net.psqt is not None, 'need an SFN2 net of the same width'
    a = np.frombuffer(raw, '<i2', offset=8); o = 768 * HA
    w1 = a[:o].reshape(768, HA).astype(np.float32); b1 = a[o:o + HA].astype(np.float32); w2 = a[o + HA:o + HA + 2 * H].astype(np.float32)
    b2 = struct.unpack('<i', raw[8 + 2 * (o + HA + 2 * H):][:4])[0]
    with torch.no_grad():
        net.ft.weight[:768] = torch.from_numpy(w1[:, :H] / QA); net.ftb.copy_(torch.from_numpy(b1[:H] / QA))
        net.psqt.weight[:768, 0] = torch.from_numpy(w1[:, H] / 4 * 2 / SCALE)
        net.out.weight[0] = torch.from_numpy(w2 / QB); net.out.bias[0] = b2 / (QA * QB)

def mirror(f):  # a-file <-> h-file, keep padding (768)
    return torch.where(f == 768, f, f ^ 7)

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True); ap.add_argument('--cache')
    ap.add_argument('--hidden', type=int, default=128); ap.add_argument('--epochs', type=int, default=30)
    ap.add_argument('--batch', type=int, default=16384); ap.add_argument('--lr', type=float, default=1e-3)
    ap.add_argument('--lambda', dest='lam', type=float, default=0.75)
    ap.add_argument('--out', required=True); ap.add_argument('--threads', type=int, default=4)
    ap.add_argument('--psqt', action='store_true', help='add a PeSTO-initialised piece-square path')
    ap.add_argument('--mirror', action='store_true', help='augment with left-right mirrored positions')
    ap.add_argument('--wd', type=float, default=0.0)
    ap.add_argument('--init', help='start from this .pt state or shipped SFN2 .bin net (fine-tune the previous net)')
    ap.add_argument('--residual', help='int32 file of the classical eval (side to move, cp) per data line; '
                    'the net then learns a correction on top of it (exported as an SFN3 net)')
    a = ap.parse_args()
    torch.set_num_threads(a.threads); torch.manual_seed(1)
    t0 = time.time()
    wf, bf, stm, score, result = parse(a.data, a.cache)
    n = len(stm); print(f'{n} positions parsed in {time.time() - t0:.0f}s', flush=True)
    # side-to-move view
    s = torch.from_numpy(stm.astype(np.bool_))
    # side-to-move features in place, kept int16 and widened per batch (10M+ positions fit in a few GB)
    sb = stm.astype(np.bool_); tmp = wf[sb].copy(); wf[sb] = bf[sb]; bf[sb] = tmp; del tmp
    us = torch.from_numpy(wf); them = torch.from_numpy(bf)
    sc = torch.from_numpy(score); rs = torch.from_numpy(result)
    sc = torch.where(s, -sc, sc); rs = torch.where(s, 1 - rs, rs)
    target = a.lam * torch.sigmoid(sc / SCALE) + (1 - a.lam) * rs
    base = torch.from_numpy(np.fromfile(a.residual, np.int32).astype(np.float32)) / SCALE if a.residual else torch.zeros(n)
    perm = torch.randperm(n); nval = min(50000, n // 20)
    vi, ti = perm[:nval], perm[nval:]
    if a.mirror:
        us = torch.cat([us[ti], mirror(us[ti]), us[vi]]); them = torch.cat([them[ti], mirror(them[ti]), them[vi]])
        target = torch.cat([target[ti], target[ti], target[vi]]); base = torch.cat([base[ti], base[ti], base[vi]])
        nt = 2 * len(ti); ti = torch.arange(nt); vi = torch.arange(nt, nt + len(vi))
    net = Net(a.hidden, a.psqt)
    if a.init and not a.init.endswith('.pt'): load_bin(net, a.init)
    elif a.init: net.load_state_dict(torch.load(a.init))
    if a.residual:
        with torch.no_grad(): net.out.weight.mul_(0.01); net.out.bias.zero_()
    opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=a.wd)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, a.epochs)
    lim1, lim2 = 32767 / QA, 32767 / QB / 256  # keep quantised values in range (w2 bound keeps the sum sane)
    def loss_on(idx):
        out = net(us[idx].long(), them[idx].long()) + base[idx]  # net output is in units of SCALE cp
        return ((torch.sigmoid(out) - target[idx]) ** 2).mean()
    for ep in range(a.epochs):
        net.train(); tp = ti[torch.randperm(len(ti))]; tot = 0; nb = 0
        for k in range(0, len(tp), a.batch):
            idx = tp[k:k + a.batch]
            loss = loss_on(idx)
            opt.zero_grad(); loss.backward(); opt.step()
            with torch.no_grad():
                net.ft.weight.clamp_(-lim1, lim1); net.ftb.clamp_(-lim1, lim1); net.out.weight.clamp_(-1.98, 1.98)
            tot += loss.item(); nb += 1
        sched.step()
        net.eval()
        with torch.no_grad(): vl = loss_on(vi).item()
        print(f'epoch {ep + 1}/{a.epochs} train {tot / nb:.5f} val {vl:.5f} ({time.time() - t0:.0f}s)', flush=True)
        export(net, a.out, 0x334e4653 if a.residual else 0x314e4653); torch.save(net.state_dict(), a.out + '.pt')
    print('wrote', a.out)
