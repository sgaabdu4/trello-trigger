#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
LOG_DIR="$HOME/Library/Logs"
AGENTS_DIR="$HOME/Library/LaunchAgents"
UID_NUM="$(id -u)"

mkdir -p "$AGENTS_DIR" "$LOG_DIR"

# 1. Local origin server (0% CPU when idle)
APP_PLIST="$AGENTS_DIR/com.t3code.trello-trigger.plist"
cat > "$APP_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.t3code.trello-trigger</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${APP_DIR}/src/index.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${APP_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>TUNNEL_TRANSPORT_PROTOCOL</key>
    <string>http2</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/trello-trigger.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/trello-trigger.err.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/${UID_NUM}" "$APP_PLIST" 2>/dev/null || true
launchctl bootstrap "gui/${UID_NUM}" "$APP_PLIST"
launchctl kickstart -k "gui/${UID_NUM}/com.t3code.trello-trigger"
echo "Installed and started com.t3code.trello-trigger"

# Write optional discovery descriptor so trello-coordinator skills can detect this host
APP_URL=""
if [ -f "${APP_DIR}/.env" ]; then
  APP_URL="$({ grep -E '^APP_URL=' "${APP_DIR}/.env" || true; } | head -n1 | cut -d= -f2- | tr -d '[:space:]"'\''')"
fi
mkdir -p "$HOME/.config/trello-coordinator"
cat > "$HOME/.config/trello-coordinator/trigger.json" <<EOF
{
  "name": "trello-trigger",
  "appDir": "${APP_DIR}",
  "register": "${NODE_BIN} ${APP_DIR}/scripts/register-target.mjs",
  "appUrl": "${APP_URL}"
}
EOF
chmod 600 "$HOME/.config/trello-coordinator/trigger.json"

# 2. Private Cloudflare Tunnel (if TUNNEL_ID is set in .env)
TUNNEL_ID=""
WRANGLER_BIN="${WRANGLER_BIN:-}"
if [ -f "${APP_DIR}/.env" ]; then
  TUNNEL_ID="$({ grep -E '^TUNNEL_ID=' "${APP_DIR}/.env" || true; } | head -n1 | cut -d= -f2- | tr -d '[:space:]"'\''')"
  ENV_WRANGLER="$({ grep -E '^WRANGLER_BIN=' "${APP_DIR}/.env" || true; } | head -n1 | cut -d= -f2- | tr -d '[:space:]"'\''')"
  if [ -n "$ENV_WRANGLER" ]; then
    WRANGLER_BIN="$ENV_WRANGLER"
  fi
fi

if [ -n "$TUNNEL_ID" ]; then
  if [ -z "$WRANGLER_BIN" ]; then
    WRANGLER_BIN="$(command -v wrangler || true)"
  fi
  if [ -z "$WRANGLER_BIN" ] || [ ! -x "$WRANGLER_BIN" ]; then
    echo "Warning: TUNNEL_ID is set but WRANGLER_BIN was not found; skipping tunnel LaunchAgent." >&2
    exit 0
  fi

  TUNNEL_PLIST="$AGENTS_DIR/com.t3code.trello-trigger-tunnel.plist"
  cat > "$TUNNEL_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.t3code.trello-trigger-tunnel</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${WRANGLER_BIN}</string>
    <string>tunnel</string>
    <string>run</string>
    <string>${TUNNEL_ID}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${APP_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>TUNNEL_TRANSPORT_PROTOCOL</key>
    <string>http2</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/trello-trigger-tunnel.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/trello-trigger-tunnel.err.log</string>
</dict>
</plist>
EOF

  launchctl bootout "gui/${UID_NUM}" "$TUNNEL_PLIST" 2>/dev/null || true
  launchctl bootstrap "gui/${UID_NUM}" "$TUNNEL_PLIST"
  launchctl kickstart -k "gui/${UID_NUM}/com.t3code.trello-trigger-tunnel"
  echo "Installed and started com.t3code.trello-trigger-tunnel"
fi
