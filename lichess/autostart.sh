#!/bin/bash
# macOS: run the bot in the background, start it at login and restart it if it stops.
#   lichess/autostart.sh on    turn on
#   lichess/autostart.sh off   turn off
#   lichess/autostart.sh status
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BOT_HOME="${STOCKFIH_BOT_HOME:-$HOME/Documents/stockfih-bot}"
LABEL="com.stockfih.lichessbot"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
case "${1:-status}" in
  on)
    mkdir -p "$HOME/Library/LaunchAgents" "$BOT_HOME/logs"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$REPO/lichess/start.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>STOCKFIH_BOT_HOME</key><string>$BOT_HOME</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$BOT_HOME/logs/launchd.out</string>
  <key>StandardErrorPath</key><string>$BOT_HOME/logs/launchd.err</string>
</dict></plist>
PL
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "Bot runs in the background now. Log: $BOT_HOME/logs/bot.log";;
  off)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"; echo "Bot stopped and won't start at login.";;
  status)
    launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -E "state|pid" || echo "Not running in the background.";;
esac
