# DAT Commerce — architecture and execution plan (Ritora pilot)

Owner decision 2026-12-05: Medusa v2 on a dedicated VPS becomes the shared
commerce backend for group consumer / DR brands. Ritora is the first brand.
Owner decision (later 2026-12-05): Shopify is removed from Ritora entirely and no DAT Commerce brand uses it.
TuttiBear keeps its own Shopify store, untouched and out of scope. See `docs/PLATFORM_SHOPIFY_INDEPENDENCE.md`.

The locked Ritora commerce model (tiers, prices, cadence, shipping, gifts, add-ons, post-purchase, reservation,
retention, customer-facing names) is in `docs/RITORA-COMMERCE.md`.

## Systems

| Layer | System | Owns |
|---|---|---|
| Storefront, PDPs, funnels, checkout UI | `datsites` (Astro, Cloudflare Worker `datsites-dr`, ritora.shop) | Presentation, copy, tracking capture, BFF `/api/dr/*` → Medusa |
| Commerce engine | `dat-commerce` (Medusa v2, VPS: PostgreSQL, Redis, server + worker) | Carts, orders, customers, versioned offers + prices, promotions, subscriptions (custom module `dr_subscription`), payment sessions, lifecycle events, attribution storage |
| Payments | Stripe (cards, Apple Pay, Google Pay, Link) + PayPal, via Medusa payment providers; orchestration (Primer) evaluated, not built | Vaults/tokens (never us), charges, refunds |
| Fulfilment | Medusa `dr_fulfilment_outbox` → DAT Supply ingest (`FULFILMENT_TARGET=supply\|none`), paid orders only | Supply `channel_orders` (channel `dat_commerce`) → stock, reservations, Portugal warehouse, carrier; tracking back to Medusa |
| Product / stock / cost truth | `datgummyos` PIM, Supply, Finance | Product master, stock ledger, COGS. Medusa → Supply `channel_orders` directly |
| Retention / analytics | Klaviyo (server-side events from Medusa), Meta CAPI (server-side), SQL cohort views on Medusa Postgres + ad-spend table | Flows, attribution, cohort economics. Reportslayer = consumer, not source of truth |
| Creative / acquisition | `creativefactory` | Research, offers economics, ads, campaign structure |

## Shared interfaces (`contracts/`) — change only via the coordinator

- `offer.ts` + `provisional-offers.json` — versioned offers; acquisition vs renewal blocks; cadence ≥ supply (validated).
- `store-api.ts` — `/store/dr/*` routes Medusa exposes; the ONLY way the storefront/checkout touch money. Both checkout presentations use the same calls.
- `subscription.ts` — subscription entity, portal commands, dunning constants.
- `events.ts` — lifecycle events (Klaviyo, CAPI, warehouse); `event_id` shared with the pixel for dedup.
- `attribution.ts` — attribution record + four-arm experiment context, carried to every renewal.
- `fulfilment.ts` — paid order → DAT Supply ingest payload (`external_id = medusa:<order_id>`) + Supply → Medusa shipment notice.

`datsites` vendors a copy at `src/direct-response/medusa/contracts/` (checkout stream keeps it in sync; CI diff check).

## What already exists and is reused (audit 2026-12-05)

- datsites checkout UI + state machine + `/api/dr/checkout/{quote,submit,confirm}` JSON contracts → kept; internals call Medusa (new `medusa_checkout` adapter).
- datsites Stripe/PayPal providers, cadence guard, subscription service, portal commands, post-purchase engine (840 passing tests) → logic ported into Medusa modules or reused as the BFF; no second payment system of record.
- (Removed 2026-12-05: the Shopify `orderCreate` bridge. Fulfilment goes to Supply directly.)
- datgummyos Supply channel mirror, stock ledger, warehouse → unchanged; Medusa orders arrive through it.
- Not built: Payload/any CMS, PIM/OS replacement, full Shopify migration, own vault/processor, new analytics platform.

## Streams and exclusive ownership

| # | Stream | Repo / paths owned |
|---|---|---|
| 1 | Infrastructure | dat-commerce `deploy/**`, `Dockerfile`, `docker-compose*.yml`, `.github/workflows/**`, `scripts/ops/**` |
| 2 | Commerce | dat-commerce `package.json`, `medusa-config.ts`, `src/**` (except `src/subscribers/klaviyo/**`), `seed/**` |
| 3 | Storefront & brand | datsites `src/sites/dr-lab/**` (except `commerce/checkout/**`, `commerce/member/**`), `src/components/direct-response/**` (except `upsell/**`), `src/pages/[drLocale]/**`, `src/styles/*ritora*`, `src/direct-response/config/{brand.ritora,storefront,products}.ts`, `docs/direct-response/brand/**` |
| 4 | Checkout | datsites `src/sites/dr-lab/commerce/checkout/**`, `src/pages/checkout/**`, `src/direct-response/{checkout,payments,offers,medusa}/**`, `config/offers.ts`, checkout handlers in `server/api.ts`, `src/sites/dr-lab/commerce/checkout-target.ts` |
| 5 | Retention | datsites `src/sites/dr-lab/commerce/member/**`, `src/direct-response/{portal,lifecycle,post-purchase}/**`, `src/components/direct-response/upsell/**`, `server/account-api.ts`; dat-commerce `src/subscribers/klaviyo/**`; Klaviyo drafts |
| 6 | Growth | creativefactory `docs/ritora-relaunch-2026-12/**` + Factory Ritora config; dat-commerce `analytics/**`; proposes offer changes to `contracts/provisional-offers.json` via the coordinator |

A stream that needs a change outside its paths asks the coordinator.

## Milestones

1. **M1 staging (24–48 h):** Medusa + worker on the VPS (`commerce-staging`), Ritora channel/regions/products/offers seeded, Stripe + PayPal sandbox, DR store API live; datsites preview routes (`/checkout/medusa/...`, new PDPs) on dr-lab preview against staging; test orders through both checkouts incl. subscription + renewal job + fulfilment outbox (target none → held).
2. **M2 payment & order validation:** owner activates live Stripe/PayPal (entity decision F-1); real-card test orders + refunds; Supply ingest live (`FULFILMENT_TARGET_RITORA=supply`); Supply sees the orders; Meta Purchase via CAPI verified.
3. **M3 controlled acquisition:** owner-approved budget; four-arm test; cohort dashboard.
