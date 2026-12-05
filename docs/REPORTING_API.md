# Reporting API (`/reporting/v1/*`)

Read-only, brand-agnostic commerce data for marketing-reporting tools. The first consumer is **Reportslayer**
(app.reportslayer.com), which pulls Ritora's Medusa data as a *custom API source* beside its native Meta Ads, GA4 and
Klaviyo connectors. Success measure: collected gross profit and qualified demand become visible per ad, funnel and offer,
so spend can follow contribution rather than platform-reported ROAS.

- **Host:** `https://medusa.datops.dev` (permanent production hostname; base URL `https://medusa.datops.dev/reporting/v1`). The `/reporting` path is NOT behind Cloudflare Access; `/app*` and
  `/admin*` are, so a SaaS cannot reach admin routes. The API has its own authentication.
- **Source of truth:** the Medusa Postgres (orders, payments, refunds, `dr_subscription`, `dr_event_log`). Reportslayer is
  a consumer, not a source of truth. Nothing flows back.
- **Code:** `src/lib/reporting/*` (logic), `src/api/reporting/v1/*` (routes), `src/modules/dr_reporting` (keys, audit log,
  cost config), `scripts/reporting-keys.ts` (CLI), `scripts/reporting-costs.ts` (sourced cost table), `src/api/admin/reporting/*` (admin).
- **Sync verification:** `docs/REPORTSLAYER.md` (every endpoint → dashboard metric, incremental sync params) and
  `scripts/reporting-smoke.sh` (every endpoint 200 + expected shape).

## 1. What Reportslayer expects (research, 2026-12-05)

Evidence, from Reportslayer's public docs (docs.reportslayer.com):

