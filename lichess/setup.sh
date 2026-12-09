#!/bin/bash
# One-time setup of the Stockfih Lichess bot on a Mac (or Linux).
# Installs lichess-bot next to this repo, in $STOCKFIH_BOT_HOME (default ~/Documents/stockfih-bot).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BOT_HOME="${STOCKFIH_BOT_HOME:-$HOME/Documents/stockfih-bot}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
mkdir -p "$BOT_HOME/books"

command -v node >/dev/null || { echo "Node.js is missing. Install it with 'brew install node' or from https://nodejs.org"; exit 1; }
PY=""
for p in python3.13 python3.12 python3.11 python3.14 python3; do
  if command -v "$p" >/dev/null && "$p" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'; then PY="$(command -v "$p")"; break; fi
done
[ -n "$PY" ] || { echo "Python 3.11 or newer is missing. Install it with 'brew install python' or from https://www.python.org/downloads/"; exit 1; }
echo "Using $PY and node $(node -v)"

if [ -d "$BOT_HOME/lichess-bot/.git" ]; then git -C "$BOT_HOME/lichess-bot" pull --ff-only -q
else git clone -q --depth 1 https://github.com/lichess-bot-devs/lichess-bot "$BOT_HOME/lichess-bot"; fi
[ -d "$BOT_HOME/venv" ] || "$PY" -m venv "$BOT_HOME/venv"
"$BOT_HOME/venv/bin/pip" install -q --upgrade pip
"$BOT_HOME/venv/bin/pip" install -q -r "$BOT_HOME/lichess-bot/requirements.txt"

BOOK=false
[ -f "$BOT_HOME/books/masters.bin" ] && BOOK=true
sed -e "s|__REPO__|$REPO|g" -e "s|__BOT_HOME__|$BOT_HOME|g" -e "s|__BOOK_ENABLED__|$BOOK|g" \
  "$REPO/lichess/config.template.yml" > "$BOT_HOME/lichess-bot/config.yml"
chmod +x "$REPO/lichess/engine" "$REPO/lichess/"*.sh

echo 'uci' | "$REPO/lichess/engine" | grep -q uciok && echo "Engine check: OK" || { echo "Engine check failed"; exit 1; }
echo "Setup done (opening book: $BOOK)."
[ -f "$HOME/.stockfih-lichess-token" ] || echo "Next: run lichess/save-token.sh to store your Lichess token."
