# DAT Commerce: Shopify independence (platform design)

Status as of 2026-12-05. Owner directive: Shopify is removed from Ritora entirely, and no DAT Commerce brand ever needs a Shopify account. TuttiBear
(`dv1bk5-h9`) is out of scope and is not to be touched.
Companion ADR in datgummyos: `docs/decisions/ADR-2026-12-05-dat-commerce-medusa-for-dr-brands.md` (Proposed).

## 0. Audit numbers (2026-12-05, read-only)

### DS-OS (`aovgokbqlhuzkwoeppiu`, schema `public`)

| Fact | Value |
|---|---|
| Ritora (`bjfgfa-xk`) rows in `channel_orders` | **0** (no Ritora order has ever reached Supply) |
| `channel_sku_map` rows for `bjfgfa-xk` | 0 |
| `sales_channels` row for Ritora | none |
| `group_brands.ritora` | `onboarding`, seller NULL, created 2026-11-21 |
| `warehouse_skus` with `brand_key = 'ritora'` | 0 |
| PIM products, ritora | 1 (`Ritora Relax`). Metabolism is missing |
| Subscription or customer mirror for Ritora | none, in any DS-OS table or the DAT Affiliates project |
| TuttiBear D2C `dv1bk5-h9` (for scale only) | 1,179 orders, 801 in the last 90 days, 723 distinct emails, 208 renewals |
| TuttiBear B2B `20cz2d-bf` | 136 orders |

### Shopify Admin for `bjfgfa-xk`

The Shopify connector is signed out here, so the queries in §6.1 must be run by the owner or main.

- No repository records any Ritora order count, customer count or Appstle subscriber count.
- The only evidence is the "one €17.49 test order" items in creativefactory `docs/ritora-launch-2026-11-23/{AUDIT,LAUNCH_CHECKLIST}.md`.
- The owner states there is practically nothing to migrate beyond the Meta pixel, Klaviyo and product information.

## 1. Target architecture

Medusa v2 is the only commerce system of record for DR brands. It is brand-scoped by sales channel and runs on its own VPS. It owns carts,
checkout, orders, customers, subscriptions, payments and refunds, and has no Shopify in any path. Seen from DS-OS it is a **channel** (the role
Shopify plays for TuttiBear), not a DS-OS app.

