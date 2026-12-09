# Stockfih plays the winning side of each position vs Stockfish at a set UCI_Elo; reports wins/draws/losses and plies to win.
# usage: python3 train/endgame_convert.py train/endgame_won.epd LABEL [--root REPO] [--ms 200] [--elo 2600] [--n 4]
# Positions: 138 endgames (6-12 pieces) from Carlsen/Karpov/Anand games that Stockfish 16 scores +2.5..+9 for the side to move.
# Needs python-chess, node and /usr/games/stockfish. Results go to /tmp/eg/LABEL.jsonl.
import sys, os, argparse, chess, chess.engine, concurrent.futures as cf, json
ap=argparse.ArgumentParser(); ap.add_argument('epd'); ap.add_argument('label'); ap.add_argument('--env',default='')
ap.add_argument('--root',default='/home/user/stockfih'); ap.add_argument('--ms',type=int,default=200)
ap.add_argument('--elo',type=int,default=1320); ap.add_argument('--skill',type=int,default=-1); ap.add_argument('--n',type=int,default=4); ap.add_argument('--max',type=int,default=400)
ap.add_argument('--limit',type=int,default=0)
a=ap.parse_args()
fens=[l.strip() for l in open(a.epd) if l.strip()]
if a.limit: fens=fens[:a.limit]
def play(fen):
    env=dict(os.environ, STOCKFIH_ENGINE='wasm'); 
    for kv in a.env.split(): k,v=kv.split('=',1); env[k]=v
    me=chess.engine.SimpleEngine.popen_uci(['node',a.root+'/uci.js'],env=env)
    me.configure({'Threads':1}) if 'Threads' in me.options else None
    sf=chess.engine.SimpleEngine.popen_uci('/usr/games/stockfish')
    if a.skill>=0: sf.configure({'Skill Level':a.skill})
    else: sf.configure({'UCI_LimitStrength':True,'UCI_Elo':a.elo})
    b=chess.Board(fen); col=b.turn; moves=[]
    try:
        while not b.is_game_over(claim_draw=True) and len(moves)<a.max:
            e = me if b.turn==col else sf
            r=e.play(b,chess.engine.Limit(time=a.ms/1000), game=fen if e is me else None)
            b.push(r.move); moves.append(r.move.uci())
    finally:
        me.quit(); sf.quit()
    o=b.outcome(claim_draw=True)
    res = 'W' if o and o.winner==col else 'L' if o and o.winner is not None else 'D'
    why = o.termination.name if o else 'maxplies'
    return fen,res,len(moves),why,b.halfmove_clock
W=D=L=0; pl=[]; os.makedirs('/tmp/eg',exist_ok=True); out=open(f'/tmp/eg/{a.label}.jsonl','w')
with cf.ThreadPoolExecutor(a.n) as ex:
    for fen,res,n,why,hm in ex.map(play,fens):
        out.write(json.dumps([fen,res,n,why])+'\n'); out.flush()
        if res=='W': W+=1; pl.append(n)
        elif res=='D': D+=1
        else: L+=1
        if res!='W': print(res,why,n,fen,flush=True)
print(f'{a.label}: W{W} D{D} L{L} of {len(fens)}; avg plies to win {sum(pl)/max(1,len(pl)):.0f}',flush=True)
