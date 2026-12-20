#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
UNIT_DIR="$HOME/.config/systemd/user"

mkdir -p "$UNIT_DIR"

cat > "$UNIT_DIR/trello-trigger.service" <<EOF
[Unit]
Description=Trello Trigger (on-demand T3 Code coordinator web app)
After=network-online.target t3code.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=PATH=${HOME}/.local/bin:${HOME}/.bun/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=${NODE_BIN} ${APP_DIR}/src/index.mjs
ExecReload=/bin/kill -HUP \$MAINPID
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now trello-trigger.service
systemctl --user restart trello-trigger.service
echo "Installed and started trello-trigger.service"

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

TUNNEL_ENV="${HOME}/.config/trello-trigger/tunnel.env"
CLOUDFLARED_BIN="${HOME}/.local/bin/cloudflared"
if [ ! -x "$CLOUDFLARED_BIN" ]; then
  CLOUDFLARED_BIN="$(command -v cloudflared || true)"
fi

if [ -f "$TUNNEL_ENV" ] && [ -n "$CLOUDFLARED_BIN" ] && [ -x "$CLOUDFLARED_BIN" ]; then
  cat > "$UNIT_DIR/trello-trigger-tunnel.service" <<EOF
[Unit]
Description=Trello Trigger Cloudflare Tunnel
After=network-online.target trello-trigger.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=${TUNNEL_ENV}
Environment=TUNNEL_TRANSPORT_PROTOCOL=http2
ExecStart=${CLOUDFLARED_BIN} tunnel --no-autoupdate --protocol http2 run
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable --now trello-trigger-tunnel.service
  systemctl --user restart trello-trigger-tunnel.service
  echo "Installed and started trello-trigger-tunnel.service"
else
  echo "Note: tunnel.env not found yet at ${TUNNEL_ENV}; skipped trello-trigger-tunnel.service."
fi
