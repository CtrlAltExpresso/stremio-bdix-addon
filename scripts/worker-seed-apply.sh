#!/usr/bin/env bash
# Apply worker/schema.sql plus the generated worker/.seed/part-*.sql files to D1.
#
#   bash scripts/worker-seed-apply.sh --local    # emulate locally, no account
#   bash scripts/worker-seed-apply.sh --remote   # real D1 (needs `wrangler login`)
set -euo pipefail

TARGET="${1:---local}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/worker"

if [[ ! -d .seed ]] || [[ -z "$(ls -A .seed 2>/dev/null)" ]]; then
    echo "No seed files. Run: npm run worker:seed" >&2
    exit 1
fi

case "$TARGET" in
    --local) FLAG="--local" ;;
    --remote) FLAG="--remote" ;;
    *) echo "usage: bash scripts/worker-seed-apply.sh [--local|--remote]" >&2; exit 1 ;;
esac

echo "==> schema"
npx wrangler d1 execute bdix $FLAG --yes --file=schema.sql >/dev/null

total=$(ls .seed/part-*.sql | wc -l)
i=0
for file in .seed/part-*.sql; do
    i=$((i + 1))
    printf '\r==> part %d/%d ' "$i" "$total"
    npx wrangler d1 execute bdix $FLAG --yes --file="$file" >/dev/null
done
echo
echo "Done. Rows:"
npx wrangler d1 execute bdix $FLAG --yes --command='SELECT count(*) AS titles FROM titles'
