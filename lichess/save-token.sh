#!/bin/bash
# Stores your Lichess API token in ~/.stockfih-lichess-token, readable only by you.
# The token is typed here, hidden, and never goes into the repo or a chat.
set -euo pipefail
read -r -s -p "Paste your Lichess token (it stays hidden) and press Enter: " TOKEN; echo
[ -n "$TOKEN" ] || { echo "No token given."; exit 1; }
umask 077
printf '%s\n' "$TOKEN" > "$HOME/.stockfih-lichess-token"
echo "Saved to ~/.stockfih-lichess-token"
