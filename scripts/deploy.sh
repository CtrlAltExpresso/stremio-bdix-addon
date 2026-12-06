#!/usr/bin/env bash
# Deploy the addon to an always-on Linux host, so the install link keeps working
# with this PC powered off.
#
#   bash scripts/deploy.sh user@host             # full deploy (code + index + service)
#   bash scripts/deploy.sh user@host --index-only  # just push a rebuilt index
#
# Target: Debian/Ubuntu VPS with sudo (tested commands: apt, systemctl, rsync).
# The service runs as the SSH user, so no dedicated account is required. HTTPS is
# expected from Tailscale Funnel on the host; the script prints the exact command.
set -euo pipefail

TARGET="${1:?usage: bash scripts/deploy.sh user@host [--index-only]}"
MODE="${2:-full}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ ! -f data/index.json ]]; then
    echo "No data/index.json — run 'npm run index' first." >&2
    exit 1
fi

REMOTE_USER="$(ssh -o BatchMode=yes "$TARGET" 'id -un')"
REMOTE_HOME="$(ssh "$TARGET" 'printf %s "$HOME"')"
REMOTE_DIR="$REMOTE_HOME/stremio-bdix-addon"
echo "Target: $TARGET ($REMOTE_USER) -> $REMOTE_DIR"

if [[ "$MODE" != "--index-only" ]]; then
    echo "==> Ensuring node + rsync on the host"
    ssh "$TARGET" 'command -v node >/dev/null && command -v rsync >/dev/null' || \
        ssh "$TARGET" 'sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs npm rsync'

    echo "==> Syncing code"
    ssh "$TARGET" "mkdir -p '$REMOTE_DIR'"
    rsync -az --delete \
        --exclude node_modules --exclude .git --exclude data/index.json \
        ./ "$TARGET:$REMOTE_DIR/"

    echo "==> Installing dependencies"
    ssh "$TARGET" "cd '$REMOTE_DIR' && npm ci --omit=dev --silent"
fi

echo "==> Syncing index ($(du -h data/index.json | cut -f1))"
rsync -az --info=progress2 data/index.json "$TARGET:$REMOTE_DIR/data/index.json"

if [[ "$MODE" != "--index-only" ]]; then
    echo "==> Installing systemd service"
    ssh "$TARGET" "sudo tee /etc/systemd/system/stremio-bdix-addon.service >/dev/null" <<UNIT
[Unit]
Description=Stremio BDIX addon
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$REMOTE_USER
WorkingDirectory=$REMOTE_DIR
Environment=PORT=7000
Environment=NODE_ENV=production
ExecStart=/usr/bin/node $REMOTE_DIR/addon.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
    ssh "$TARGET" 'sudo systemctl daemon-reload && sudo systemctl enable --now stremio-bdix-addon && sudo systemctl restart stremio-bdix-addon'
    echo
    echo "Service is up. Expose it over HTTPS with a permanent hostname:"
    echo "  ssh $TARGET 'command -v tailscale || curl -fsSL https://tailscale.com/install.sh | sh'"
    echo "  ssh $TARGET 'sudo systemctl enable --now tailscaled && sudo tailscale up'"
    echo "  ssh $TARGET 'sudo tailscale funnel --bg 7000'"
else
    # The addon reloads when data/index.json mtime changes; nothing to restart.
    echo "Index synced; the running addon picks it up on the next request."
fi
