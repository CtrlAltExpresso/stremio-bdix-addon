#!/usr/bin/env bash
# Print the public HTTPS URL of the addon.
#
#   npm run url              # print HTTPS URL, deep link and manifest URL
#   npm run url -- --update  # also rewrite the URL in README.md
#
# Primary transport is a Tailscale Funnel on this machine, so the hostname is
# permanent: https://<machine>.<tailnet>.ts.net. The Cloudflare quick tunnel
# (npm run phone) is only a fallback, and its hostname changes on every restart.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

URL=""
# `tailscale funnel status` exits non-zero when the funnel is off, which under
# pipefail would abort the grep pipeline, so capture its text once instead.
if command -v tailscale >/dev/null 2>&1; then
    FUNNEL="$(tailscale funnel status 2>/dev/null || true)"
    if grep -q 'Funnel on' <<<"$FUNNEL"; then
        URL="$(grep -oE 'https://[A-Za-z0-9.-]+\.ts\.net' <<<"$FUNNEL" | head -n1 || true)"
    fi
fi
if [[ -z "$URL" ]] && command -v journalctl >/dev/null 2>&1; then
    URL="$(journalctl --user -u stremio-bdix-tunnel --no-pager -o cat 2>/dev/null \
        | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n1 || true)"
fi
if [[ -z "$URL" ]] && [[ -f /tmp/stremio-bdix-cloudflared.log ]]; then
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/stremio-bdix-cloudflared.log | tail -n1 || true)"
fi

if [[ -z "$URL" ]]; then
    echo "No public URL found. Is the addon exposed?" >&2
    echo "  sudo tailscale funnel --bg 7000   # permanent" >&2
    echo "  npm run phone                     # temporary quick tunnel" >&2
    exit 1
fi

# Make sure the URL actually answers before anything is published.
CODE="$(curl -s -o /dev/null -w '%{http_code}' -m 15 "$URL/manifest.json" || true)"
if [[ "$CODE" != "200" ]]; then
    echo "Warning: $URL/manifest.json returned HTTP ${CODE:-000} — tunnel may be down." >&2
fi

echo "Install page:  $URL/public/install.html"
echo "Deep link:     stremio://${URL#https://}/manifest.json"
echo "Manifest URL:  $URL/manifest.json"

if [[ "${1:-}" == "--update" ]]; then
    OLD="$(grep -oE 'https://[A-Za-z0-9.-]+(\.ts\.net|\.trycloudflare\.com)' README.md | head -n1 || true)"
    if [[ -z "$OLD" ]]; then
        echo "No public URL found in README.md; nothing to update." >&2
        exit 1
    fi
    if [[ "$OLD" == "$URL" ]]; then
        echo "README.md already points at $URL"
    else
        sed -i "s|$OLD|$URL|g" README.md
        echo "README.md: updated $OLD -> $URL"
    fi
fi