| Connects to | Owner (datgummyos doctrine) | Interface | Exists today | To build |
|---|---|---|---|---|
| **Supply**: fulfilment orders, stock and reservations, warehouse, carrier, tracking | Supply (doctrine 7) | Medusa → Supply: **push**, signed `POST /api/channel/ingest/dat-commerce`, body `dat.fulfilment_order.v1`. Supply → Medusa: **push**, signed `POST /hooks/supply/shipments` (`ShipmentNotice`) | Medusa: outbox, adapter, contract, shipment hook (this repo). Supply: `supply_ingest_channel_order`, reservations, dispatch, `supply_confirm_dispatch(p_tracking_number)` | Supply: one migration (§2) + the ingest route + a dispatch notifier. Data: `sales_channels` row, Ritora `warehouse_skus`, `channel_sku_map` rows, stock authority note |
| **PIM**: product, SKU and spec identity | PIM (doctrine 5) | **pull**: a Medusa sync script reads PIM (`pim_products` with `brand_key = <brand>` → `warehouse_skus.sku`) and upserts Medusa products and variants (`sku` = warehouse SKU, `metadata.pim_product_id`). One-way | `pim_products.brand_key`; Ritora Relax row; seed-ritora (hand-written products) | PIM rows for Metabolism (and Routine = both SKUs). Sync script `scripts/sync-pim.ts` (read-only PIM API key) |
| **Finance**: order and payment money, seller entity, fees, refunds | Finance (ADR-2026-10-08 money record, Proposed) | **push**: signed money event per paid / refunded order keyed on `external_id`, attached by Finance to the `channel_orders` row by FK. Fees and payouts are **pulled** by Finance from Stripe / PayPal / Airwallex reports | Medusa stamps `payment_provider`, reference, `seller_entity`, `total_minor`, `tax_included_minor` on `order.metadata.dr`. No Finance money table is built | Finance: the P2 money table and its ingest. Medusa: a `money` subscriber (Order Placed / Renewal Succeeded / Order Refunded) on the same outbox pattern. Not blocking launch |
| **OS dashboards** | OS reads only (doctrine 3) | **pull**: `channel_orders` (ops), Finance (money), DAT Commerce analytics views (read-only Postgres role on Medusa's DB) | `dr_event_log`; Growth stream `analytics/**` | A read-only role + the OS panel. Not blocking launch |
| **Tracking**: Meta CAPI, GA4, Klaviyo, owned attribution | Commerce repo (server events); datsites (browser pixel) | **push** from Medusa subscribers on `dr.lifecycle` (shared `event_id` with the browser pixel for dedup); attribution record carried on every order and renewal | `meta-capi.ts`, `klaviyo.ts`, `analytics-event-log.ts`, `contracts/attribution.ts` | GA4 Measurement Protocol subscriber. Per-brand keys through the brand registry (§4). datsites native Pixel / GA4 / Klaviyo events (tracking stream) |

### Supply integration: the answer

- **Medusa cannot use the existing mirror with no schema change.**
  - `supply_ingest_channel_order` hardcodes `channel = 'shopify'`.
  - `channel_orders_channel_check` / `channel_sku_map_channel_check` admit only `shopify` and `amazon`.
  - `sales_channels.kind` has no value for Medusa.
  - The reservation and pack functions resolve lines by `shopify_variant_id`.
- **Direct DB writes from Medusa are rejected.** Supply is the only writer (doctrine 2).

The minimal path to ship within days has three steps.

1. **Today (done, this repo):** run with `FULFILMENT_TARGET=none`. Every paid order is written to `dr_fulfilment_outbox` as `held`, so nothing
   is lost and nothing is sent. Test orders and unreleased controlled_test orders never enter the outbox (`isFulfilmentExcluded`).
2. **Supply PR (1–2 days), one migration with a schema pack:**
   - admit `dat_commerce` in the three CHECKs;
   - add a `p_channel` parameter to `supply_ingest_channel_order` (default `'shopify'`);
   - resolve `external_sku` for `dat_commerce` lines in the reservation sync, the channel pack, availability and trace;
   - extend the own-order-exclusion guard to `dat_commerce`;
   - add the route `apps/supply/app/api/channel/ingest/dat-commerce/route.ts`, which:
     - verifies the HMAC (`SUPPLY_INGEST_SECRET_<secret_code>`);
     - resolves `sales_channels` by `external_ref = store_domain`;
     - maps the payload to `NormalisedOrder` (lines: `shopify_variant_id` NULL, `shopify_sku` = sku, `supply_packable` true,
       `requires_shipping` true; `shopify_updated_at` = `updated_at`);
     - calls `ingestChannelOrder`;
     - stores no money;
     - returns `{ channel_order_id, created }`.
   - Data, founder-approved:
     - `sales_channels.ritora_dat_commerce` (kind `dat_commerce`, `external_ref = 'dat-commerce:ritora'`, `secret_code = 'RITORA_DAT_COMMERCE'`);
     - `warehouse_skus` `RIT-RELAX-POUCH-30` and `RIT-METAB-POUCH-30`;
     - `channel_sku_map` (`external_sku` = same, `units_per_line = 1`);
     - Ritora's stock authority note.
3. **Flip:** set `FULFILMENT_TARGET_RITORA=supply` plus `SUPPLY_INGEST_URL` / `SUPPLY_INGEST_SECRET`.
   - The 1-minute job sends every `held` row in order. Supply is idempotent on `external_id`, so a re-send is safe.
   - Supply answers `422` for an unmapped SKU. The row goes `dead`, an operator fixes the map, then runs `requeue(external_id)`.

Interim fallback if the Supply PR slips and orders must ship: export the `held` outbox rows to the warehouse as a picking list. Do not
hand-key them into any Shopify store.

## 2. The Supply ingest contract (exact)

`contracts/fulfilment.ts`, schema `dat.fulfilment_order.v1`.

- **Request:** `POST {SUPPLY_INGEST_URL}` with `content-type: application/json` and these headers:
  - `idempotency-key: medusa:<order_id>`;
  - `x-dat-timestamp: <unix seconds>`;
  - `x-dat-signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>`;
  - `x-dat-source: dat-commerce`.

  Supply rejects a timestamp more than 300 s off.
- **Body fields:**
  - identity: `schema`, `external_id`, `brand`, `channel_key`, `store_domain`, `display_id`;
  - timing and status: `placed_at`, `updated_at` (ordering key), `cancelled_at`;
  - subscription: `is_renewal`, `renewal_index`, `subscription_id`;
  - customer: `market`, `currency`, `email`, `customer_id`;
  - `shipping_address{first_name,last_name,address_1,address_2?,city,postal_code,province?,country_code,phone?}`;
  - `lines[{external_line_id, sku, title?, qty, unit_minor, is_gift}]`;
  - money (Supply drops all of it): `shipping_minor`, `discount_minor`, `total_minor`, `tax_included_minor`,
    `payment{provider, reference, seller_entity?}`;
  - `tags`.
- **Responses:**

  | Status | Meaning | Medusa outbox action |
  |---|---|---|
  | 200 / 201 | `{channel_order_id, created}` | `sent` |
  | 409 | already stored | `sent` |
  | 400 / 404 / 410 / 422 | permanent | `dead` (operator) |
  | 401 / 403 / 408 / 429 / 5xx / network | transient | `pending`, backoff 1m·2ⁿ up to 6 h; `dead` after 12 attempts (about a day) |

- **Tracking back:** `POST {MEDUSA}/hooks/supply/shipments`, same signature with `SUPPLY_CALLBACK_SECRET`. Body:
  `{external_id, shipment_id, status: shipped|delivered|cancelled, carrier?, tracking_numbers[], tracking_url?, shipped_at?, lines?}`.
  - Idempotent per `shipment_id`, and the status never regresses.
  - The first shipment emits `Order Fulfilled` once (Klaviyo shipping email, analytics).

## 3. Existing Ritora Shopify customers, subscriptions and orders

- **Subscriptions:** do not migrate them.
  - Shopify Payments / Appstle card vaults are not portable to our Stripe or PayPal: Shopify Payments has no card export. A migration needs
    Shopify's PCI-compliant export request to a receiving processor (weeks, Plus-only in practice), or every subscriber re-entering a card.
  - Given the near-zero base, the decision is: let any active contract run to its next cancellation; offer re-subscription on ritora.shop
    (Medusa) by Klaviyo email; then cancel in Appstle. If the §6 queries show **0 active contracts**, there is nothing to wait for.
- **Email:**
  1. Export Shopify customers with `emailMarketingConsent.marketingState = SUBSCRIBED` (§6.1, Q4).
  2. Import them into the Ritora Klaviyo account with consent and its timestamp preserved (source `shopify-export-2026-12`). Never upgrade
     consent.
  3. Disconnect Klaviyo's Shopify integration after the import, so no further Shopify events flow.
- **Historical orders:** read-only archive. A JSONL bulk export (Q2) is stored in the private archive bucket and kept for statutory retention.
  Never imported into Medusa (no duplicate truth) and never into Supply.
- **When the store can be closed:** once the §6 checklist is green. If no real-money order exists, that is right after the exports. Otherwise
  keep the store paused for 120 days after the last real charge (the card dispute window), then close.

## 4. Multi-brand: a brand is configuration

A brand is a Medusa sales channel + publishable key + offer set + payment routing + seller entity + Klaviyo account + pixel / GA4 + fulfilment
target (Supply sales channel). The registry lives in `src/lib/brand.ts`:
- built-in defaults + `DR_BRAND_REGISTRY_FILE` + `DR_BRAND_REGISTRY_JSON`;
- validated at boot;
- secrets only by `*_env` name;
- `FULFILMENT_TARGET[_<BRAND>]` overrides.

| Item | Config today | Still code (to change) |
|---|---|---|
| Sales channel name, display prefix / offset, markets / VAT env, storefront origin | registry ✓ | `seed-ritora.ts` seeds one brand: generalise it to `seed/brand.ts <key>` reading the registry |
| Publishable key | created by the seed; registry names the env var ✓ | Resolve the brand **from the publishable key's sales channel** in `/store/dr/*` (today `DEFAULT_BRAND` in `checkout.ts`, `subscriptions.ts`). Commerce stream |
| Offer set | `dr_offer` records carry `brand`; registry lists `offer_ids` ✓ | `contracts/offer.ts` `BrandKey = 'ritora'`, `contracts/events.ts` `brand: 'ritora'`, `emitLifecycle` hardcodes `'ritora'`; `store-api.ts` `Address.country_code: 'es' \| 'fr'` → `string`. Contract change via coordinator |
| Payment routing | `DR_PAYMENT_PROVIDER_ORDER`, funnels (provider order and entity per market) | One Stripe / PayPal account per process. A brand with its own merchant account needs per-brand provider ids (`stripe_<brand>`) in `medusa-config.ts` |
| Seller entity | registry `payments.seller_entity` + `DR_PAYMENT_ENTITY_*` ✓ (`brandSellerEntity`, allows `pt\|uk\|hk`) | `entities.ts sellerEntity()` admits only `uk\|hk`. datgummyos doctrine says PT is the default seller. Owner decision F-1, then unify on `brandSellerEntity` |
| Klaviyo account | registry `klaviyo.private_key_env`, `public_key`, `list_id` ✓ | `subscribers/klaviyo.ts` reads the global `KLAVIYO_PRIVATE_KEY`: read it via `getBrand(e.brand)` |
| Pixel / CAPI / GA4 | registry `tracking.*` ✓ | `meta-capi.ts` reads the global `META_PIXEL_ID` / `META_CAPI_TOKEN` and hardcodes `https://ritora.shop` and `EUR`; GA4 MP not built |
| Fulfilment target | registry ✓ (`supply\|none`) | none |
| Product images | ✓ `src/lib/product-images.ts`: brand host `https://ritora.shop/ritora/products/` or `DR_PRODUCT_IMAGE_BASE` (R2); `seed:images` replaces legacy CDN URLs | datsites must publish `public/ritora/products/{relax,metabolism}_{1,5}.png` (`scripts/rehost-product-images.ts <dir>` fetches them) |

Onboarding a new brand once the "still code" column is done:
1. Add a registry entry.
2. Run `seed/brand.ts <key>`.
3. Add PIM products and SKUs.
4. Add Supply `sales_channels` + `channel_sku_map` rows.
5. Add Klaviyo / Meta secrets under the names in the entry.
6. Set up the datsites storefront site.

No Shopify, and no code change.

## 5. Remaining Shopify dependencies

These are all in datsites unless noted. The datsites side belongs to the tracking / datsites-cleanup stream.

| # | Dependency | Used by | Replacement | Effort | Blocks launch? |
|---|---|---|---|---|---|
| 1 | Checkout handoff `cartCreate` (`/_commerce/ritora/checkout`, `lib/commerce/shopify/ritora-checkout.ts`, `checkout.ritora.shop`, `checkout-permalink.ts`) | buy buttons, PDP, offer and landing pages | datsites medusa checkout (`/api/dr/checkout/*` → `/store/dr/*`) | S (built, flagged) | **yes** |
| 2 | Selling-plan lookup (`/_commerce/ritora/plans`, `ritora-plans.ts`, `products.ts` `shopify.variantId / sellingPlanCode`) | buy-box subscription toggle | `GET /store/dr/offers/:id` (versioned offers) | S | **yes** |
| 3 | Store-domain fallback `'dv1bk5-h9.myshopify.com'` (TuttiBear!) in `DrLandingPage.astro:74`, `DrOfferPage.astro:120`, `RitoraQuizPage.astro:56` | Storefront config on DR pages | Remove; Medusa publishable key | XS | **yes** (risk: Ritora traffic into TuttiBear's store) |
| 4 | Newsletter double write: Klaviyo + Shopify customer (`lib/commerce/ritora/email-capture.ts`, `/_commerce/ritora/subscribe`) | pop-up, back-in-stock | Klaviyo only (+ Medusa customer at checkout) | XS | no |
| 5 | Cart events and Storefront attribution (`tracking/boot.ts`, `attribution.ts` `cartAttributesUpdate`, `cart-events`; `PUBLIC_RITORA_META_STOREFRONT_IC`) | Meta / GA4 AddToCart / InitiateCheckout | Native events from the Medusa checkout state machine; attribution on the session (`contracts/attribution.ts`) | M | yes for paid acquisition (CAPI Purchase comes from Medusa) |
| 6 | Shopify Facebook & Instagram channel Purchase | Meta Purchase today | Medusa CAPI (`meta-capi.ts`) + browser pixel with a shared `event_id` | S | yes for paid acquisition |
| 7 | Appstle subscriptions + portal (`lib/account-v2/providers/appstle.ts`, `shopify-admin.ts`, `shopify-customer-auth.ts` when served on ritora.shop) | existing subscribers | `dr_subscription` + member portal (`/store/dr/subscriptions/*`) | done (Medusa) / S datsites | no (legacy base ≈ 0) |
| 8 | Product images on `cdn.shopify.com/s/files/1/0836/5948/9496/files/*`: dat-commerce seed (fixed on this branch: brand-hosted base); datsites `media/{pack,ingredient,advertorial,review-avatar}-images.ts`, `asset-slots.ts`, `preview/photos.ts`, `RitoraComparisonRows`, `DrOfferPage` | PDP, ads landers, Medusa product thumbnails | Rehost under `https://ritora.shop/ritora/products/` (datsites `public/ritora/products/`) or the R2 bucket. dat-commerce seed reads `DR_PRODUCT_IMAGE_BASE` and swaps existing CDN URLs | S | **yes** (they die when the store is deactivated) |
| 9 | Shopify Payments / Appstle billing | legacy charges | Stripe / PayPal / Airwallex in Medusa | done | no |
| 10 | Supply Shopify mirror (`apps/supply/lib/channel/shopify.ts`, webhook, `cron/shopify-sync`) | TuttiBear only (Ritora has 0 rows) | Supply `dat_commerce` ingest (§2) | M (Supply PR) | yes for shipping real orders (until then: `held`) |
| 11 | dat-commerce Shopify `orderCreate` bridge | none | **deleted** (this branch) | done | no |
| 12 | Domain `checkout.ritora.shop` CNAME → Shopify; Shopify primary domain `ritora.shop` | Shopify checkout host | Remove the DNS record after deactivation; ritora.shop stays on the Worker | XS | no |
| 13 | Reviews (Judge.me is TuttiBear's) | none found for Ritora | none needed (no invented reviews) | none | no |

## 6. Shopify deactivation checklist (Ritora `bjfgfa-xk` only; never `dv1bk5-h9`)

Every step is read-only until step 4. The connector is signed out here, so the owner or main runs these in the Shopify Admin GraphQL API
(`2025-10`). Use a custom app on `bjfgfa-xk` with read scopes only: `read_orders` + `read_all_orders`, `read_customers`, `read_products`,
`read_gift_cards`, `read_shopify_payments_disputes`, `read_shopify_payments_payouts`, `read_own_subscription_contracts`. Do it in GraphiQL, or
with `shopify app` / curl and `X-Shopify-Access-Token`.

### 6.1 Verify, then export (read-only)

**Q1. Store identity and counts.** Confirm the store is Ritora before anything else.

```graphql
{ shop { name myshopifyDomain primaryDomain { host } plan { displayName } currencyCode }
  ordersCount(limit: null) { count } customersCount(limit: null) { count } productsCount(limit: null) { count }
  open: ordersCount(query: "status:open", limit: null) { count }
  unfulfilled: ordersCount(query: "fulfillment_status:unshipped OR fulfillment_status:partial", limit: null) { count }
  pendingPay: ordersCount(query: "financial_status:pending OR financial_status:authorized OR financial_status:partially_paid", limit: null) { count }
  refundable: ordersCount(query: "financial_status:paid OR financial_status:partially_refunded", limit: null) { count }
  test: ordersCount(query: "test:true", limit: null) { count } }
```

**Q2. Order archive** (bulk JSONL, including test orders).

```graphql
mutation { bulkOperationRunQuery(query: """
{ orders(query: "status:any") { edges { node {
  id name createdAt processedAt cancelledAt test displayFinancialStatus displayFulfillmentStatus email
  currentTotalPriceSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount } }
  customer { id email } shippingAddress { countryCodeV2 zip city }
  lineItems { edges { node { sku title quantity originalUnitPriceSet { shopMoney { amount } } sellingPlan { name } } } }
  transactions { kind status gateway amountSet { shopMoney { amount } } processedAt }
  refunds { id createdAt totalRefundedSet { shopMoney { amount } } }
  fulfillments { status trackingInfo { number company } } } } } }""") { bulkOperation { id status } userErrors { message } } }
```

Then poll `{ currentBulkOperation { status url objectCount } }` and download `url`.

**Q3. Products and images.** This is the source for PIM / Medusa content and for rehosting the images.

```graphql
mutation { bulkOperationRunQuery(query: """
{ products { edges { node { id handle title status descriptionHtml productType vendor tags
  media { edges { node { ... on MediaImage { image { url altText } } } } }
  variants { edges { node { id sku barcode title price compareAtPrice inventoryQuantity } } }
  metafields { edges { node { namespace key type value } } }
  sellingPlanGroups(first: 10) { edges { node { name appId sellingPlans(first: 10) { edges { node { name billingPolicy { ... on SellingPlanRecurringBillingPolicy { interval intervalCount } } } } } } } } } } } }""") { bulkOperation { id } userErrors { message } } }
```

**Q4. Customers and marketing consent** (for the Klaviyo import).

```graphql
mutation { bulkOperationRunQuery(query: """
{ customers { edges { node { id email firstName lastName createdAt numberOfOrders amountSpent { amount currencyCode }
  defaultAddress { countryCodeV2 } tags
  defaultEmailAddress { marketingState marketingOptInLevel marketingUpdatedAt } } } } }""") { bulkOperation { id } userErrors { message } } }
```

**Q5. Subscriptions.** Contracts are app-scoped: a custom app sees none of Appstle's. Use both of these:
- Appstle admin → Subscriptions → **Export** (CSV of every contract with its status), or Appstle API
  `GET https://subscription-admin.appstle.com/api/external/v2/subscription-contract-details?status=active` with the Appstle API key;
- Shopify Admin → Customers → filter "Subscription status: active". Separately, a Shopify-native subscriptions app, if one was ever installed,
  shows its own contracts.

Required: **0 active / paused contracts** (or every one cancelled after the §3 re-subscribe email).

**Q6. Payments obligations** (Shopify Payments).

```graphql
{ shopifyPaymentsAccount { balance { amount currencyCode }
  disputes(first: 50) { nodes { id status reasonDetails { reason } amount { amount currencyCode } initiatedAt evidenceDueBy order { name } } }
  payouts(first: 10, reverse: true) { nodes { id status issuedAt net { amount currencyCode } } } } }
```

Required:
- no dispute in `NEEDS_RESPONSE` or `UNDER_REVIEW`;
- the balance is paid out;
- the last payout is `PAID`;
- no `pending` refund (Q1 `pendingPay` and the Q2 `transactions` with status `PENDING`).

**Q7. Gift cards, store credit, discounts.**

```graphql
{ giftCardsCount(query: "status:enabled", limit: null) { count }
  giftCards(first: 100, query: "status:enabled balance_status:partial OR status:enabled balance_status:full") { nodes { id lastCharacters balance { amount currencyCode } expiresOn } }
  discountNodesCount(query: "status:active", limit: null) { count } }
```

Required: no outstanding gift-card balance, or each one refunded or honoured in Medusa by an owner decision.

**Q8. Draft orders and abandoned checkouts** (archive only).

```graphql
{ draftOrdersCount: draftOrders(first: 1, query: "status:open") { nodes { id } } abandonedCheckoutsCount(limit: null) { count } }
```

**Q9. Apps and billing.** There is no Admin API to list other apps' charges, so check in Admin:
- Settings → Apps and sales channels: list every app (Appstle, Facebook & Instagram, Klaviyo, Judge.me if any);
- Settings → Billing → Subscriptions: every app subscription and its next charge date. Appstle's plan must be cancelled after its contracts end,
  then uninstalled.

### 6.2 Archive

1. Store the JSONL from Q2, Q3 and Q4, the Appstle CSV (Q5) and the Q6 / Q7 answers in a private bucket under
   `ritora/shopify-archive/2026-12/`. Record the sha256 of each file in the archive README. This holds customer PII: never commit it and never
   attach it to a ticket.
2. Shopify Admin → Settings → **Data export / Analytics**: download the monthly sales and payouts reports for the bookkeeper.
3. **Images:** download every `cdn.shopify.com/s/files/1/0836/5948/9496/files/*` URL used in datsites and in this repo's seed (§5, item 8).
   Commit them to datsites `public/ritora/products/` (or upload them to R2). Repoint datsites media files, then set dat-commerce
   `DR_PRODUCT_IMAGE_BASE` and run `npm run seed:images`, which also replaces existing CDN URLs. **Verify** that no `cdn.shopify.com` URL is
   left in either repo **before** step 4: `grep -rn cdn.shopify.com`.

### 6.3 Cut traffic over

1. datsites Ritora: every buy path goes to the Medusa checkout. The `/_commerce/ritora/{checkout,plans,subscribe}` Shopify legs are removed.
   This is the tracking / datsites stream.
2. Klaviyo: import the consented profiles (§3), then disconnect the Shopify integration in the Ritora Klaviyo account.
3. Meta: confirm Purchase arrives from Medusa CAPI + pixel. Then disconnect the Shopify Facebook & Instagram channel, so there is no second
   Purchase. The pixel (1065250319377601) belongs to the Meta business, not to Shopify, and stays.
4. Remove the `checkout.ritora.shop` CNAME, and remove `ritora.shop` as a Shopify domain (Shopify Admin → Settings → Domains).
5. Store password page on, so no new Shopify orders can be placed.

### 6.4 Deactivate

1. Cancel and uninstall Appstle (after Q5 = 0 active), then any other paid apps (Q9).
2. If Q1 shows any real-money order: keep the store on the **Pause and build** plan until 120 days after the last real charge (the dispute
   window) and re-run Q6 at the end. If there are none: go straight to step 3.
3. Settings → Plan → **Deactivate store**. Shopify keeps the data for reactivation, but the archive (§6.2) is the record.
4. Record the deactivation (date, Q1 counts, archive hashes) in datgummyos register L03 or L-Ritora, and close the Shopify item in the ADR.

## 7. What this branch implements (dat-commerce `stream/platform`)

- The Shopify bridge is deleted: `src/lib/shopify-bridge.ts`, its subscriber, every `SHOPIFY_*` env var, and the Shopify wording in contracts
  and docs.
- `contracts/fulfilment.ts`: `dat.fulfilment_order.v1` + `ShipmentNotice`.
- `src/modules/dr_fulfilment`: table `dr_fulfilment_outbox` (statuses `pending|held|sent|dead`, unique `external_id`).
- `src/lib/fulfilment/`:
  - order builder;
  - HMAC signature;
  - adapters (`supply`, `none`, chosen by `FULFILMENT_TARGET[_<BRAND>]=supply|none`, default `none`);
  - outbox (enqueue, dispatch, drain, requeue, backoff);
  - Medusa store;
  - the `isFulfilmentExcluded` guard for test and controlled_test orders.
- `src/subscribers/fulfilment.ts` and `src/jobs/retry-fulfilment-outbox.ts` (every minute).
- `src/api/hooks/supply/shipments`: Supply tracking callback (raw-body HMAC, idempotent, emits `Order Fulfilled` once).
- `src/lib/brand.ts`: the brand registry (§4).
- `src/lib/product-images.ts` + `scripts/rehost-product-images.ts`: pack images off the Shopify CDN.
- Tests: `src/lib/__tests__/{brand,fulfilment}.unit.spec.ts`; the integration suite asserts the outbox instead of the bridge.
