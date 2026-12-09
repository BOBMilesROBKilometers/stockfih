#!/bin/bash
# Starts the Stockfih Lichess bot. Ctrl-C stops it after the current game.
#   lichess/start.sh            play
#   lichess/start.sh --upgrade  turn the Lichess account into a BOT account (once, before any game on it)
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BOT_HOME="${STOCKFIH_BOT_HOME:-$HOME/Documents/stockfih-bot}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
TOKEN_FILE="$HOME/.stockfih-lichess-token"
[ -f "$TOKEN_FILE" ] || { echo "No token yet: run lichess/save-token.sh first."; exit 1; }
[ -f "$BOT_HOME/lichess-bot/config.yml" ] || { echo "Not set up yet: run lichess/setup.sh first."; exit 1; }
export LICHESS_BOT_TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"
cd "$BOT_HOME/lichess-bot"
mkdir -p "$BOT_HOME/logs"
ARGS=(--logfile "$BOT_HOME/logs/bot.log")
[ "${1:-}" = "--upgrade" ] && ARGS+=(-u)
# caffeinate keeps the Mac awake while the bot runs (macOS only).
if command -v caffeinate >/dev/null; then exec caffeinate -is "$BOT_HOME/venv/bin/python" lichess-bot.py "${ARGS[@]}"
else exec "$BOT_HOME/venv/bin/python" lichess-bot.py "${ARGS[@]}"; fi
