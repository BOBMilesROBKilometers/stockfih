#!/usr/bin/env bash
# One self-play round for the NNUE, unattended (run by .github/workflows/nnue-selfplay.yml, or by hand):
#   1. the current net (web/stockfih.nnue) plays fast games against itself, half from normal openings and
#      half from endgame positions, and quiet positions are kept;
#   2. Stockfish's static eval labels them (label_static.py);
#   3. a new net is trained on the newest MAX_POSITIONS positions (old data + new);
#   4. the new net plays the current one in the WASM core; if it is stronger, the script writes
#      $WORK/ship (the caller then commits $WORK/new.bin as web/stockfih.nnue).
# Needs: node 22, python3 with torch + numpy, Stockfish (STOCKFISH=/path), $WORK/data.txt (older labelled
# positions, may be missing), optionally $WORK/gm.txt (fixed set of labelled grandmaster positions, always
# trained on, never trimmed). Leaves the updated self-play dataset in $WORK/data.txt.
# STAGE=data runs steps 1-2 and updates $WORK/data.txt; STAGE=train runs steps 3-4 on it; default: all.
# (The workflow saves data.txt between the two, so a timeout in training never loses new positions.)
set -euo pipefail
cd "$(dirname "$0")/../.."
WORK=${WORK:-work}; mkdir -p "$WORK"
P=${PROCS:-$(nproc)}
GAMES=${GAMES:-6000}            # games per process
MAX_POSITIONS=${MAX_POSITIONS:-10000000}
GATE_GAMES=${GATE_GAMES:-400}
EPOCHS=${EPOCHS:-15}
STAGE=${STAGE:-all}
HIDDEN=${HIDDEN:-256}           # hidden units per side (256 since Dec 2026: ties 128 at 100 ms, +37 at 300 ms)
STOCKFISH=${STOCKFISH:-$(command -v stockfish || echo /usr/games/stockfish)}
SEED=${SEED:-$(date +%s)}
N=train/nnue
cp web/stockfih.nnue "$WORK/cur.bin"
rm -f "$WORK/ship"
if [ "$STAGE" != train ]; then
rm -f "$WORK"/sp_*.txt
echo "== self-play: $P x $GAMES games"
for i in $(seq 1 "$P"); do
  if [ $((i % 2)) -eq 1 ]; then OP=$N/openings/8moves.epd; R=0.08; else OP=$N/openings/endgames.epd; R=0.05; fi
  node $N/gen_positions.js --openings $OP --games "$GAMES" --nodes 400 --random $R --seed $((SEED + i)) --net "$WORK/cur.bin" --out "$WORK/sp_$i.txt" 2> "$WORK/sp_$i.log" &
done
wait
cat "$WORK"/sp_*.txt | awk 'length > 10' | sort -u -t'|' -k1,1 -S 1G > "$WORK/sp.txt"
echo "new positions: $(wc -l < "$WORK/sp.txt")"
echo "== labelling"
python3 -I $N/label_static.py --in "$WORK/sp.txt" --out "$WORK/sp_static.txt" --workers "$P" --stockfish "$STOCKFISH"
touch "$WORK/data.txt"
cat "$WORK/data.txt" "$WORK/sp_static.txt" | tail -n "$MAX_POSITIONS" > "$WORK/data_new.txt"
mv "$WORK/data_new.txt" "$WORK/data.txt"
fi
[ "$STAGE" = data ] && exit 0
touch "$WORK/gm.txt"
cat "$WORK/gm.txt" "$WORK/data.txt" | shuf > "$WORK/train.txt"
echo "training positions: $(wc -l < "$WORK/train.txt")"
echo "== training"
python3 $N/train.py --data "$WORK/train.txt" --hidden "$HIDDEN" --psqt --lambda 1.0 --epochs "$EPOCHS" --batch 4096 --out "$WORK/new.bin" --threads "$P" | tail -n 3
rm -f "$WORK/train.txt"
echo "== gate: new net vs current net, $GATE_GAMES games at 100 ms/move"
node wasm/match.js --a wasm --b wasm --neta "$WORK/new.bin" --netb "$WORK/cur.bin" --openings $N/openings/8moves.epd \
  --games "$GATE_GAMES" --movetime 100 --concurrency "$P" --seed $((SEED % 1000)) | tail -n 1 | tee "$WORK/gate.txt"
# Ship when the gain is positive and at least 0.6 of its 95% error bar (about 88% one-sided confidence).
python3 - "$WORK" <<'PY'
import re, sys, pathlib
w = pathlib.Path(sys.argv[1]); line = (w / 'gate.txt').read_text()
m = re.search(r'Elo (-?[\d.]+) \+/- ([\d.]+)', line)
elo, err = (float(m.group(1)), float(m.group(2))) if m else (0.0, 999.0)
ok = elo > 0 and elo >= 0.6 * err
print(f'gate: {elo:+.1f} +/- {err:.1f} -> {"SHIP" if ok else "keep current net"}')
if ok: (w / 'ship').write_text(f'{elo:.1f} {err:.1f}\n')
PY
