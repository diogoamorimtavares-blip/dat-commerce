#!/usr/bin/env bash
# stripe-webhook.sh <env> <public-base-url>: registers the Stripe webhook endpoint via the Stripe API using STRIPE_API_KEY from
# secrets/<env>.env (or secrets/stripe_secret_key[.<env>]); stores the returned whsec in STRIPE_WEBHOOK_SECRET (secrets/<env>.env).
# Never prints the key or the signing secret. Idempotent: if an endpoint with the URL exists, it is reused (its secret cannot be re-read: delete it in Stripe to regenerate).
# Then redeploy/restart so the server reads the secret:  bash deploy/deploy.sh <env> <ref>
set -euo pipefail
ENVN="${1:?env}"; BASE="${2:?https://host}"; DC_ROOT="${DC_ROOT:-/opt/dat-commerce}"; SD="${DC_SECRETS_DIR:-$DC_ROOT/secrets}"
F="$SD/$ENVN.env"; URL="${BASE%/}/hooks/payment/stripe_stripe"
KEY="$(grep -E '^(export )?STRIPE_API_KEY=' "$F" | tail -1 | cut -d= -f2- | tr -d "\"' \r")"
[ -n "$KEY" ] || { f="$SD/stripe_secret_key"; [ "$ENVN" = staging ] || f="$f.$ENVN"; [ -s "$f" ] && KEY="$(tr -d '\r\n' < "$f")"; }
[ -n "$KEY" ] || { echo "no STRIPE_API_KEY in $F" >&2; exit 1; }
case "$KEY" in sk_live_*|rk_live_*) ;; *) echo "refusing: not a live key (sk_live_/rk_live_)" >&2; exit 1;; esac
api() { printf 'user = "%s:"\n' "$KEY" | curl -fsS -K - "$@"; }
# payment_intent.* drive Medusa's payment sessions + renewal SCA recovery; charge.* / refund.* / dispute / payout feed the
# DR payment ledger (fees, net, refunds, disputes, payout id) — src/lib/payments/webhooks.ts.
EV=(payment_intent.succeeded payment_intent.amount_capturable_updated payment_intent.payment_failed payment_intent.partially_funded
    payment_intent.requires_action payment_intent.canceled charge.succeeded charge.updated charge.refunded charge.refund.updated
    refund.created refund.updated charge.dispute.created charge.dispute.updated charge.dispute.closed payout.paid)
EXISTING="$(api "https://api.stripe.com/v1/webhook_endpoints?limit=100" | jq -r --arg u "$URL" '[.data[]|select(.url==$u)][0].id // empty')"
if [ -n "$EXISTING" ]; then
  # Reuse it (its secret cannot be re-read) but bring its event list up to date.
  UP=(); for e in "${EV[@]}"; do UP+=(--data-urlencode "enabled_events[]=$e"); done
  api "https://api.stripe.com/v1/webhook_endpoints/$EXISTING" "${UP[@]}" >/dev/null
  echo "endpoint for $URL already exists; enabled events updated (${#EV[@]}); STRIPE_WEBHOOK_SECRET not changed"; exit 0; fi
ARGS=(--data-urlencode "url=$URL" --data-urlencode "description=dat-commerce $ENVN")
for e in "${EV[@]}"; do ARGS+=(--data-urlencode "enabled_events[]=$e"); done
SECRET="$(api https://api.stripe.com/v1/webhook_endpoints "${ARGS[@]}" | jq -r '.secret // empty')"
[ -n "$SECRET" ] || { echo "Stripe did not return a secret" >&2; exit 1; }
umask 077; sed -i '/^STRIPE_WEBHOOK_SECRET=/d' "$F"; [ -z "$(tail -c1 "$F")" ] || echo >> "$F"; echo "STRIPE_WEBHOOK_SECRET=$SECRET" >> "$F"
echo "registered $URL; STRIPE_WEBHOOK_SECRET stored (not printed). Now redeploy."
