#!/usr/bin/env bash
# Print the live Cloudflare quick-tunnel URL for the addon.
#
#   npm run url              # print HTTPS URL, deep link and manifest URL
#   npm run url -- --update  # also rewrite the tunnel URL in README.md
#
# Quick-tunnel hostnames are regenerated every time the tunnel restarts, so the
# README link has to be refreshed after a restart. Run this, then commit/push.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

URL=""
if command -v journalctl >/dev/null 2>&1; then
    # Last URL cloudflared printed for the unit; newest entry wins.
    URL="$(journalctl --user -u stremio-bdix-tunnel --no-pager -o cat 2>/dev/null \
        | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n1 || true)"
fi
if [[ -z "$URL" ]] && [[ -f /tmp/stremio-bdix-cloudflared.log ]]; then
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/stremio-bdix-cloudflared.log | tail -n1 || true)"
fi

if [[ -z "$URL" ]]; then
    echo "No tunnel URL found. Is the tunnel running?" >&2
    echo "  systemctl --user status stremio-bdix-tunnel" >&2
    echo "  npm run phone   # or start a quick tunnel in the foreground" >&2
    exit 1
fi

# The unit may have restarted since that log line; make sure the URL answers.
CODE="$(curl -s -o /dev/null -w '%{http_code}' -m 15 "$URL/manifest.json" || true)"
if [[ "$CODE" != "200" ]]; then
    echo "Warning: $URL/manifest.json returned HTTP ${CODE:-000} — tunnel may be down or stale." >&2
fi

echo "Install page:  $URL/public/install.html"
echo "Deep link:     stremio://${URL#https://}/manifest.json"
echo "Manifest URL:  $URL/manifest.json"

if [[ "${1:-}" == "--update" ]]; then
    OLD="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' README.md | head -n1 || true)"
    if [[ -z "$OLD" ]]; then
        echo "No trycloudflare URL found in README.md; nothing to update." >&2
        exit 1
    fi
    if [[ "$OLD" == "$URL" ]]; then
        echo "README.md already points at $URL"
    else
        sed -i "s|$OLD|$URL|g" README.md
        echo "README.md: updated $OLD -> $URL"
    fi
fi
