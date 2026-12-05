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
# Overlay files: staging reads secrets/<name> (historical); any other env reads ONLY secrets/<name>.<env>, so staging/test keys can never leak into production.
SFX=""; [ "$ENVN" = staging ] || SFX=".$ENVN"
for pair in STRIPE_API_KEY:stripe_secret_key STRIPE_WEBHOOK_SECRET:stripe_webhook_secret STRIPE_PUBLISHABLE_KEY:stripe_publishable_key \
  PAYPAL_CLIENT_ID:paypal_client_id PAYPAL_CLIENT_SECRET:paypal_client_secret PAYPAL_WEBHOOK_ID:paypal_webhook_id \
  AIRWALLEX_CLIENT_ID:airwallex_client_id AIRWALLEX_API_KEY:airwallex_api_key AIRWALLEX_WEBHOOK_SECRET:airwallex_webhook_secret DR_BFF_SECRET:dr_bff_secret SUPPLY_INGEST_SECRET:supply_ingest_secret SUPPLY_CALLBACK_SECRET:supply_callback_secret \
  KLAVIYO_PRIVATE_KEY:klaviyo_private_key META_CAPI_TOKEN:meta_capi_token SENTRY_DSN:sentry_dsn \
  JWT_SECRET:jwt_secret COOKIE_SECRET:cookie_secret POSTGRES_PASSWORD:postgres_password REDIS_PASSWORD:redis_password; do
  f="$SD/${pair#*:}$SFX"; [ -s "$f" ] && put "${pair%%:*}" "$(tr -d '\r\n' < "$f")"
done
# common aliases
[ -z "${V[STRIPE_API_KEY]:-}" ] && put STRIPE_API_KEY "${V[STRIPE_SECRET_KEY]:-}"
for k in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET COOKIE_SECRET; do
  [ -n "${V[$k]:-}" ] || { echo "missing $k: run deploy/gen-secrets.sh" >&2; exit 1; }; done
# Production guardrails: never the manual test provider, never test-mode keys, fulfilment defaults to none, no SHOPIFY_*.
if [ "$ENVN" = production ] || [ "${V[DC_LIVE]:-}" = 1 ]; then   # DC_LIVE=1 marks a promoted (live) staging stack
  [ -z "${V[DR_ALLOW_MANUAL_TEST]:-}" ] || { echo "refusing: DR_ALLOW_MANUAL_TEST must never be set in production" >&2; exit 1; }
  [ -n "${V[DR_BFF_SECRET]:-}" ] || { echo "missing DR_BFF_SECRET: run deploy/gen-secrets.sh production" >&2; exit 1; }
  case "${V[STRIPE_API_KEY]:-}" in sk_test_*|rk_test_*) echo "refusing: test-mode Stripe key in production" >&2; exit 1;; esac
  [ -z "${V[PAYPAL_CLIENT_ID]:-}" ] || [ "${V[PAYPAL_ENV]:-}" = live ] || { echo "refusing: PAYPAL_CLIENT_ID set but PAYPAL_ENV != live" >&2; exit 1; }
  [ -z "${V[AIRWALLEX_CLIENT_ID]:-}" ] || [ "${V[AIRWALLEX_ENV]:-}" = prod ] || { echo "refusing: AIRWALLEX_CLIENT_ID set but AIRWALLEX_ENV != prod" >&2; exit 1; }
  [ -n "${V[FULFILMENT_TARGET]:-}" ] || put FULFILMENT_TARGET none   # supply|none; Shopify is removed from Ritora
  case "${V[FULFILMENT_TARGET]}" in supply|none) ;; *) echo "refusing: FULFILMENT_TARGET must be supply|none" >&2; exit 1;; esac
  for k in "${!V[@]}"; do case "$k" in SHOPIFY_*) echo "refusing: $k is retired (no Shopify in Ritora production)" >&2; exit 1;; esac; done
fi
put DATABASE_URL "postgres://${V[POSTGRES_USER]:-medusa}:${V[POSTGRES_PASSWORD]}@postgres:5432/${V[POSTGRES_DB]:-medusa}?sslmode=disable"
put REDIS_URL "redis://:${V[REDIS_PASSWORD]}@redis:6379"
{ for k in "${ORDER[@]}"; do printf '%s=%s\n' "$k" "${V[$k]}"; done; } > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
