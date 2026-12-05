# analytics/ (Growth stream)

SQL views over the Medusa Postgres + one contract table. Apply: `psql "$DATABASE_URL" -f 000_schema.sql -f 010_views.sql` (idempotent, creates only schema `analytics`; never touches Medusa tables). Test: `tests/run.sh` (throwaway DB with stub Medusa tables; checks cohort CAC/take rate/ROAS, payback, renewal, churn, refunds).

Source of truth stays Medusa (`dr_event_log`, `dr_subscription`). Reportslayer / dashboards / Factory only READ `analytics.v_*` (give them a read-only role on schema `analytics`); Factory's Ritora buying rules take `v_cohort_roas` + `v_cohort_renewal.renewal_proxy_30` as inputs. Nothing flows back.

`analytics.ad_spend_daily` contract: one row per (day, platform meta|tiktok, ad_id) loaded by a Growth job from the Meta/TikTok API: ids, `ad_name` (convention in creativefactory `docs/ritora-relaunch-2026-12/campaign/structure.json`: `RIT|MKT|PRODUCT|creative_id|angle|hook|format|arm|offer@version`), `page_id`, `market`, `spend` + `spend_eur` + `fx_to_eur`, funnel counts, platform-reported purchases (diagnostics only, never used for CAC).

| KPI | View / column |
|---|---|
| new-customer CAC, subscriber CAC, take rate, first-order AOV, 30/60/90 contribution ROAS, contribution after CAC, contribution LTV 90 by creative/angle/hook/format/market/arm/offer | `v_cohort_roas` (weekly cohorts; `roas_30/60/90` null until the cohort week is that old) |
| daily CAC / checkout conversion by market x arm x offer | `v_kpi_daily` |
| renewal success (1st, 2nd), 30-day renewal proxy | `v_cohort_renewal` |
| churn at 30/60/90 by cohort month, involuntary (payment failed), cancel reasons | `v_churn_cohort` |
| refunds | `v_refund_rate`, `v_refunds` |
| cash payback day (5-day steps), contribution at 90/180 | `v_cash_payback` |
| per-order contribution (COGS, pack, pick, carrier, PSP fees from `analytics.cost_assumption`; replace with actuals) | `v_order_contribution` |

Requests to Commerce (via main): (1) `Order Placed` and `Checkout Started` payloads carry `attribution` (AttributionRecord) and `experiment` (ExperimentContext) so one-time orders are attributable (subscriptions already carry them); (2) `Renewal Succeeded` carries `order_id`, `value_minor`, `items`, `renewal_index`; (3) a `Chargeback`/dispute event (not modelled yet; refunds only); (4) `Order Placed` is not emitted for renewals (else they would double count; the view guards `renewal_index > 0`). VAT: `cost_assumption.vat_rate = 0` per owner; set it when confirmed.
