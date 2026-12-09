// Lazy SMP for the WebAssembly core: one main search thread (in the calling thread or worker) plus
// N-1 helper workers. All instances share one WebAssembly.Memory, so they share the hash table; helpers
// search the same position and fill the table, the main thread's result is the move played.
// Needs SharedArrayBuffer (crossOriginIsolated pages, Node). Use StockfihSMP.supported() to check.
//
//   const pool = await StockfihSMP.create({ wasm: mtBytes, threads: 4, ttBits: 22, spawn });
//   const r = await pool.search(board, { movetime: 1000 });
//
// spawn() must return a worker that runs StockfihSMP.helperMain (see smp-worker.js for Node, build.py for the page).
var StockfihSMP = (function () {
  'use strict';
  const W = typeof StockfihWasm !== 'undefined' ? StockfihWasm : require('./stockfih-wasm.js');
  const STACK = 1 << 20;

  function supported() {
    try {
      if (typeof SharedArrayBuffer === 'undefined' || typeof Atomics === 'undefined') return false;
      if (typeof crossOriginIsolated !== 'undefined' && !crossOriginIsolated) return false;
      new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true });
      return true;
    } catch (e) { return false; }
  }

  // Wraps a browser Worker or a Node worker_threads Worker in one message interface.
  function wrap(w) {
    const handlers = [];
    const on = d => { const h = handlers.shift(); if (h) h(d); };
    if (w.on) w.on('message', on); else w.onmessage = e => on(e.data);
    return { post: m => w.postMessage(m), next: () => new Promise(r => handlers.push(r)), terminate: () => w.terminate() };
  }

  async function create(opts) {
    const threads = Math.max(1, opts.threads || 1), ttBits = opts.ttBits || 20;
    const memory = new WebAssembly.Memory({ initial: 512, maximum: 16384, shared: true });
    const main = await W.create(opts.wasm, { memory, ttBits });
    const helpers = [];
    for (let i = 1; i < threads; i++) {
      const stackTop = main.exports.alloc(STACK) + STACK;
      const h = wrap(opts.spawn());
      h.post({ type: 'init', wasm: opts.wasm, memory, shared: main.shared, stackTop, id: i });
      await h.next();  // helpers allocate their buffers one at a time (the heap pointer is shared)
      helpers.push(h);
    }
    let busy = null;
    const pool = {
      threads, main, onInfo: null,
      newGame() { main.newGame(); for (const h of helpers) h.post({ type: 'new' }); },
      loadNet(bytes) { const ok = main.loadNet(bytes); for (const h of helpers) h.post({ type: 'net', on: !!main.shared.net }); return ok; },
      async search(board, limits) {
        if (busy) await busy;
        const hs = board.hashes || [], fen = board.fen(), hist = hs.slice(0, Math.max(0, hs.length - 1));
        Atomics.store(new Int32Array(memory.buffer, main.shared.stop, 1), 0, 0);
        const waits = helpers.map(h => { const p = h.next(); h.post({ type: 'go', fen, hist, depth: limits.depth || 0 }); return p; });
        main.onInfo = pool.onInfo;
        const r = main.search(board, limits);  // sets the stop word when done
        Atomics.store(new Int32Array(memory.buffer, main.shared.stop, 1), 0, 1);
        busy = Promise.all(waits);
        const done = await busy; busy = null;
        let nodes = r.info.nodes; for (const d of done) nodes += d.nodes;
        r.info.nodes = nodes; r.info.nps = r.info.time ? Math.round(nodes * 1000 / r.info.time) : 0; r.info.threads = threads;
        return r;
      },
      stop() { main.stop(); },
      terminate() { for (const h of helpers) h.terminate(); },
    };
    return pool;
  }

  // Body of a helper worker. post(msg) sends to the pool; returns the onmessage handler.
  function helperMain(post) {
    let eng = null;
    return async function (m) {
      if (m.type === 'init') {
        eng = await W.create(m.wasm, { memory: m.memory, shared: m.shared, stackTop: m.stackTop });
        eng.exports.set_thread_id(eng.thread, m.id);
        if (m.shared.net) eng.useNet();
        post({ type: 'ready' });
      } else if (m.type === 'go') {
        eng.setPosition(m.fen, m.hist);
        eng.exports.search(eng.thread, 0, m.depth, 0, 1);
        post({ type: 'done', nodes: eng.exports.get_nodes(eng.thread) });
      } else if (m.type === 'new') eng.exports.clear_thread(eng.thread);
      else if (m.type === 'net') { if (m.on) eng.useNet(); else eng.exports.set_acc(eng.thread, 0); }  // the net itself is in shared memory
    };
  }
  return { create, supported, helperMain };
})();
if (typeof module !== 'undefined') module.exports = StockfihSMP;
