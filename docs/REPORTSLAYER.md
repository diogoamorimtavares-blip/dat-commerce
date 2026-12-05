# Reportslayer ↔ DAT Commerce (Ritora)

Reportslayer is the **only** analytics platform for Ritora. It pulls from this Medusa API; nothing is pushed to any other
analytics tool.

- **Base URL (permanent production hostname):** `https://medusa.datops.dev/reporting/v1`
- **Discovery (no auth, no data):** `GET https://medusa.datops.dev/reporting/v1` lists the endpoints, URLs and parameters.
- **Auth:** `Authorization: Bearer dcr_…` (or `X-API-Key: dcr_…`). One key per consumer, created on the VPS
  (`docs/REPORTING_API.md` §2) and pasted straight into Reportslayer > Sources. Never put it in chat, a ticket or a URL.
- **Envelope:** `{ data: [...], pagination: { next_cursor, has_more, total, limit, page }, meta: {...} }`.
  `envelope=0` returns a bare array (pagination in `Link`, `X-Next-Cursor`, `X-Has-More`, `X-Total-Count`); `format=csv`
  returns CSV.
- **Money:** EUR. `*_minor` columns are integer cents (the source of truth); most have a decimal twin (`gross` = 49.99).
  Order amounts are VAT-inclusive charges; `net_ex_vat` removes VAT.
- **Test data:** orders, subscriptions, events and checkout sessions flagged `test` / `controlled_test` are excluded unless
  `include_test=1`.
- Every table stays within Reportslayer's 60-column limit (the smoke test checks it).

Field-level detail for every endpoint is in `docs/REPORTING_API.md` §4. This document is the Reportslayer mapping.

## 1. Tables, keys and sync

| Reportslayer table | Path | Primary key | Date column | Sync mode |
|---|---|---|---|---|
| `orders` | `/orders` | `order_id` | `date` | incremental: `date_field=updated_at` |
| `subscriptions` | `/subscriptions` | `subscription_id` | `created_date` | incremental: `date_field=updated_at` |
| `renewals` | `/renewals` | `event_id` | `date` | date window (events are immutable) |
| `dunning` | `/dunning` | `event_id` | `date` | date window |
| `refunds` | `/refunds` | `refund_id` | `date` (refund date) | date window |
| `customers` | `/customers` | `customer_id` + `brand` | `first_order_date` | re-read the window (lifetime figures move) |
| `upsells` | `/upsells` | `parent_order_id` | `date` | re-read the window (outcomes settle within 60 min) |
| `costs` | `/costs` | `order_id` | `date` | incremental: `date_field=updated_at` |
| `costs_config` | `/costs/config` | `version` + `component` + `key` | — | full sync (small) |
| `daily_summary` | `/daily_summary` | dimension tuple | `date` | re-read the window |
| `funnel_daily` | `/funnel_daily` | dimension tuple (§2.2) | `date` | re-read the window |

### Incremental sync parameters

| Param | Use |
|---|---|
| `start_date`, `end_date` | `YYYY-MM-DD`, inclusive, UTC. Default the last 30 days. History sync: from `2026-12-01`. |
| `date_field=updated_at` | (`orders`, `costs`, `subscriptions`) the window filters on last change instead of creation, so a sync of "since the last run" picks up refunds, status changes and cancellations. Upsert on the primary key. |
| `cursor` | from `pagination.next_cursor`; repeat until `pagination.has_more` is `false`. |
| `page` | 1-based alternative to `cursor` (do not mix the two). |
| `limit` | 1–10,000; use `1000`. |
| `brand`, `market` | comma lists (`brand=ritora`, `market=es,fr`). A key limited to brands reads only those. |
| `outcome` | (`renewals`) `succeeded,failed,recovered,cancelled_dunning`. |
| `include_test=1` | include test data (QA dashboards only). |
| `format=csv`, `envelope=0` | CSV / bare array. |

