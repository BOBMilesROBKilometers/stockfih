#!/bin/bash
# Starts the Stockfih Lichess bot. Ctrl-C stops it after the current game.
#   lichess/start.sh            play
#   lichess/start.sh --upgrade  turn the Lichess account into a BOT account (once, before any game on it)
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BOT_HOME="${STOCKFIH_BOT_HOME:-$HOME/Documents/stockfih-bot}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
TOKEN_FILE="$HOME/.stockfih-lichess-token"
if [ -z "${LICHESS_BOT_TOKEN:-}" ]; then   # GitHub Actions passes it in the environment instead
  [ -f "$TOKEN_FILE" ] || { echo "No token yet: run lichess/save-token.sh first."; exit 1; }
  LICHESS_BOT_TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"
fi
export LICHESS_BOT_TOKEN
[ -f "$BOT_HOME/lichess-bot/config.yml" ] || { echo "Not set up yet: run lichess/setup.sh first."; exit 1; }
cd "$BOT_HOME/lichess-bot"
mkdir -p "$BOT_HOME/logs"
ARGS=(--logfile "$BOT_HOME/logs/bot.log")
[ "${1:-}" = "--upgrade" ] && ARGS+=(-u)
# Our own paced matchmaker challenges other bots (lichess-bot's matchmaking is off in the config): it keeps
# within Lichess's ~200 challenges a day so the bot never gets locked out. STOCKFIH_NO_MATCHMAKER=1 turns it off
# (the bot then only accepts challenges). STOCKFIH_PLAY_MINUTES tells it when the session ends.
MM_PID=""
if [ -z "${STOCKFIH_NO_MATCHMAKER:-}" ]; then
  "$BOT_HOME/venv/bin/python" "$REPO/lichess/matchmaker.py" --state "$BOT_HOME/matchmaker-state.json" \
    --minutes "${STOCKFIH_PLAY_MINUTES:-0}" >> "$BOT_HOME/logs/matchmaker.log" 2>&1 &
  MM_PID=$!
  trap '[ -n "$MM_PID" ] && kill "$MM_PID" 2>/dev/null || true' EXIT
fi
# caffeinate keeps the Mac awake while the bot runs (macOS only).
if command -v caffeinate >/dev/null; then caffeinate -is "$BOT_HOME/venv/bin/python" lichess-bot.py "${ARGS[@]}"
else "$BOT_HOME/venv/bin/python" lichess-bot.py "${ARGS[@]}"; fi
