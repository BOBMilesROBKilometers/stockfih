// JS glue for the WebAssembly core (wasm/engine.c). Works in browsers, Web Workers and Node.
// It keeps the Stockfih.Searcher interface from web/engine.js: search(board, limits) -> { move, score, info },
// where board is a Stockfih.Board (JS) used for the position and its game history.
//
//   const S = await StockfihWasm.create(wasmBytes, { ttBits: 20 });       // single thread
//   const r = S.search(board, { movetime: 1000 });                         // or { depth }, { nodes }
//
// Lazy SMP: StockfihWasm.create(mtWasmBytes, { memory: sharedMemory, shared: {...} }) is used by the
// worker pool in smp.js; every instance shares one WebAssembly.Memory and so one hash table.
var StockfihWasm = (function () {
  'use strict';
  const now = (typeof performance !== 'undefined' && performance.now) ? () => performance.timeOrigin + performance.now() : () => Date.now();
  const sqName = s => 'abcdefgh'[s & 7] + ((s >> 3) + 1);
  const uci = m => sqName(m & 63) + sqName((m >> 6) & 63) + (((m >> 12) & 7) ? ' pnbrqk'[(m >> 12) & 7] : '');

  async function instantiate(bytes, memory) {
    let inst, onInfo = null, last = null;
    const env = {
      now,
      info: (depth, seldepth, score, nodes, ms, pvPtr, npv) => {
        const pv = [], v = new Int32Array(inst.exports.memory ? inst.exports.memory.buffer : memory.buffer, pvPtr, npv);
        for (let i = 0; i < npv; i++) pv.push(uci(v[i]));
        last = { depth, seldepth, score, nodes, time: Math.round(ms), nps: ms ? Math.round(nodes * 1000 / ms) : 0, pv };
        if (onInfo) onInfo(last);
      },
    };
    if (memory) env.memory = memory;
    const r = await WebAssembly.instantiate(bytes, { env });
    inst = r.instance || r;
    return { inst, setOnInfo: f => { onInfo = f; last = null; }, lastInfo: () => last };
  }

  // One search thread (one Thread struct). opts.shared = { tt, ttBits, stop, net } to join an existing table.
  async function create(bytes, opts) {
    opts = opts || {};
    const { inst, setOnInfo, lastInfo } = await instantiate(bytes, opts.memory);
    const X = inst.exports, mem = () => (opts.memory || X.memory).buffer;
    if (opts.stackTop) X.__stack_pointer.value = opts.stackTop;
    X.init();
    let sh = opts.shared;
    if (!sh) {
      const ttBits = opts.ttBits || 20;
      sh = { tt: X.alloc(X.tt_entry_size() << ttBits), ttBits, stop: X.alloc(4), net: 0, netLen: 0 };
    }
    X.set_shared(sh.tt, sh.ttBits, sh.stop);
    if (sh.net) X.set_net(sh.net, sh.netLen);
    const th = opts.thread || X.alloc(X.thread_size());
    if (!opts.thread) X.clear_thread(th);
    let acc = 0;
    const strBuf = X.alloc(256), keyCap = 1024, keyBuf = X.alloc(keyCap * 8);
    const api = {
      exports: X, thread: th, shared: sh, uci,
      onInfo: null,
      newGame() { X.new_game(th); },
      // Copy an NNUE weight file (Uint8Array) into memory and switch the eval to it. null switches back.
      loadNet(bytes) {
        if (!bytes) { X.set_net(0, 0); sh.net = 0; X.set_acc(th, 0); return true; }
        const p = X.alloc(bytes.length); new Uint8Array(mem()).set(bytes, p);
        if (!X.set_net(p, bytes.length)) return false;
        sh.net = p; sh.netLen = bytes.length; api.useNet();
        return true;
      },
      setNetScale(x) { X.set_net_scale(Math.round(x * 128)); },
      useNet() { if (!acc) acc = X.alloc(X.acc_size()); X.set_acc(th, acc); },
      setPosition(fen, hashes) {
        const enc = new TextEncoder().encode(fen + '\0');
        new Uint8Array(mem()).set(enc.subarray(0, 255), strBuf);
        const hs = hashes || [], n = Math.min(hs.length, keyCap), keys = new Uint32Array(mem(), keyBuf, n * 2);
        for (let i = 0; i < n; i++) { const s = hs[hs.length - n + i], c = s.indexOf(':'); keys[2 * i] = +s.slice(0, c); keys[2 * i + 1] = +s.slice(c + 1); }
        return X.set_position(th, strBuf, keyBuf, n);
      },
      // board: Stockfih.Board (its fen() and hashes, the last entry being the current position).
      search(board, limits) {
        limits = limits || {};
        const hs = board.hashes || [];
        api.setPosition(board.fen(), hs.slice(0, Math.max(0, hs.length - 1)));
        new Int32Array(mem(), sh.stop, 1)[0] = 0;
        setOnInfo(api.onInfo);
        const t0 = now();
        if (X.set_soft) X.set_soft(th, limits.soft || 0);
        const move = X.search(th, limits.movetime || 0, limits.depth || 0, limits.nodes || 0, 0);
        const ms = now() - t0, nodes = X.get_nodes(th);
        const info = { depth: X.get_depth(th), seldepth: X.get_seldepth(th), score: X.get_score(th), nodes, time: Math.round(ms), nps: ms ? Math.round(nodes * 1000 / ms) : 0, pv: (lastInfo() || { pv: [] }).pv };
        return { move, score: X.get_score(th), info };
      },
      stop() { Atomics.store(new Int32Array(mem(), sh.stop, 1), 0, 1); },
      perft(fen, depth) { api.setPosition(fen, []); return X.perft(th, depth); },
      evaluate(fen) { api.setPosition(fen, []); return X.eval_pos(th); },
    };
    return api;
  }
  return { create, uci };
})();
if (typeof module !== 'undefined') module.exports = StockfihWasm;
