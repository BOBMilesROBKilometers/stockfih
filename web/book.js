// Opening book for the play page: the Stockfish-checked master book (see build_book.py).
// StockfihBook.probe(board) -> [{ uci, weight }] for a Stockfih.Board, best first, or [].
// StockfihBook.pick(board, random) -> a legal book move (engine move code) or 0.
self.StockfihBook = (() => {
  let table = null;
  const fnv1a = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0; return h; };
  const sq = s => 'abcdefgh'[s & 7] + (1 + (s >> 3));
  function load() {
    table = new Map();
    if (typeof self.STOCKFIH_BOOK_DATA !== 'string') return;
    const bytes = Uint8Array.from(atob(self.STOCKFIH_BOOK_DATA), c => c.charCodeAt(0));
    const v = new DataView(bytes.buffer);
    let p = 4;
    for (let n = v.getUint32(0, true); n > 0; n--) {
      const k = v.getUint32(p, true), cnt = bytes[p + 4]; p += 5;
      const moves = [];
      for (let i = 0; i < cnt; i++, p += 3) {
        const m = v.getUint16(p, true), promo = m >> 12;
        moves.push({ uci: sq(m & 63) + sq((m >> 6) & 63) + (promo ? ' pnbrqk'[promo] : ''), weight: bytes[p + 2] });
      }
      moves.sort((a, b) => b.weight - a.weight);
      table.set(k, moves);
    }
  }
  function probe(board) {
    if (!table) load();
    return table.get(fnv1a(board.fen().split(' ').slice(0, 3).join(' '))) || [];
  }
  function pick(board, random = true) {
    const legal = board.legal(), S = self.Stockfih;
    const cands = probe(board).map(e => ({ m: legal.find(x => S.uci(x) === e.uci), w: e.weight })).filter(e => e.m);
    if (!cands.length) return 0;
    if (!random) return cands[0].m;
    let r = Math.random() * cands.reduce((s, e) => s + e.w, 0);
    for (const e of cands) if ((r -= e.w) < 0) return e.m;
    return cands[0].m;
  }
  return { probe, pick, size: () => (table || (load(), table)).size };
})();
