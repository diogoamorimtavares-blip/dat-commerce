#!/usr/bin/env bash
# render-env.sh <env>: merges, later wins, into state/<env>/runtime.env (0600):
#   1. env/<env>.env             non-secret config (URLs, CORS, sizing)
#   2. secrets/<env>.env         KEY=value per line (the primary secrets file; never modified here)
#   3. secrets/<name> files      optional overlay, one value per file (stripe_secret_key, ...)
# Empty values are dropped. Without Stripe/PayPal/etc. the app falls back to manual_test; FULFILMENT_TARGET=none holds paid orders in the outbox.
set -euo pipefail
ENVN="${1:?env}"; DC_ROOT="${DC_ROOT:-/opt/dat-commerce}"; SD="${DC_SECRETS_DIR:-$DC_ROOT/secrets}"
BASE="$DC_ROOT/env/$ENVN.env"; OUT="$DC_ROOT/state/$ENVN/runtime.env"
mkdir -p "$DC_ROOT/state/$ENVN"; umask 077
declare -A V=(); ORDER=()
put() { [ -n "$2" ] || return 0; [ -n "${V[$1]+x}" ] || ORDER+=("$1"); V[$1]="$2"; }
readkv() { [ -r "$1" ] || return 0; local l k v
  while IFS= read -r l || [ -n "$l" ]; do l="${l%$'\r'}"; l="${l#export }"
    case "$l" in ''|'#'*) continue;; *=*) k="${l%%=*}"; v="${l#*=}"; k="${k// /}"
      case "$v" in \"*\") v="${v#\"}"; v="${v%\"}";; \'*\') v="${v#\'}"; v="${v%\'}";; esac; put "$k" "$v";; esac
  done < "$1"; }
readkv "$BASE"; readkv "$SD/$ENVN.env"
for pair in STRIPE_API_KEY:stripe_secret_key STRIPE_WEBHOOK_SECRET:stripe_webhook_secret STRIPE_PUBLISHABLE_KEY:stripe_publishable_key \
  PAYPAL_CLIENT_ID:paypal_client_id PAYPAL_CLIENT_SECRET:paypal_client_secret SUPPLY_INGEST_SECRET:supply_ingest_secret SUPPLY_CALLBACK_SECRET:supply_callback_secret \
  KLAVIYO_PRIVATE_KEY:klaviyo_private_key META_CAPI_TOKEN:meta_capi_token SENTRY_DSN:sentry_dsn \
  JWT_SECRET:jwt_secret COOKIE_SECRET:cookie_secret POSTGRES_PASSWORD:postgres_password REDIS_PASSWORD:redis_password; do
  f="$SD/${pair#*:}"; [ -s "$f" ] && put "${pair%%:*}" "$(tr -d '\r\n' < "$f")"
done
# common aliases
[ -z "${V[STRIPE_API_KEY]:-}" ] && put STRIPE_API_KEY "${V[STRIPE_SECRET_KEY]:-}"
for k in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET COOKIE_SECRET; do
  [ -n "${V[$k]:-}" ] || { echo "missing $k: run deploy/gen-secrets.sh" >&2; exit 1; }; done
put DATABASE_URL "postgres://${V[POSTGRES_USER]:-medusa}:${V[POSTGRES_PASSWORD]}@postgres:5432/${V[POSTGRES_DB]:-medusa}?sslmode=disable"
put REDIS_URL "redis://:${V[REDIS_PASSWORD]}@redis:6379"
{ for k in "${ORDER[@]}"; do printf '%s=%s\n' "$k" "${V[$k]}"; done; } > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