| Question | Finding | Source |
|---|---|---|
| How a custom API is added | A workspace assistant (Claude / ChatGPT, through the Reportslayer plugin) configures a **read-only** connection from the API's docs and tests it before the first sync. **Credentials are entered only on the Reportslayer Sources page** ("API keys, tokens, or OAuth credentials"), never in chat. | [Custom API sources](https://docs.reportslayer.com/en/articles/1796029207-custom-api-sources), [Connect any system with an API](https://docs.reportslayer.com/en/articles/1796029998-how-to-connect-any-system-with-an-api-wms-erp-crm-or-3_pl) |
| Sync modes | Full sync (default; removes records the API no longer returns), keep-older-rows, **incremental** (changed since the last sync + periodic full refresh), **date-windowed history sync** (walks back from a start date in chunks, newest first, resumable; later syncs re-read only the recent window). Optional per-record detail enrichment. | Custom API sources |
| Refresh cadence | Custom connections: **every 6 h by default, configurable 1–24 h**, or on demand. Linked Google Sheets: hourly on Pro, every 6 h on Free. Dashboards refresh after every sync. | Custom API sources; [CSV & Sheets](https://docs.reportslayer.com/en/articles/1796028820-bring-in-custom-data-csv-google-sheets-push-api-supabase-and-custom-ap_is) |
| Table limits | **60 columns per table**; Push API **10,000 rows per call**; Supabase tables up to 200,000 rows, 20 tables, a primary key for views, one date column. | [Push API](https://docs.reportslayer.com/en/articles/1796029202-push-api), [Connect Supabase](https://docs.reportslayer.com/en/articles/1796029204-connect-supabase) |
| Typing | Number columns become metrics, text columns dimensions; types are inferred (string, number, date, datetime, boolean). CSV: Text / Number / Currency / Date, max one date column. | Push API; CSV & Sheets |
| Other inputs | **CSV upload** (≤ 50 MB), **Google Sheets** (private link or published CSV), **Push API** (`POST https://app.reportslayer.com/api/v1/tables/:table_key/rows`, `Authorization: Bearer rsl_…`, modes append / merge / replace / replace_dates), **Supabase** (Data API + secret key). **BigQuery is not listed** as a source. | same |

What the docs do **not** specify: the exact auth header, response envelope / records path, pagination style or date-parameter
names of a custom API. The assistant reads *our* docs and adapts. So the API follows the most common custom-source
convention and accepts every reasonable variant:

- **Auth:** `Authorization: Bearer <key>` (recommended), or `X-API-Key: <key>`, or HTTP Basic with the key as password.
- **Shape:** a JSON array of **flat rows** (scalars only, ≤ 60 columns). By default it is wrapped in `{ data, pagination, meta }`
  (records path `data`). With `?envelope=0` it is a **bare array** and pagination moves to headers. With `?format=csv` it is
  **CSV** (for Sheets / CSV upload).
- **Date range:** `?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`, both **inclusive, UTC days** (aliases `date_from/date_to`,
  `since/until`). Default: the last 30 days. Max 1,100 days per request: use the date-windowed history sync for older data.
- **Pagination:** cursor (`pagination.next_cursor` → `?cursor=`, also `Link: <…>; rel="next"`, `X-Next-Cursor`,
  `X-Has-More`) **or** page (`?page=1,2,…`). `?limit=` 1–10,000, default 1,000 (Reportslayer's per-call row limit).
- **Incremental:** `/subscriptions?date_field=updated_at` returns rows changed in the window. Order and refund rows do not
  change after they are written, except an order's refunded totals, so re-reading the recent window (the date-windowed
  sync default) picks up refunds.

## 2. Authentication and security

- **Per-consumer API keys** `dcr_<prefix12>_<secret>`. Only `sha256(key)` is stored (`dr_reporting_key`). The prefix is
  public (shown in lists and logs). A key is shown once, at creation.
- **Scopes:** `read` (every key), `pii` (may request `?pii=1`). **Brand restriction:** a key may be limited to brands
  (`brands=ritora`). Without `?brand` it reads only its own brands; asking for another brand returns 403.
- **Read-only:** GET only; no route writes commerce data; SELECT-only queries.
- **PII minimisation:** customers are identified by the Medusa customer id and **`email_sha256`** = sha256 of the trimmed,
  lowercased email (the same normalisation Meta uses). Plain `email` appears only with `?pii=1` **and** a key with the `pii`
  scope. Names, addresses, phones, IPs and user agents are never returned.
- **Rate limiting:** per key, fixed one-minute window (default 60 requests / min, set per key). Over the limit: `429` +
  `Retry-After`. `X-RateLimit-Limit / -Remaining / -Reset` are on every response. The window is per server process.
- **Audit:** every request (including 401 / 403 / 429) is written to `dr_reporting_access_log` **before** the response is
  sent: key id + prefix, endpoint, query (keys / tokens stripped), status, row count, pii flag, IP, user agent, duration.
  Read it at `GET /admin/reporting/access-log`.
- `?api_key=` in the query string is **disabled** unless `REPORTING_ALLOW_QUERY_KEY=true`. It exists only for Google Sheets
  `IMPORTDATA`, which cannot send headers; query strings end up in proxy logs.
- Responses are `Cache-Control: no-store`.

### Creating a key on the VPS

```bash
ssh <vps>
cd /opt/dat-commerce                       # compose project dc-staging (docs/PRODUCTION_LAUNCH.md)
# 1. deploy this release so the dr_reporting migration runs (deploy.sh runs `docker compose run --rm migrate`)
# 2. create the key (printed ONCE; paste it straight into Reportslayer > Sources):
docker compose -p dc-staging exec server npx medusa exec ./scripts/reporting-keys.js create reportslayer brands=ritora
#    options: scopes=pii (plain email with ?pii=1; Reportslayer does not need it), rate=120 (requests/min)
docker compose -p dc-staging exec server npx medusa exec ./scripts/reporting-keys.js list
docker compose -p dc-staging exec server npx medusa exec ./scripts/reporting-keys.js revoke <id|prefix>
```

Locally: `npm run reporting-keys -- create reportslayer`, `npm run reporting-keys -- list`,
`npm run reporting-keys -- revoke <id|prefix>`.

Admin API (behind Cloudflare Access + Medusa admin auth): `GET /admin/reporting/keys`,
`POST /admin/reporting/keys {name, scopes?, brands?, rate_limit_per_minute?}`, `DELETE /admin/reporting/keys/:id`.

Never paste a key into a chat with an assistant (Reportslayer's own rule as well). To rotate: create the new key, update
the source in Reportslayer, then revoke the old key.

## 3. Common parameters

| Param | Meaning |
|---|---|
| `start_date`, `end_date` | `YYYY-MM-DD`, inclusive, UTC. Default: the last 30 days. |
| `brand` | comma list (e.g. `ritora`). Default: every brand the key may read. |
| `market` | comma list (`es,fr`). |
| `include_test=1` | include `test` and `controlled_test` orders / subscriptions / events (excluded by default). |
| `pii=1` | add plain `email` (the key needs the `pii` scope). |
| `limit` | 1–10,000, default 1,000. |
| `cursor` / `page` | pagination (one or the other). |
| `format=csv` | CSV instead of JSON (spreadsheet formula injection is guarded). |
| `envelope=0` | bare JSON array; pagination in the `Link`, `X-Next-Cursor`, `X-Has-More`, `X-Total-Count` headers. |
| `date_field=updated_at` | (orders, costs, subscriptions) filter on last change instead of creation, for incremental sync. |
| `outcome` | (renewals) `succeeded,failed,recovered,cancelled_dunning`. |

Money: **EUR minor units** (`*_minor`, integer cents, the source of truth) **plus a decimal twin** (`gross` = 49.99). Order
amounts are VAT-inclusive charges; `vat_minor` / `net_ex_vat` give the VAT split.

## 4. Endpoints

`GET /reporting/v1` (no auth) lists the endpoints and parameters.

### `/reporting/v1/orders`: one row per order
Primary key `order_id`; date column `date` (order date, UTC).

`order_id, display_id, created_at, updated_at, date, brand, market, customer_id, email_sha256, [email], is_new_customer, offer_id,
offer_version, tier_id, purchase_type (subscription|one_time), funnel_id, funnel_version, checkout_variant, experiment_arm,
is_renewal, renewal_index, subscription_id, is_post_purchase, parent_order_id, units, currency, gross_minor, gross,
discount_minor, discount_code, promo_code, shipping_minor, shipping, vat_minor, refunded_minor, refunded, net_minor, net, provider,
provider_reference, seller_entity, is_test, utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbclid, gclid,
has_fbc, has_fbp, ad_id, adset_id, campaign_id, creative_id, landing_path, referrer, first_touch_utm_source,
first_touch_utm_campaign, attribution_id`

- **No duplicate revenue.** A first order, each renewal (`is_renewal`, `renewal_index` ≥ 1, `subscription_id`) and each
  one-click upsell (`is_post_purchase`, `parent_order_id`) is its **own Medusa order and its own row**. A renewal is never
  folded into its first order and an upsell never into its parent. `gross` = what the provider charged for that order
  (after discounts, incl. shipping, VAT-inclusive). Refunds are separate rows in `/refunds`; `net = gross − refunded`.
- `is_new_customer`: this order is the customer's first acquisition order (renewals and upsells never count).
- `checkout_variant`: the order's experiment `checkout_version`, else its funnel version's `checkout_variant`.
- **Attribution the checkout actually stores** (`contracts/attribution.ts`, saved by `src/lib/checkout.ts` on the cart →
  order `metadata.dr.attribution` → subscription → every renewal): `first_touch` / `last_touch`, each with `landing_path,
  referrer, utm_source/medium/campaign/content/term, fbclid, fbc, fbp, ttclid, gclid`; plus `creative_id, angle, hook,
  format, publisher, ad_id, adset_id, campaign_id` when the storefront parsed them; and `experiment` (`arm`,
  `page_version`, `checkout_version`). UTM columns use the **last touch if it carries a campaign signal, else the first
  touch**. `fbc` / `fbp` are reported as presence flags only. Client IP and user agent are stored for Meta CAPI but never
  returned.
- Renewals inherit the subscription's attribution, so renewal revenue is attributable to the acquiring ad.
- Checkout discount codes (Medusa Promotions): `discount_minor` is the promotion discount Medusa applied (recorded on the order as
  `dr.discount_minor`) and `promo_code` the code (the customer-entered code, else the applied automatic promotions,
  comma-joined; null = none). `gross` is already after the discount. A renewal discounted by a renewal-flagged promotion
  records the same two fields. (Orders carry `discount_minor` only, no decimal `discount` column, to stay within
  Reportslayer's 60-column limit with `pii=1`; divide by 100 for euros.)
- `discount_code`: the same code, read tolerantly (`dr.promo_code` / `promo_codes`, `dr.discount_code`, `dr.promotion.code`,
  else the Medusa promotions linked to the order via `order_promotion`); `null` when none. Use `discount_code` in
  Reportslayer; `promo_code` stays for compatibility. Also on `/costs` and `/subscriptions` (first order's code).
- A renewal's save-offer discount shows in `discount_minor` only when the order records `dr.discount_minor`; today the renewal is
  charged and recorded at the discounted price, so `gross` is correct and `discount_minor` reads 0.

### `/reporting/v1/subscriptions`: one row per subscription
Primary key `subscription_id`; date column `created_date` (or `updated_at` with `date_field=updated_at`).
`status, created_at, cohort_month, cancelled_at, cancel_reason, is_paused, paused_at, paused_until, plan
(offer@version:tier), offer_id, offer_version, tier_id, quantity, items, cadence_days, next_charge_at, renewal_price,
shipping, next_discount_percent, renewals_count, failed_attempts, first_failed_at, is_past_due, orders_count, total_paid,
refunded, net_paid, origin_order_id, funnel_id, checkout_variant, discount_code (first order's code), renewal_discount_code
(code applied to renewals, when the promotion opts in), experiment_arm, provider, seller_entity, utm_source,
utm_campaign, utm_content, ad_id, creative_id, is_test, updated_at` (+ `customer_id`, `email_sha256`).
`total_paid` = the first order + every renewal of that subscription (upsells are not subscription revenue).

### `/reporting/v1/renewals` and `/reporting/v1/dunning`
One row per renewal attempt event (`dr_event_log`). Primary key `event_id`; date column `date`.
`outcome`: `succeeded` (Renewal Succeeded), `failed` (Payment Failed: `attempt`, `failure_code`), `recovered` (Payment
Recovered), `cancelled_dunning` (cancelled after the dunning schedule: retries at +1 d, +3 d, +7 d, cancel 14 d after the
first failure). Plus `renewal_index, order_id, amount, offer_id, tier_id, cadence_days, subscription_created_at,
cohort_month, subscription_status, provider`. `/dunning` = every outcome except `succeeded`.

### `/reporting/v1/customers`: one row per (brand, customer)
The cohort is the customers whose **first order date** is in the range; lifetime figures use all their orders to date.
Primary key `customer_id` (+ `brand`); date column `first_order_date`.
`first_order_id, first_order_at, cohort_month, first_market, first_funnel_id, first_checkout_variant, first_offer_id,
first_tier_id, first_purchase_type, first_order_gross, first_utm_source / campaign / content, first_ad_id,
first_creative_id, orders_count, acquisition_orders, renewals_count, upsell_orders, gross, refunded, ltv (= gross −
refunds), contribution, contribution_uses_placeholder_costs, last_order_at, subscriptions_count, active_subscriptions,
has_active_subscription`.

### `/reporting/v1/refunds`: one row per refund
Primary key `refund_id`; date column `date` (refund date). Each refund is counted once, from the first source that has it:
Medusa payment-module refunds (`source=payment`); the payments stream's `dr_payment_ledger` once deployed (`source=ledger`,
for off-session renewal / upsell charges; a ledger row that mirrors a Medusa refund is skipped); and, only for an order with
neither, an `Order Refunded` lifecycle event (`source=event`). Columns: `order_id, order_created_at, brand, market,
customer_id, offer_id, tier_id, purchase_type, funnel_id, is_renewal, renewal_index, is_post_purchase, subscription_id,
provider, seller_entity, amount, order_gross, is_full_refund, reason, source`.

### `/reporting/v1/upsells`: post-purchase outcome per acquisition order
Primary key `parent_order_id`; date column `date`. `offered, offered_offer_ids, offer_signal, status
(accepted|declined|pending|not_offered), accepted, declined, accepted_count, accepted_order_ids, accepted_offer_ids,
accepted_gross` + funnel / variant / offer / utm dimensions.
**Limitation:** `dr_event` records `Post Purchase Accepted` only; the storefront does not emit offered / declined events
yet. Once it emits `Post Purchase Offered` / `Post Purchase Declined` with `order_id` = the parent order, those are used
(`offer_signal=event`). Until then, *offered* is inferred from eligibility (a saved payment method + a non-empty
post-purchase list on the funnel or offer), and *declined* = offered and not accepted after
`REPORTING_UPSELL_WINDOW_MINUTES` (60).

### `/reporting/v1/costs` and `/reporting/v1/costs/config`
`/costs`, per order: `gross, discount_minor, discount_code, cogs, packaging_minor, fulfilment (packaging + pick & pack),
shipping_cost, payment_fee, payment_fee_source (provider|model), total_cost, net_ex_vat, contribution, cogs_complete,
missing_cogs_skus, cost_version, cost_placeholder, cost_source, cost_all_confirmed, cost_estimate_items`.
`cost_estimate_items` lists the cost items that priced this order and are still **estimates** (`<component>:<key>`, e.g.
`shipping_cost_by_units:default`); `cost_all_confirmed=true` only when none did. A provider-reported fee from the payments
ledger is never an estimate. `meta.cost_configs` names the config versions used, each with its `estimate_items`.
`/costs/config`: the cost table itself, one row per (version, component, key) with `placeholder` and `source` (version
level) and **per-item provenance**: `item_status (confirmed|estimate), is_estimate, item_basis (owner_stated | invoice |
contract | measured | published_rate | assumption | system), item_source, item_as_of, item_url, item_note`.

### `/reporting/v1/daily_summary`
`date × brand × market × funnel_id × offer_id` → `orders, acquisition_orders, new_customers, new_subscriptions,
one_time_orders, renewals, upsell_orders, units, refunded_orders, gross, discount, shipping, vat, refunds, net, net_ex_vat,
cogs, fulfilment, shipping_cost, payment_fee, total_cost, contribution, placeholder_cost_orders, estimate_cost_orders`
(`estimate_cost_orders` = orders priced with at least one estimated cost item: flag contribution while it is > 0).
Order metrics land on the order date; refunds on the **refund date** (cash view). So for the same range and filters:
`Σ daily.gross = Σ orders.gross`, `Σ daily.refunds = Σ refunds.amount`, `Σ daily.net = Σ gross − Σ refunds`.

### `/reporting/v1/funnel_daily`
Checkout funnel. Grain: `date × brand × market × funnel_id × funnel_version × checkout_type × checkout_variant × offer_id ×
tier_id × purchase_mode × utm_source × utm_campaign` (no single primary key: use the dimension tuple; date column `date`).
A **session** is one DR checkout session (a Medusa cart with `metadata.dr`, created by `POST /store/dr/checkout/sessions`);
every metric lands on the day the session **started** (UTC), so a row is a cohort.

| Column | Source |
|---|---|
| `sessions` = `checkout_started` | the cart exists (also the `Checkout Started` lifecycle event) |
| `contact_submitted` | cart email set |
| `shipping_submitted` | cart shipping address, or a `Checkout Shipping Submitted` step event (quote/shipping step) |
| `payment_info_submitted` | payment collection / provider on the cart, or a `Checkout Payment Info` step event |
| `submit_attempted`, `submit_attempts` | sessions with ≥ 1 / total `Checkout Submitted` step events (one per complete call), or an order |
| `orders`, `units`, `order_value_minor`, `aov_minor` | the order completed from the cart (`order_cart`), charged gross (VAT-incl., after discounts, incl. shipping) |
| `discount_minor`, `orders_with_discount` | the order's discount |
| `orders_with_bump`, `bump_value_minor`, `bump_take_rate` | order lines flagged `bump` (order bump) ÷ orders |
| `pp_offered`, `pp_accepted`, `pp_declined`, `pp_accepted_value_minor`, `pp_take_rate` | post-purchase outcome per order, same rules as `/upsells` (accepted ÷ offered) |
| `total_value_minor` | order value + accepted post-purchase value |
| `subscriptions_started`, `subscription_share` | subscription orders ÷ orders |
| `shipping_rate`, `payment_info_rate`, `submit_rate`, `conversion_rate`, `submit_to_order_rate` | step ÷ sessions (last: orders ÷ submit_attempted); `null` when the denominator is 0 |

- `checkout_type`: `express` (payment initialised from an express wallet button: `InitPaymentRequest.express=true`, or an
  "express" checkout variant), else `funnel` (session has a `funnel_id`), else `standard`. `checkout_variant`: the
  experiment's `checkout_version`, else the funnel version's `checkout_variant`, else `standard@1`.
- `purchase_mode` = `one_time|subscription`, `tier_id`, `offer_id` = the session's final selection.
- The three step events are **warehouse-only** rows in `dr_event_log` (`src/lib/funnel-events.ts`), written by the checkout
  routes (address PATCH, payment init, complete). They are never on the `dr.lifecycle` bus, so they never reach Klaviyo,
  Meta CAPI or fulfilment. Sessions from before this release still count through the cart state; only `submit_attempts` of
  an abandoned pre-release session is unknown (0).
- **Not recorded server-side:** landing-page / product views (browser-pixel data). `sessions` are checkout sessions.
- Test sessions (`dr.test` / `dr.controlled_test` on the cart) are excluded unless `include_test=1`.

### Reconciliation (proved by tests)
Two test files assert the rules below: `src/lib/reporting/__tests__/reporting.unit.spec.ts` and
`integration-tests/http/reporting.spec.ts`. The integration test drives a real checkout, an upsell, a renewal, a Medusa
refund, an event refund, a dunning failure and a test order through the HTTP API.

- Σ orders.gross = Σ provider charges (captured Medusa payments + off-session renewal / upsell charges).
- No order appears twice, and renewal and upsell rows are separate and flagged.
- Σ refunds rows = Σ orders.refunded, and net = gross − refunds.
- daily_summary gross / refunds / net / orders / renewals / new customers equal the row-level totals.
- Σ customers.ltv = Σ orders.net.
- Test orders are excluded unless `include_test=1`.
- Cursor and page walks return exactly the full list.

## 5. Costs: sourced figures, estimates and what the owner must supply

The full cost table with sources, statuses and the owner's to-do list is in **`docs/REPORTSLAYER.md` §4**. Summary:
COGS €2.00 / pouch is owner-stated (`confirmed`, basis `owner_stated`); payment fees are the providers' published
standard EEA rates (`estimate`, basis `published_rate`, verify against your contract); packaging, pick & pack and carrier
costs are still assumptions (`estimate`). Each item carries `source`, `as_of` and `status` in `data.provenance`.

New brands get a v1 seeded automatically: Ritora gets the sourced table (`SOURCED_COSTS`), any other brand the
placeholder table. A deployment whose Ritora v1 was seeded with the older placeholder values gets the sourced table as the
next version with:

```bash
docker compose -p dc-staging exec server npx medusa exec ./scripts/reporting-costs.js            # dry run: prints the plan
docker compose -p dc-staging exec server npx medusa exec ./scripts/reporting-costs.js apply       # writes the next version (positional: medusa exec rejects --apply)
```

It is effective from 2026-01-01 (it reprices the history the placeholder priced) and refuses to run over an
owner-authored version. Owner actuals are saved as the next version, never edited in place; send `data.provenance` with
them so dashboards stop flagging those items:

```bash
# through Cloudflare Access + an admin session / secret API key
curl -X POST https://medusa.datops.dev/admin/reporting/costs -H 'Content-Type: application/json' -H "Authorization: Bearer $ADMIN_TOKEN" -d '{
  "brand": "ritora", "effective_from": "2026-12-01", "source": "3PL contract 2026-12; carrier contract; Finance landed cost",
  "data": { "currency": "EUR", "sku_cogs_minor": { "RIT-RELAX-POUCH-30": 0, "RIT-METAB-POUCH-30": 0 }, "default_cogs_minor": null,
    "packaging_minor_per_order": { "default": 0 }, "fulfilment_minor_per_order": { "default": 0 },
    "shipping_cost_minor": { "es": { "1": 0 }, "fr": { "1": 0 } },
    "payment_fees": { "stripe": { "pct": 0.015, "fixed_minor": 25 }, "paypal": { "pct": 0.029, "fixed_minor": 35 }, "default": { "pct": 0.015, "fixed_minor": 25 } },
    "provenance": {
      "fulfilment_per_order:*": { "status": "confirmed", "basis": "contract", "as_of": "2026-12-01", "source": "3PL contract, pick & pack per order" } } } }'
```

The config-level `placeholder` flag is computed from the provenance (true while any item is an estimate).

When the payments stream's `dr_payment_ledger` holds a charge, the provider-reported fee per order replaces the modelled fee
automatically (`payment_fee_source=provider`, not an estimate).

Contribution = revenue kept after refunds, **excluding VAT**, minus costs (VAT is not revenue; Medusa stores the VAT
component per order). `analytics/` currently ignores VAT (`vat_rate = 0`), so its contribution reads higher than this API's
until that setting changes.

## 6. Reportslayer setup

1. **Create the key** on the VPS (section 2). Keep it out of chat.
2. In Reportslayer: **Sources → add a custom API source**, and enter the credential there: header `Authorization`, value
   `Bearer dcr_…`. If the form only offers an API-key field, use header `X-API-Key`.
3. Ask the Reportslayer assistant (Claude / ChatGPT) to configure the tables from this document, for example:
   > Connect a custom API source "Ritora Medusa", base URL `https://medusa.datops.dev/reporting/v1`, using the
   > credential saved on the Sources page. Records are in `data`; follow `pagination.next_cursor` with `?cursor=` until
   > `pagination.has_more` is false; use `limit=1000`. Use a date-windowed history sync from 2026-12-01 with
   > `start_date` / `end_date` (YYYY-MM-DD, inclusive) and re-read the last 35 days on each sync. Create tables:
   > `orders` (key `order_id`, date `date`), `daily_summary` (date `date`), `refunds` (key `refund_id`, date `date`),
   > `subscriptions` (key `subscription_id`, date `created_date`, incremental with `date_field=updated_at`),
   > `renewals` (key `event_id`, date `date`), `customers` (key `customer_id`, date `first_order_date`),
   > `upsells` (key `parent_order_id`, date `date`), `costs` (key `order_id`, date `date`), `funnel_daily` (date `date`,
   > no single key: full refresh of the window), `costs_config` (path `costs/config`, full sync). Columns ending `_minor` are
   > integer cents; prefer the decimal twins as currency metrics.
4. **Sync every 1–2 h** (the default is 6 h). Re-reading the recent window picks up refunds, renewals and late upsells; a
   35-day window covers a monthly renewal plus its refund period.
5. Keep `daily_summary` as the main fact table (small and pre-aggregated). Use `orders` for attribution drill-downs and
   `customers` / `subscriptions` for cohorts.
6. Alternatives:
   - `?format=csv` works for a CSV upload or a published Google Sheet.
   - Reportslayer's Push API could receive `daily_summary` instead. It is not built: pull keeps Medusa read-only.
   - The Supabase connector does not apply: Medusa runs its own Postgres, not Supabase.
   - BigQuery is not a Reportslayer source.

Examples:

```bash
curl -s -H "Authorization: Bearer $DCR_KEY" \
  'https://medusa.datops.dev/reporting/v1/orders?start_date=2026-12-01&end_date=2026-12-07&brand=ritora&limit=500' | jq '.data[0], .pagination'
curl -s -H "X-API-Key: $DCR_KEY" 'https://medusa.datops.dev/reporting/v1/daily_summary?start_date=2026-12-01&end_date=2026-12-31&format=csv'
```

## 7. Recommended Reportslayer metrics and dashboards

Spend comes from Reportslayer's native Meta Ads connector; revenue from this API. Never use platform-reported purchases
for CAC.

| Metric | Definition |
|---|---|
| **Blended new-customer CAC** | Meta spend ÷ Σ `daily_summary.new_customers` (same days and market). Subscriber CAC: Meta spend ÷ `new_subscriptions`. |
| **First-order ROAS** | Σ `orders.gross` where `is_new_customer` (or `is_renewal=false and is_post_purchase=false`) ÷ Meta spend. Renewals and upsells are excluded by construction. |
| **Upsell take rate** | `upsells`: count(`accepted`) ÷ count(`offered`). Upsell AOV = Σ `accepted_gross` ÷ count(`accepted`). Also split by `funnel_id`, `checkout_variant`. |
| **Subscription cohorts** | `subscriptions` by `cohort_month`: active share, `renewals_count` distribution, `total_paid`. `customers` by `cohort_month`: `ltv`, `contribution`. |
| **Renewal rate** | `renewals`: succeeded renewals with `renewal_index = k` ÷ subscriptions of the cohort old enough for renewal k (`subscription_created_at + k × cadence_days`). Involuntary failure rate: `failed` (attempt 1) ÷ renewals due. Recovery rate: `recovered` ÷ `failed` attempt 1. |
| **Churn** | `subscriptions`: cancelled in the month ÷ active at the month start, split by `cancel_reason`. Dunning churn = `renewals.outcome = cancelled_dunning`. |
| **LTV** | `customers.ltv` (net of refunds) by `cohort_month`, `first_funnel_id`, `first_utm_campaign`, `first_ad_id`. Contribution LTV = `customers.contribution`. |
| **Contribution margin** | `daily_summary.contribution` ÷ `net_ex_vat`. Contribution after ads = Σ contribution − Meta spend. Flag it while `estimate_cost_orders > 0` (any order priced with an estimated cost item). |
| **Refund rate** | Σ `refunds.amount` ÷ Σ `orders.gross`. First-order refund rate: `refunds` where `is_renewal=false`. |
| **Attribution** | `orders` by `utm_source / utm_campaign / utm_content / ad_id / creative_id`, and by `funnel_id`, `checkout_variant`, `experiment_arm`: orders, new customers, first-order revenue, take rate. |

Dashboards:

1. **Acquisition daily:** spend, new customers, CAC, first-order ROAS and take rate by market × funnel.
2. **Creative leaderboard:** by `utm_content` / `ad_id` → spend, new customers, CAC, first-order ROAS, 30-day LTV.
3. **Funnel / checkout test:** by `funnel_id × checkout_variant × experiment_arm` → AOV, take rate, upsell take rate.
4. **Subscription health:** renewal rate, dunning failures and recoveries, churn and cancel reasons by cohort month.
5. **Unit economics:** gross → refunds → VAT → COGS → fulfilment → shipping → fees → contribution → minus spend.

## 8. CreativeFactory feedback loop

Join keys from commerce to creative:

| Commerce field | Joins to | Notes |
|---|---|---|
| `orders.ad_id`, `adset_id`, `campaign_id` | Meta Ads `ad.id` / `adset.id` / `campaign.id` (Reportslayer Meta connector); `analytics.ad_spend_daily.ad_id` | Present only when the storefront captures them. Make the Meta URL parameters carry them: `utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_content={{ad.name}}&ad_id={{ad.id}}&adset_id={{adset.id}}`. |
| `orders.utm_content` | Meta `ad.name` = the creativefactory naming convention `RIT\|MKT\|PRODUCT\|creative_id\|angle\|hook\|format\|arm\|offer@version` (`docs/ritora-relaunch-2026-12/campaign/structure.json`) | Split on `\|`: field 4 = creative id, 5 angle, 6 hook, 7 format, 8 arm, 9 offer@version. |
| `orders.creative_id` | creativefactory creative id | Set by the storefront when it parses the ad name. |
| `orders.offer_id` + `offer_version` | the offer@version in the ad name | Proves which offer the ad sold. |
| `orders.experiment_arm`, `checkout_variant`, `funnel_id` | the arm in the ad name / funnel config | Four-arm test readout. |
| `customers.first_ad_id`, `first_creative_id`, `first_utm_content` | the same | LTV, contribution and renewal outcomes traced back to the acquiring creative. |

`fbclid` is a click id, not an ad id, so it cannot be joined to a creative on its own.

The loop:

1. Factory ships ads under the naming convention.
2. The storefront stores the touch on the order.
3. This API exposes order, LTV and renewal outcomes per `ad_id` / `utm_content`.
4. Reportslayer joins them to Meta spend.
5. Factory's buying rules read contribution ROAS (also available in SQL as `analytics.v_cohort_roas`).

## 9. Operational notes

- Aggregating endpoints (`customers`, `daily_summary`, `upsells`, `refunds`) compute in memory over the requested range,
  with a guard of 200,000 orders per request (above that, narrow the range or filter by brand). Order rows are paginated
  in SQL (keyset on `created_at, id`).
- Env: `REPORTING_PUBLIC_URL` (absolute `next_url` links; falls back to `MEDUSA_BACKEND_URL`),
  `REPORTING_ALLOW_QUERY_KEY` (default off), `REPORTING_UPSELL_WINDOW_MINUTES` (60).
- Rate limits are per process: with N server replicas, a key can make up to N × its limit.
- `/reporting/*` must stay outside the Cloudflare Access policy (only `/app*` and `/admin*` are covered today).
