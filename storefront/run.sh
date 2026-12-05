#!/usr/bin/env bash
# Runs the Ritora staging storefront on 127.0.0.1:8788. Idempotent; used by systemd.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
DC_ROOT="${DC_ROOT:-/opt/dat-commerce}"
export WRANGLER_SEND_METRICS=false CI=1
if ! command -v wrangler >/dev/null 2>&1; then
  npm i -g wrangler@4.87.0
fi
# Secrets: .dev.vars is regenerated each start from /opt/dat-commerce/secrets (never printed, never committed).
umask 077
sec() { [ -r "$DC_ROOT/secrets/$1" ] && tr -d '\n' < "$DC_ROOT/secrets/$1" || true; }
gen() { f="$DC_ROOT/secrets/$1"; [ -s "$f" ] || { mkdir -p "$DC_ROOT/secrets"; head -c 32 /dev/urandom | base64 | tr -d '/+=\n' > "$f"; chmod 600 "$f"; }; sec "$1"; }
BFF="$(sec dr_bff_secret)"
if [ -z "$BFF" ] && [ -r "$DC_ROOT/env/staging.env" ]; then
  BFF="$(grep -E '^DR_BFF_SECRET=' "$DC_ROOT/env/staging.env" | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")" || true
fi
[ -z "$BFF" ] && BFF="dev-bff-secret"
{
  echo "MEDUSA_BFF_SECRET=$BFF"
  echo "DR_BFF_SECRET=$BFF"
  echo "DR_PORTAL_SECRET=$(gen storefront_portal_secret)"
  echo "DR_ADMIN_SESSION_SECRET=$(gen storefront_admin_session_secret)"
} > .dev.vars
exec wrangler dev --local --config wrangler.toml --ip 127.0.0.1 --port 8788 \
  --persist-to ./.wrangler-state --log-level warn
