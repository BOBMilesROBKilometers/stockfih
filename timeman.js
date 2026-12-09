// How long to think in a clock game. Used by uci.js (Lichess bot) and wasm/match.js (clock matches).
//   allot({ left, inc, movestogo, overhead }) -> { movetime, soft }   (ms)
// soft is the normal time for this move; movetime is the hard cap the search never passes. The search
// stretches or shrinks soft as it goes (timeFactor in web/engine.js and wasm/engine.c): up to 3x when
// the best move keeps changing or the score drops, down to about 0.4x when one move stays clearly best.
// allotOld is the previous fixed-budget rule, kept for A/B matches.
'use strict';
function allot({ left, inc = 0, movestogo = 0, overhead = 50 }) {
  const mtg = movestogo ? Math.min(movestogo, 40) : 30;
  const spare = left - overhead - 50;  // never plan to use the last overhead + 50 ms
  let soft = Math.min(left / mtg + inc * 0.8, left * 0.2) - overhead;
  let hard = Math.min(soft * 4, left * 0.35 + inc * 0.5, spare);
  if (movestogo === 1) hard = soft = Math.min(spare, left * 0.8);
  hard = Math.max(10, Math.floor(hard));
  soft = Math.max(10, Math.min(Math.floor(soft), hard));
  return { movetime: hard, soft };
}
function allotOld({ left, inc = 0, movestogo = 0, overhead = 50 }) {
  const mtg = movestogo ? Math.min(movestogo, 40) : 30;
  let t = left / mtg + inc * 0.8;
  t = Math.min(t, left * 0.25, left - overhead - 50);
  return { movetime: Math.max(10, Math.floor(t - overhead)) };
}
module.exports = { allot, allotOld };
