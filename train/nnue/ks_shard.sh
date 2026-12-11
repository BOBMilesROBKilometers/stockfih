#!/usr/bin/env bash
# One shard of the king-safety dataset (run by .github/workflows/nnue-ks-label.yml):
#   1. fast self-play with the current net from the bot's own Lichess positions and mined GM positions,
#      keeping middlegame positions with an exposed king or stranded queen (mine_ks.py);
#   2. label them plus this shard's mined GM positions with Stockfish searches (label_search.py).
#   SHARD=07 SP_GAMES=6000 NODES=50000 bash train/nnue/ks_shard.sh   -> ks_out/lab_07.txt
set -euo pipefail
cd "$(dirname "$0")/../.."
D=train/nnue/ks_data; N=train/nnue; P=$(nproc); W=ks_out; mkdir -p $W
SHARD=${SHARD:?}; SP_GAMES=${SP_GAMES:-6000}; NODES=${NODES:-50000}
zcat $D/seeds.epd.gz > $W/seeds.epd
for i in $(seq 1 $P); do
  node $N/gen_positions.js --openings $W/seeds.epd --games $SP_GAMES --nodes 400 --random 0.05 \
    --seed $((10#$SHARD * 100 + i)) --net web/stockfih.nnue --out $W/sp_$i.txt 2> $W/sp_$i.log &
done
wait
cat $W/sp_*.txt | sort -u -t'|' -k1,1 > $W/sp.txt
python3 -I $N/mine_ks.py --out $W/sp_ks.txt --workers $P $W/sp.txt
zcat $D/gm_$SHARD.gz > $W/gm.txt
cat $W/gm.txt $W/sp_ks.txt > $W/in.txt; wc -l $W/gm.txt $W/sp_ks.txt
python3 -I $N/label_search.py --in $W/in.txt --out $W/lab_$SHARD.txt --nodes $NODES --workers $P --stockfish ${STOCKFISH:-/usr/games/stockfish}
wc -l $W/lab_$SHARD.txt
