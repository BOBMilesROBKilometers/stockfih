// How long to think in a clock game. Used by uci.js (Lichess bot) and wasm/match.js (clock matches).
//   allot({ left, inc, movestogo, overhead, moveNo }) -> { movetime, soft }   (ms; moveNo = full move number)
// soft is the normal time for this move; movetime is the hard cap the search never passes. The search
// stretches or shrinks soft as it goes (timeFactor in web/engine.js and wasm/engine.c): up to 3x when
// the best move keeps changing or the score drops, down to about 0.4x when one move stays clearly best.
// allotOld is the previous fixed-budget rule, kept for A/B matches.
'use strict';
// Without movestogo, plan for max(14, 34 - 0.4 * moveNo) more moves: about 30 early on, fewer as the game
// goes on, so the bank actually gets spent (the old rule kept dividing by 30 and played at increment speed,
// finishing Lichess games with most of the clock left). Searches use about 0.8-0.95x soft on average.
function allot({ left, inc = 0, movestogo = 0, overhead = 50, moveNo = 20 }) {
  const mtg = movestogo ? Math.min(movestogo, 40) : Math.max(14, 34 - 0.4 * moveNo);
  const spare = left - overhead - 50;  // never plan to use the last overhead + 50 ms
  let soft = Math.min(left / mtg + inc * 0.9, left * 0.2) - overhead;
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
