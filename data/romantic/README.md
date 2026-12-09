# Romantic chess: study data (not used in play)

Stockfih's play is unchanged by this folder. It collects what the Romantic attacking players did, checked by
Stockfish 16, so a later step can teach it from this (opening book, training positions, test suite).

## Games
`collect.py` merges 5,542 games of Morphy, Anderssen, Blackburne, Bird, Zukertort, Chigorin, Janowski,
Marshall, Spielmann and Steinitz before 1873 (PgnMentor player files, mirrored at github.com/rozim/ChessData)
into `data/games/romantic.pgn` (kept out of git; copy in the project files under engine/data/games/).

## Sacrifices (`find_sacrifices.py`)
A sacrifice = the Romantic player's move after which they are 2+ points of material down and stay down 6
plies later. 1,843 found. Stockfish (1M nodes) judged each against its own best move:

| Player | Sacrifices | Brilliant | Sound | Unsound |
|---|---|---|---|---|
| Anderssen | 355 | 118 | 34 | 203 |
| Marshall | 317 | 97 | 22 | 198 |
| Spielmann | 300 | 122 | 49 | 129 |
| Blackburne | 268 | 76 | 24 | 168 |
| Chigorin | 232 | 79 | 29 | 124 |
| Bird | 157 | 43 | 11 | 103 |
| Steinitz (pre-1873) | 83 | 45 | 8 | 30 |
| Morphy | 75 | 36 | 5 | 34 |
| Zukertort | 56 | 22 | 5 | 29 |
| **All** | **1,843** | **638** | **187** | **1,018** |

Brilliant = Stockfish's choice or within 30 cp of it and not worse than -30 cp. Unsound also counts plain blunders
that lost material. Of decided games, the Romantic player won 86% after a brilliant sacrifice and 19% after an unsound one.
Records: `sacrifices.jsonl`. The 638 brilliant ones are a test suite: `brilliant.epd`.

## Can Stockfih find them? (`wasm/solve_epd.js`)
`node wasm/solve_epd.js data/romantic/brilliant.epd --movetime 1000 --out data/romantic/solve_1s.txt`
WASM core with the NNUE net, 1 thread, 1 s per position: **425 / 638 found (66.6%)**. By size of the sacrifice:
2 points 62%, a piece 68%, a rook 65%, the queen 74%. Per-position results: `solve_1s.txt`.

## Gambits (`gambits.py`, `gambits.txt`)
Opening tree of the games (`build_tree.py`, 20 plies) with every move played 4+ times scored by Stockfish at
depth 15 (`analyze_book.py`). `make_analyzed_book.py` turns it into `romantic_analyzed.bin` (2,820 positions,
in the project files; not used by any engine). `gambits.txt` lists each classic gambit: games, the gambiteer's
score, Stockfish's verdict. The King's Gambit (518 games, 55%) costs about 0.7 pawns against 2.Nf3; the Evans
(311 games, 60%) is nearly free (-8 cp); Kieseritzky and Muzio lines are about a pawn worse for White.

## Rebuild
```
python data/romantic/collect.py data/romantic/raw/*.pgn --out data/games/romantic.pgn
python data/romantic/find_sacrifices.py data/games/romantic.pgn data/romantic/sacrifices.jsonl --epd data/romantic/brilliant.epd --nodes 1000000
python data/build_tree.py data/romantic/tree.json data/games/romantic.pgn --plies 20
python data/analyze_book.py data/romantic/tree.json data/romantic/evals.jsonl --min-games 4 --depth 15
python data/make_analyzed_book.py data/romantic/tree.json data/romantic/evals.jsonl data/romantic/romantic_analyzed.bin --report data/romantic/book_report.txt
python data/romantic/gambits.py data/romantic/tree.json data/romantic/evals.jsonl > data/romantic/gambits.txt
```
