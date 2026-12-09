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
