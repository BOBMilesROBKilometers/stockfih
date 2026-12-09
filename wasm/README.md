# Stockfih WebAssembly core

`engine.c` is a C port of `web/engine.js` compiled to WebAssembly with plain clang (no emscripten, no libc).
It keeps the same board layout, move encoding, zobrist keys, PeSTO evaluation and search, so a fixed-depth
search returns the same move, score and node count as the JS engine (`test_parity.js` checks this), only faster.
Attack tests use bitboards; everything else mirrors the JS code line by line.

## Build and test

```sh
wasm/build.sh                 # -> wasm/stockfih.wasm (1 thread) and wasm/stockfih-mt.wasm (shared memory, Lazy SMP)
node wasm/test_parity.js 8    # perft + eval + fixed-depth search identical to web/engine.js
node wasm/test_nnue.js        # NNUE path: incremental accumulators == full refresh, eval == JS reference
node wasm/bench.js 10         # nodes per second over bench.epd
python3 web/build.py          # inline everything into web/index.html (the play page)
```

## Files

- `engine.c`: the engine. Exports `init`, `set_position`, `search`, `perft`, `set_net`, ...
- `stockfih-wasm.js`: JS glue with the same `search(board, limits)` interface as `Stockfih.Searcher`.
- `smp.js`, `smp-worker.js`: Lazy SMP. One main search thread plus N-1 helper workers, all instantiated on
  one shared `WebAssembly.Memory`, so they share the hash table. Each helper gets its own stack and Thread
  struct; the main thread's move is played. Hash entries carry a checksum, so entries torn by two threads
  writing at once are ignored.
- `match.js`: engine-vs-engine matches (`js`, `wasm`, `wasm:4`, ...); `--tc 10+0.1` plays on a real clock
  with `timeman.js` (`--tma`/`--tmb old` for the previous fixed budget). `vs_stockfish.js`: rating against
  Stockfish `UCI_Elo` levels.

## Threads in the browser

Shared memory between workers needs a cross-origin isolated page (COOP/COEP headers). The play page checks
`crossOriginIsolated` and falls back to one WebAssembly thread, and to the JS engine if WebAssembly fails.

## NNUE

The core reads the net format of the NNUE work (768 -> H x2 -> 1, SCReLU, QA=255, QB=64, scale 400,
file `SFN1` magic, H, int16 W1[768*H], B1[H], W2[2H], int32 B2). `loadNet(bytes)` switches the evaluation
to the net; accumulators are updated incrementally in make/unmake and kept on a stack indexed by ply.
