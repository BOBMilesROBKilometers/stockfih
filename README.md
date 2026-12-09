# stockfih
Stockfih is basically a less intellegent stockfish

## Baseline engine

A classical "Deep Blue style" engine: alpha-beta search plus a handcrafted evaluation, written in Python with python-chess.

## Run it
```
pip install chess
python stockfih.py           # speaks UCI; add it to Arena / Cute Chess / BanksiaGUI as an engine
python tests/test_tactics.py # sanity checks (mates, forks, hanging pieces)
python match.py --games 20 --elo 1600 --tc 10+0.1   # play vs strength-limited Stockfish
```
`match.py` needs a Stockfish binary (`apt install stockfish`, or `--stockfish path/to/stockfish`).

## What's inside
- `stockfih/search.py`: negamax with PVS, iterative deepening, aspiration windows, transposition table, quiescence search (delta pruning + cheap losing-capture filter), check extensions, null-move pruning, reverse futility pruning, futility/late-move pruning, late move reductions, killer and history heuristics, MVV-LVA ordering, repetition and 50-move detection, time management.
- `stockfih/evaluate.py`: tapered PeSTO material + piece-square tables, bishop pair, doubled/isolated/passed pawns (cached), rook on open file, tempo, drawish-ending scaling.
- `stockfih/uci.py`: UCI protocol (go with clocks/movetime/depth/nodes/infinite, stop, Hash option).

## Designed for the next steps
`Searcher(evaluator=fn)` takes any `fn(board) -> centipawns (side to move)`. A model trained on master games (Tal, Fischer, Carlsen) and then improved through self-play can be dropped in without touching the search.

## Limits
Python move generation gives roughly 30-40k nodes/second, which is the main ceiling. Search depth is around 8-10 ply in a few seconds.

## Opening book
Stockfih plays its first moves from `data/books/masters_analyzed.bin` (UCI options `OwnBook`, `BookFile`).
The book is built from ~20,700 master games (Tal, Fischer, Carlsen, Kasparov, Capablanca, Karpov, Alekhine,
Botvinnik, Petrosian, Kramnik, Anand, Nakamura), and every move masters played at least 4 times was checked by Stockfish:
```
python data/build_tree.py data/analysis/tree.json data/games/*.pgn --plies 24
python data/analyze_book.py data/analysis/tree.json data/analysis/evals.jsonl --min-games 4 --depth 16
python data/make_analyzed_book.py data/analysis/tree.json data/analysis/evals.jsonl data/books/masters_analyzed.bin --report data/analysis/report.txt
```
A move stays in the book only if it is within 35 centipawns of the best master move and doesn't leave the mover worse than -1.2 pawns.
Kept moves are weighted by how often masters played them, how well they scored, and how close they are to Stockfish's choice.
`data/analysis/report.txt` lists the most popular master moves that were thrown out.
