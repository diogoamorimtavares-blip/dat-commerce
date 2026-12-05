#!/usr/bin/env bash
# Reporting API smoke test — every /reporting/v1 endpoint returns 200 with the expected shape.
#
#   DCR_KEY=<dcr_… key> bash scripts/reporting-smoke.sh                       # production: https://medusa.datops.dev
#   DCR_KEY=… BASE=http://127.0.0.1:9000 START=2026-12-01 END=2026-12-31 bash scripts/reporting-smoke.sh
#
# The key is read from $DCR_KEY (override the variable name with KEY_ENV=OTHER_VAR) and is NEVER printed: it reaches
# curl through a process-substitution header file, so it is not on the command line (ps) or in any output.
# Needs: bash, curl, jq. 13 requests (well under the 60/min key limit). Exit 0 = all checks passed.
set -euo pipefail
set +x # never trace: the key must not be echoed

BASE="${BASE:-https://medusa.datops.dev}"; BASE="${BASE%/}"
KEY_ENV="${KEY_ENV:-DCR_KEY}"
KEY="${!KEY_ENV:-}"
END="${END:-$(date -u +%F)}"
START="${START:-$(date -u -d "$END -29 days" +%F 2>/dev/null || date -u -v-29d +%F)}"
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }
[ -n "$KEY" ] || { echo "set \$$KEY_ENV to a reporting API key (dcr_…)" >&2; exit 2; }
[[ "$KEY" == dcr_* ]] || { echo "\$$KEY_ENV does not look like a dcr_ key" >&2; exit 2; }

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0; pass=0
ok() { pass=$((pass + 1)); printf 'ok    %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL  %s — %s\n' "$1" "$2"; }

# GET with the key header; body → $TMP/body, prints the HTTP status
get() { curl -sS -o "$TMP/body" -w '%{http_code}' --max-time 120 -H @<(printf 'Authorization: Bearer %s\n' "$KEY") "$1"; }

# 1) discovery (no auth)
code="$(curl -sS -o "$TMP/body" -w '%{http_code}' --max-time 30 "$BASE/reporting/v1")"
if [ "$code" = 200 ] && jq -e '.base_url and (.endpoints | index("/reporting/v1/funnel_daily"))' "$TMP/body" >/dev/null; then ok "discovery (base_url $(jq -r .base_url "$TMP/body"))"; else bad discovery "HTTP $code or missing base_url / funnel_daily"; fi
# 2) auth is enforced
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "$BASE/reporting/v1/orders")"
[ "$code" = 401 ] && ok "no key → 401" || bad "no key" "expected 401, got $code"

# 3) every endpoint: 200, envelope {data[], pagination{has_more,limit}, meta{endpoint,currency}} and its key columns
check() {
  local ep="$1" cols="$2" q="${3:-}"
  local url="$BASE/reporting/v1/$ep?start_date=$START&end_date=$END&limit=50$q"
  local code; code="$(get "$url")" || { bad "$ep" "curl error"; return; }
  if [ "$code" != 200 ]; then bad "$ep" "HTTP $code $(jq -r '.code? // empty' "$TMP/body" 2>/dev/null)"; return; fi
  if ! jq -e '(.data | type == "array") and (.pagination | has("has_more") and has("limit")) and (.meta.currency == "EUR") and (.meta.endpoint | type == "string")' "$TMP/body" >/dev/null; then bad "$ep" "envelope shape"; return; fi
  local n; n="$(jq '.data | length' "$TMP/body")"
  if [ "$n" -gt 0 ]; then
    local missing; missing="$(jq -r --arg c "$cols" '($c | split(",")) - (.data[0] | keys) | join(",")' "$TMP/body")"
    [ -z "$missing" ] || { bad "$ep" "row lacks: $missing"; return; }
    local wide; wide="$(jq '[.data[] | keys | length] | max' "$TMP/body")"
    [ "$wide" -le 60 ] || { bad "$ep" "$wide columns (> 60)"; return; }
  fi
  ok "$ep ($n rows$( [ "$n" -gt 0 ] || printf ', shape of envelope only'))"
}
check orders        order_id,created_at,updated_at,brand,market,purchase_type,gross_minor,discount_minor,discount_code,refunded_minor,net_minor,is_renewal,is_post_purchase,utm_source
check subscriptions subscription_id,status,created_at,cancelled_at,renewal_price_minor,cadence_days,renewals_count,total_paid_minor,net_paid_minor,discount_code
check renewals      event_id,occurred_at,subscription_id,outcome,amount_minor,renewal_index
check dunning       event_id,occurred_at,subscription_id,outcome,attempt,failure_code
check customers     customer_id,first_order_date,cohort_month,orders_count,ltv_minor,contribution_minor,contribution_uses_placeholder_costs
check refunds       refund_id,refunded_at,order_id,amount_minor,is_full_refund,reason
check upsells       parent_order_id,date,offered,status,accepted,accepted_gross_minor
check costs         order_id,date,gross_minor,net_ex_vat_minor,total_cost_minor,contribution_minor,cost_version,cost_all_confirmed,cost_estimate_items
check costs/config  component,key,value_minor,pct,item_status,is_estimate,item_source,item_as_of
check daily_summary date,brand,orders,gross_minor,refunds_minor,net_minor,net_ex_vat_minor,total_cost_minor,contribution_minor,estimate_cost_orders
check funnel_daily  date,brand,market,funnel_id,checkout_type,offer_id,purchase_mode,sessions,shipping_submitted,payment_info_submitted,submit_attempted,orders,order_value_minor,bump_take_rate,pp_take_rate,subscriptions_started,conversion_rate

echo "---- $pass passed, $fail failed ($BASE, $START..$END)"
[ "$fail" -eq 0 ]
