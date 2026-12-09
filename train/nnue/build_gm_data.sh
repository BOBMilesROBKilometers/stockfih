#!/usr/bin/env bash
# Build the labelled grandmaster set for the NNUE: games where both players are 2400+ (github.com/rozim/ChessData
# mega2400_part_*.pgn: KingBase, TWIC and more), quiet positions only, labelled with Stockfish's static eval.
#   WORK=work PARTS=33 POSITIONS=17000000 train/nnue/build_gm_data.sh   -> $WORK/gm.txt  (FEN|cp|result|-)
# Run by the self-play workflow once (it keeps the result in the nnue-data release as gm.txt.gz).
set -euo pipefail
cd "$(dirname "$0")/../.."
WORK=${WORK:-work}; P=${PROCS:-$(nproc)}; PARTS=${PARTS:-33}; POSITIONS=${POSITIONS:-17000000}
STOCKFISH=${STOCKFISH:-$(command -v stockfish || echo /usr/games/stockfish)}
N=train/nnue; G="$WORK/gm_build"; mkdir -p "$G/pgn" "$G/pos"
for i in $(seq -f %02g 1 "$PARTS"); do
  echo "https://raw.githubusercontent.com/rozim/ChessData/master/mega2400_part_$i.pgn"
done | (cd "$G/pgn" && xargs -P 4 -n 1 curl -fsS -O --retry 3)
python3 -I $N/extract_gm.py --every 3 --procs "$P" --outdir "$G/pos" "$G"/pgn/*.pgn | tail -n 2
cat "$G"/pos/*.pos | shuf | awk -F'|' '{split($1,f," "); k=f[1]" "f[2]; if(!(k in s)){s[k]=1; print}}' > "$G/uniq.txt"
rm -rf "$G/pgn" "$G/pos"
split -n l/"$P" -d "$G/uniq.txt" "$G/chunk_"
for c in "$G"/chunk_*; do node $N/quiet_filter.js web/engine.js "$c" "$c.q" & done; wait
cat "$G"/chunk_*.q | awk -v n="$POSITIONS" 'NR <= n' > "$G/quiet.txt"
python3 -I $N/label_static.py --in "$G/quiet.txt" --out "$WORK/gm.txt" --workers "$P" --stockfish "$STOCKFISH"
rm -rf "$G" "$WORK"/gm.txt.part*
echo "grandmaster positions: $(wc -l < "$WORK/gm.txt")"
