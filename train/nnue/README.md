# Training Stockfih's neural network (NNUE)

The net is 768 inputs (piece × square, seen from each side) → 128 hidden units per side (SCReLU) → 1 output,
plus a piece-square lane that starts from the PeSTO tables. The file format and the inference code are in
`web/engine.js` (`loadNet`), with the hot loops in WebAssembly SIMD (`web/nnue_simd/nnue.c`). The WASM core in
`wasm/` reads the same files. The shipped net is `web/stockfih.nnue`.

What worked: copy Stockfish's **static** evaluation (`eval` command) on **quiet** positions (not in check, and
the classical static eval equals the quiescence score). Nets trained on Stockfish *search* scores lost 60-150 Elo.

    # 1. positions: master games (all plies) and fast engine self-play
    python extract_positions.py --pgn ../../data/games/*.pgn --every 1 --out positions_all.txt
    node gen_positions.js --openings 8moves.epd --games 18000 --nodes 400 --random 0.08 --seed 1 --out gen1.txt
    # (keep only quiet master positions: see quiet filter in gen_positions.js)
    # 2. labels: Stockfish static eval, ~3000 positions/s per process
    python label_static.py --in fens.txt --out labeled.txt --workers 4
    # 3. train (CPU is fine: ~6 min for 2.3M positions) and test
    python train.py --data labeled.txt --hidden 128 --psqt --lambda 1.0 --epochs 15 --batch 4096 --out net.bin
    node ../match.js --a ../../web/engine.js --na net.bin --b old_engine.js --openings 8moves.epd --games 300 --movetime 100
    node ../../wasm/match.js --a wasm --b wasm --neta net.bin --netb ../../web/stockfih.nnue --movetime 100

`label.py` (Stockfish search scores) and `--residual` (net corrects the classical eval) are kept for experiments.

Results (Dec 2026, 2.3M positions): 128-wide net +180 ± 40 Elo vs the classical JS engine and +131 ± 43 in the
WASM core at 100 ms/move. A 256-wide net on the same data was 91 Elo worse than the 128-wide one.

Self-play round 1 (Dec 2026): the shipped net played 24k fast games against itself (`gen_positions.js --net`),
1.38M new quiet positions were labelled the same way, and a new net was trained on all 3.7M positions.
It beat the previous net by +50 ± 33 Elo (260 games, WASM core, 100 ms/move) and replaced it.

Self-play round 2: 12k normal games plus 24k games started from endgame positions (master positions with
7-12 pieces), 1.98M new positions, retrained on all 5.7M. +36 ± 28 vs round 1 (300 games), +14 ± 22 from
endgame starts (200 games).

Grandmaster positions (Dec 2026): 1.2M games where both players are rated 2400+ (the `mega2400_part_*.pgn`
files of github.com/rozim/ChessData, a mirror of KingBase, TWIC and other collections; raw.githubusercontent.com
is reachable from cloud sessions where pgnmentor and lichess are not). `extract_gm.py --every 3` gave 26.9M
positions, 23.5M after removing duplicates and positions already in the data, 17.2M quiet (`quiet_filter.js`).
6M of them were labelled with `label_static.py` and added to the 5.7M round-2 positions. The net trained on all
11.7M beat the round-2 net by **+137 ± 30 Elo** (400 games, WASM core, 100 ms/move, same gate as the workflow).
The self-play workflow builds its own 6M set once with `build_gm_data.sh`, keeps it in the nnue-data release (gm.txt.gz) and always trains on it
plus the newest self-play positions. 11M more quiet GM positions (unlabelled) are in the project files.

    python extract_gm.py --every 3 --outdir pos/ mega2400_part_*.pgn
    cat pos/*.pos | shuf | awk -F'|' '{split($1,f," "); k=f[1]" "f[2]; if(!(k in s)){s[k]=1; print}}' > uniq.txt
    node quiet_filter.js ../../web/engine.js uniq.txt quiet.txt
    python label_static.py --in quiet.txt --out gm_static.txt --workers 4

All grandmaster positions (Dec 2026): the other 11.2M quiet GM positions were labelled too, and a net trained on
22.9M (5.7M round-2 + 17.2M GM) beat the 11.7M net by **+68 ± 25 Elo** (400 games, same gate) and replaced it.
More data keeps helping: about +140 from the first 6M GM positions, +68 more from the next 11M.
`build_gm_data.sh` now defaults to all 33 files and up to 17M positions.

KingBase 2017 (Dec 2026): the 55 `Kingbase/KingBase2017-*.pgn` files of rozim/ChessData (about 2M games, players
rated 2000+). `extract_gm.py --every 3` gave 36M positions, 31.7M not already in the data, 7.0M quiet (the quiet
filter on the current engine.js is stricter than before). Net on 29.9M (5.7M self-play + 17.2M 2400+ + 7.0M
KingBase) vs the 22.9M net: +29.6 ± 27.6 and +15.6 ± 25.2 in two 400-game gates, about **+23 ± 19 over 800 games**.
Smaller gain than the 2400+ positions gave: the net is approaching what 128 hidden units and this data can do.
The self-play workflow does not build the KingBase set (only the 2400+ set); its nets are gated against this one.

256-wide net (Dec 2026): on the same 29.9M positions a 256-wide net reaches a much lower loss (val 0.00112 vs
0.00133) but runs about 23% slower in the WASM core (1.23M vs 1.60M nps, bench depth 11). At equal time it tied
the 128-wide net at 100 ms/move (+3.5 ± 26, 400 games) and won at 300 ms/move (**+37 ± 28**, 300 games), where
real games are played (the Lichess bot and the play page think for a second or more). It replaced the 128-wide
net, and the self-play workflow now trains 256-wide nets (`HIDDEN` in selfplay_round.sh). On 2.3M positions
256 had been 91 Elo worse: the bigger net needed the bigger dataset.

Endgame labels (Dec 2026): the Lichess bot's real mistakes were evaluation errors in 5-9 piece endgames (16x more
thinking time fixed only 2 of 11). About 22% of the 29.9M training positions already have 5-12 pieces, so the
weak part was the label: Stockfish's static eval misses pawn races and similar. 3M of those endgame positions
were relabelled with a real Stockfish 16 search (`label_endgame.py`, 50k nodes each, mates and scores clipped to
±2500; mean difference from the static label 145 cp). That is ~40 CPU-hours, so it ran on GitHub Actions
(`.github/workflows/nnue-endgame-label.yml`: 24 jobs, triggered by pushing `train/nnue/endgame_data/RUN` with
the input shards on a `claude/` branch). The shipped net was then fine-tuned, not retrained
(`train.py --init web/stockfih.nnue`, which loads a shipped .nnue exactly): 3 epochs, lr 2e-4, on 7M random
static-labelled positions + 2.87M search-labelled endgames + 0.13M leftover endgames (~7 min on 4 cores).

Result vs the previous net (WASM core, every start played with both colours): from endgame starts
(`openings/endgames.epd`, 7-12 piece master positions) **+21.7 ± 12.3** (400 games, 100 ms/move) and
**+18.5 ± 13.0** (300 games, 300 ms/move); from normal openings neutral: -1.7 ± 25.0 (400 games, 100 ms) and
-5.8 ± 26.7 (300 games, 300 ms). A control fine-tune with the same recipe but only the old static labels was
-6.9 ± 15.3 from endgame starts, so the gain comes from the search labels, not from the extra training.
Shipped as web/stockfih.nnue. Data: project files engine/nnue/endgame/ (eg_search_50k_2.9m.txt.gz).
