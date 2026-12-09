#!/bin/sh
# Builds the WebAssembly core. Needs clang + wasm-ld (LLVM 15 or newer). No emscripten or libc.
#   stockfih.wasm     single-threaded, own memory (works on any page)
#   stockfih-mt.wasm  imports a shared WebAssembly.Memory so several workers share one hash table (Lazy SMP)
set -e
cd "$(dirname "$0")"
FLAGS="--target=wasm32 -O3 -nostdlib -msimd128 -mbulk-memory -fno-builtin-memset -Wall -Wno-unused-function"
LD="-Wl,--no-entry -Wl,-z,stack-size=1048576 -Wl,--export=__heap_base"
clang $FLAGS $LD -Wl,--initial-memory=33554432 -o stockfih.wasm engine.c
clang $FLAGS -matomics $LD -Wl,--import-memory -Wl,--shared-memory -Wl,--max-memory=1073741824 \
  -Wl,--export=__stack_pointer -o stockfih-mt.wasm engine.c
ls -l stockfih.wasm stockfih-mt.wasm