Recommended schedule: **every 1–2 h**, re-reading the **last 35 days** for the windowed tables (covers a monthly renewal and
its refund period) and `updated_at` since the last successful sync (minus a 1 h overlap) for the incremental ones. The key's
default rate limit is 60 requests / min; `429` carries `Retry-After`.

## 2. Metrics → fields

### 2.1 Metric definitions

| Metric | Table · fields | Definition |
|---|---|---|
| **Revenue (gross)** | `daily_summary.gross` (or Σ `orders.gross`) | Charged amount, VAT-incl., after discounts, incl. shipping. Order date. |
| **Net revenue** | `daily_summary.net`, `net_ex_vat` | gross − refunds (refund date); `net_ex_vat` also removes VAT. |
| **Orders** | `daily_summary.orders`, `acquisition_orders`, `renewals`, `upsell_orders` | All orders, split by type. On `orders`: `is_renewal`, `is_post_purchase`. |
| **AOV** | `daily_summary.gross ÷ orders`; first-order AOV: Σ `orders.gross` where `is_renewal=false and is_post_purchase=false` ÷ count | `funnel_daily.aov_minor` per funnel cell. |
| **Discounts** | `orders.discount_minor`, `orders.discount_code`; `daily_summary.discount` | Medusa promotion discount and code (`null` = none). |
| **New customers** | `daily_summary.new_customers`; `orders.is_new_customer` | First order of the customer in the brand. |
| **Subscriptions started** | `daily_summary.new_subscriptions`; `subscriptions` by `created_date` | |
| **Active subscriptions** | `subscriptions` where `status in (active, past_due)` | `is_paused` / `is_past_due` split. |
| **MRR (run-rate)** | `subscriptions` where `status in (active, past_due)` | Σ (`renewal_price` + `shipping`) × 30 ÷ `cadence_days`. |
| **MRR (billed)** | `renewals` where `outcome = succeeded` | Σ `amount` per month. |
| **Renewals / renewal rate** | `renewals` (`renewal_index`, `outcome`) | Succeeded renewals with `renewal_index = k` ÷ cohort subscriptions old enough for renewal k (`subscription_created_at + k × cadence_days`). |
| **Churn** | `subscriptions` (`cancelled_at`, `cancel_reason`) | Cancelled in the month ÷ active at month start; voluntary vs `cancelled_dunning`. |
| **Dunning** | `dunning` (`outcome`, `attempt`, `failure_code`) | Failure rate = `failed` attempt 1 ÷ renewals due; recovery rate = `recovered` ÷ `failed` attempt 1; dunning churn = `cancelled_dunning`. |
| **Refunds** | `refunds.amount`, `is_full_refund`, `reason`; `daily_summary.refunds` | Refund rate = Σ `refunds.amount` ÷ Σ `orders.gross`. |
| **Upsell (post-purchase) take rate** | `upsells` (`offered`, `accepted`, `accepted_gross`); `funnel_daily.pp_*` | accepted ÷ offered; `offer_signal` says whether *offered* is from events or inferred. |
| **Order-bump take rate** | `funnel_daily.orders_with_bump ÷ orders` (`bump_take_rate`) | Lines flagged `bump`. |
| **Funnel conversion** | `funnel_daily` | `conversion_rate` = orders ÷ sessions; step rates in §2.2. Re-aggregate as Σ numerator ÷ Σ denominator, never an average of rates. |
| **Contribution margin** | `daily_summary.contribution ÷ net_ex_vat`; per order `costs.contribution` | net ex VAT − COGS − packaging − pick & pack − shipping − payment fee. **Show an "estimated costs" badge while `estimate_cost_orders > 0`** (orders priced with an estimated cost item, §4). After ads: − Meta spend. |
| **LTV by cohort** | `customers` by `cohort_month` (`ltv`, `contribution`, `orders_count`, `first_*` dims) | `ltv` = gross − refunds of all orders to date; contribution LTV = `contribution`. Split by `first_funnel_id`, `first_utm_campaign`, `first_ad_id`. |
| **CAC / ROAS** | Meta spend (Reportslayer's Meta connector) ÷ `daily_summary.new_customers`; first-order revenue ÷ spend | Never platform-reported purchases. |
| **Attribution** | `orders.utm_*`, `ad_id`, `creative_id`, `funnel_id`, `checkout_variant`, `experiment_arm` | Last touch with a campaign signal, else first touch. |
| **Cost provenance** | `costs_config.item_status`, `item_source`, `item_as_of`, `item_url`; `costs.cost_estimate_items` | Which cost figures are confirmed vs estimates. |

### 2.2 `funnel_daily` schema (45 columns)

Grain: `date × brand × market × funnel_id × funnel_version × checkout_type × checkout_variant × offer_id × tier_id ×
purchase_mode × utm_source × utm_campaign`. A session = one DR checkout (a Medusa cart with `metadata.dr`); every metric
lands on the session's **start day** (UTC), so each row is a cohort.

| Group | Columns |
|---|---|
| Dimensions (13) | `date, brand, market, funnel_id, funnel_version, checkout_type (standard|express|funnel), checkout_variant, offer_id, tier_id, purchase_mode (one_time|subscription), utm_source, utm_campaign, currency` |
| Steps | `sessions, checkout_started, contact_submitted, shipping_submitted, payment_info_submitted, submit_attempted, submit_attempts` |
| Orders | `orders, units, order_value_minor, order_value, aov_minor, discount_minor, orders_with_discount` |
| Order bump | `orders_with_bump, bump_value_minor, bump_take_rate` |
| Post-purchase | `pp_offered, pp_accepted, pp_declined, pp_accepted_value_minor, pp_accepted_value, pp_take_rate` |
| Totals | `total_value_minor, total_value` (orders + accepted post-purchase) |
| Subscriptions | `subscriptions_started, subscription_share` |
| Rates | `shipping_rate, payment_info_rate, submit_rate, conversion_rate` (÷ sessions), `submit_to_order_rate` (orders ÷ submit_attempted); `null` when the denominator is 0 |

Server-side step events (`Checkout Shipping Submitted`, `Checkout Payment Info`, `Checkout Submitted`) are warehouse-only
rows in `dr_event_log`; they never reach Klaviyo, Meta CAPI or fulfilment. Page / product views are browser data and are not
in this table.

## 3. Dashboards

1. **Executive daily** (`daily_summary`): gross, net ex VAT, orders, AOV, new customers, new subscriptions, refunds,
   contribution (with the estimate badge), Meta spend, CAC, first-order ROAS.
2. **Checkout funnel** (`funnel_daily`): sessions → shipping → payment info → submit → orders by `funnel_id ×
   checkout_type × checkout_variant`; AOV, bump take rate, post-purchase take rate, subscription share; filter by
   `utm_campaign`.
3. **Subscriptions** (`subscriptions`, `renewals`, `dunning`): active, run-rate MRR, billed MRR, renewal rate by
   `renewal_index`, churn by `cancel_reason`, dunning failure / recovery, dunning churn.
4. **Unit economics** (`daily_summary`, `costs`, `costs_config`): gross → refunds → VAT → COGS → fulfilment → shipping → fees
   → contribution → minus spend; a table of `costs_config` rows where `is_estimate = true`.
5. **Cohorts / LTV** (`customers`): LTV and contribution LTV by `cohort_month` × `first_funnel_id` / `first_utm_campaign`.
6. **Creative leaderboard** (`orders` + Meta): by `utm_content` / `ad_id` → spend, new customers, CAC, first-order ROAS,
   30-day LTV.

## 4. Costs: sources and status (version seeded 2026-12-07)

Each cost item carries `status` (`confirmed` | `estimate`), `basis`, `source`, `as_of` and, for published rates, `url`
(`/costs/config`). **Published PSP rates are published standard rates: verify them against your contract.** When the
payments ledger records a provider-reported fee for a charge, that fee replaces the model (`payment_fee_source=provider`).

| Item | Value | Status | Basis | Source |
|---|---|---|---|---|
| COGS `RIT-RELAX-POUCH-30` | €2.00 / pouch | confirmed | owner_stated | Owner figure (creativefactory economics inputs, "owner"; pricing model "COGS €2.00/pouch (owner)"), as of 2026-12-05. Landed basis not documented. |
| COGS `RIT-METAB-POUCH-30` | €2.00 / pouch | confirmed | owner_stated | Same owner figure. |
| COGS, any other SKU | €2.00 | estimate | assumption | Priced like a pouch; listed in `missing_cogs_skus`. |
| Packaging (mailer + insert) | €0.60 / order | estimate | assumption | No contract or invoice found. |
| Pick & pack | €1.80 / order | estimate | assumption | No 3PL contract found. |
| Shipping (ES and FR) | €3.60 (1 unit) … €4.00 (5–6) … €4.40 (10+) | estimate | assumption | No carrier contract found. |
| Stripe (PT RITORA account, entity `pt`) | 1.5% + €0.25 | estimate | published_rate | Standard EEA cards, https://stripe.com/ie/pricing (premium EEA 2.8% + €0.25; UK 2.5% + €0.25; international 3.15% + €0.25, +2% FX). |
| PayPal | 2.90% + €0.35 | estimate | published_rate | https://www.paypal.com/pt/business/paypal-business-fees (EEA payers no cross-border fee; UK +1.29%, other +1.99%). |
| Airwallex (HK account, DAT Global Services Limited, entity `hk`) | 3.60% + HK$2.35 ≈ €0.26 | estimate | published_rate | International cards on the HK price list, https://www.airwallex.com/hk/pricing (EUR/HKD ≈ 9.05; settlement FX not modelled). |
| `manual_test` | 0 | confirmed | system | Internal test provider, no money moves. |
| Unknown provider | 1.5% + €0.25 | estimate | published_rate | Stripe EEA standard rate. |

Seller entities for the docs and deploy env: `DR_PAYMENT_ENTITY_STRIPE=pt`, `DR_PAYMENT_ENTITY_AIRWALLEX=hk`.

### What the owner must supply (to turn estimates into confirmed figures)

1. **Landed COGS** per pouch: confirm whether €2.00 includes inbound freight / duty to the PT warehouse; COGS for any new SKU.
2. **Packaging** per order (mailer, insert, filler): supplier invoice.
3. **Pick & pack** per order: 3PL / warehouse contract.
4. **Carrier rates** ES and FR by units / weight: carrier contract.
5. **PSP contract rates**: Stripe (PT), PayPal (which entity holds the account: `DR_PAYMENT_ENTITY_PAYPAL`), Airwallex (HK),
   including any FX / settlement fees.
6. Optional: support cost per order, dispute / chargeback fees, reserve holds.

Save them as the next version with `data.provenance` (`status: "confirmed"`, `basis: "contract" | "invoice"`) through
`POST /admin/reporting/costs` (`docs/REPORTING_API.md` §5); dashboards stop flagging those items automatically.

## 5. Smoke test

`scripts/reporting-smoke.sh` checks discovery, the 401 without a key and every endpoint (200, envelope, key columns, ≤ 60
columns). The key is read from an env var and never printed (it reaches curl through a process-substitution header).

```bash
read -rs DCR_KEY && export DCR_KEY && bash scripts/reporting-smoke.sh        # production: https://medusa.datops.dev
BASE=http://127.0.0.1:9000 START=2026-12-01 END=2026-12-31 bash scripts/reporting-smoke.sh   # another host / window
```

Exit 0 and `13 passed, 0 failed` = ready for Reportslayer. Needs `bash`, `curl`, `jq`.
