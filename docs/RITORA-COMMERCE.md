# Ritora — locked commerce model (Medusa, 2026-12-06)

This is what Medusa sells and charges today. Source of truth: `contracts/provisional-offers.json` (seeded into
`dr_offer` by `npm run seed`), `contracts/subscription-requests.ts` (retention defaults) and `contracts/naming.ts`
(customer-facing names). Prices are EUR minor units, VAT-inclusive. Changing a price or term = a NEW offer version;
a published version is never edited in place, and every order / subscription snapshots `offer_id@version`.

## Offers and versions

Formula 2 versions are served by default. The Formula 1 versions are seeded too and are served only when Formula 2 is
switched off (see **Formula 1 / Formula 2** below).

| Offer | Served (Formula 2) | Formula 1 version | Sold as | Notes |
|---|---|---|---|---|
| `ritora-relax` | **7** (v6 superseded) | 5 | [01] Vesper, complementary pack ladder | v6 terms, complementary packs (below) |
| `ritora-metabolism` | **7** (v6 superseded) | 5 | [02] Baseline, complementary pack ladder | same as relax |
| `ritora-routine` | **6** | 4 | The Two-Sided Day (both products) | no complement add-on, no post-purchase |
| `ritora-pp-metabolism` | **2** | 1 | one-click step after a Vesper order | `presentation: post_purchase` |
| `ritora-pp-relax` | **2** | 1 | one-click step after a Baseline order | `presentation: post_purchase` |

Each Formula 2 version has exactly the terms of its Formula 1 version. Only the pouch SKUs (`…-F2`) and
`formula_generation: 2` differ, which a unit test asserts. Older versions stay in the database (not retired), so orders
and subscriptions sold on them keep their terms. In `contracts/provisional-offers.json`, `offers` holds the served
versions (the storefront reads only these) and `formula1_offers` holds the Formula 1 versions (seeded as well).

## Complementary packs (offers v7, owner 2026-12-06: "change the composition, not the pricing")

`ritora-relax@7` and `ritora-metabolism@7` are v6 with one change: each tier's pack holds pouches of the other protocol.
Every price, the default tier, the 28-day cadence, free shipping, the gift, the add-ons and the post-purchase list are
v6's (a unit test asserts it). The composition is the same in `one_time`, the subscription first order and the renewal,
so renewals ship the composition that was sold.

| Tier | Vesper (`ritora-relax@7`) | Baseline (`ritora-metabolism@7`) |
|---|---|---|
| `1x` | 1 Vesper | 1 Baseline |
| `2+1` | 2 Vesper + 1 Baseline | 2 Baseline + 1 Vesper |
| `3+2` | 3 Vesper + 2 Baseline | 3 Baseline + 2 Vesper |

- **Versions:** v7 is served. v6 (single-product packs) is in `superseded_offers` and is seeded, so orders and subscriptions
  sold on v6 keep resolving to it. Their records keep the single-product pack.
- **Switch:** a v7 pack sells both products, so it is served only while both are switched to Formula 2 (the default).
  With one product switched off, that product's offers fall back to Formula 1 v5, and the other product falls back to its
  v6 single-product pack.
- **Lines:** each pack line is split per SKU at cent-exact unit prices (2+1 Vesper one-time 74.99 = 2 × 25.00 Vesper +
  1 × 24.99 Baseline). The titles are "Ritora [01] Vesper" and "Ritora [02] Baseline", never a formula label. This applies
  to quote lines, order lines, the order summary, next-payment items, subscription lines, fulfilment lines (one per SKU)
  and the reservation (each SKU × qty).
- **Supply days:** the validator and the `change_cadence` command read a pack's supply as its longest-lasting SKU
  (2 Vesper + 1 Baseline = 60 days, not 30). Nothing changes for single-SKU packs or the routine. `supply_days` stays
  30 / 90 / 150.
- **Portal requests on a v7 subscription keep the composition:** `change_quantity` 5 on a Vesper 2+1 renews 3 Vesper +
  2 Baseline, and `swap_product` turns 2 Vesper + 1 Baseline into 2 Baseline + 1 Vesper. Each is priced from the published
  bundle with exactly those items. A v6 single-product subscription stays single-product.

## Tiers and prices (relax / metabolism, v4 = v5 = v6 = v7)

| Tier | Pouches | One-time | Subscription first order | Each renewal | Default |
|---|---|---|---|---|---|
| `1x` | 1 | 39.99 | 32.99 | 37.99 | |
| `2+1` (Buy 2, get 1 free) | 3 | 74.99 | 49.99 | 69.99 | yes |
| `3+2` (Buy 3, get 2 free) | 5 | 109.99 | 67.99 | 99.99 | |

Routine (one pouch of each product per unit): 1x 69.99 / 54.99 first; 2+1 134.99 / 89.99 first; 3+2 199.99 / 119.99 first
(see the JSON for renewal prices).

- **Cadence:** every new subscription renews every **28 days**, for every tier, with the same quantity as the pack bought
  (3 and 5 pouches use the owner's `multi_user` override). The cadence is snapshotted on the subscription. Adding or
  removing an add-on, swapping product or changing quantity never changes it. Only `change_cadence` (the
  `change_frequency` request: 28 / 42 / 56 days) does. Existing records keep the cadence they were sold with (e.g. 30).
- **Shipping:** always free: every tier, one-time and subscription, first order, renewals, and post-purchase orders.
- **Gift:** `guide-routine` (digital guide, "The 90-Day Handover Protocol"), first order only, tiers 2+1 and 3+2.
  It appears as a €0 gift line in the quote, in the order snapshot (`metadata.dr.bonuses`), in the order summary
  (`bonuses`) and in the Order Placed event items. **Medusa does not deliver the file or a link.** Delivery is a
  storefront or Klaviyo job.

## Add-ons (opt-in, never pre-selected)

| Add-on | SKU | First order | Each renewal (v5) | Recurs on subscriptions |
|---|---|---|---|---|
| `complement-metabolism` (on relax) | RIT-METAB-POUCH-30 × 1 | 13.60 (compare 39.99) | **24.99** | yes |
| `complement-relax` (on metabolism) | RIT-RELAX-POUCH-30 × 1 | 13.60 (compare 39.99) | **24.99** | yes |
| `shipping-protection` | RIT-SHIP-PROTECT | 4.95 | 4.95 | yes |

The owner decided on 2026-12-06 that the complement refill is 24.99 from offers v5. Subscriptions sold on v4 keep
13.60 per refill, because their lines are snapshotted, and the portal's `available_addons` for a v4 subscription
prices from v4. A portal `add_addon` adds the line at its own offer version's renewal price, from the next renewal.

## One-click post-purchase (owner spec §11 P20)

`post_purchase_offer_ids` on relax@5 = `['ritora-pp-metabolism', 'ritora-pp-metabolism']`. Symmetric on metabolism@5
with `ritora-pp-relax`.

| Step | Shown | Charged | Rule |
|---|---|---|---|
| 0 (upsell) | 2 pouches of the other protocol | 29.99 | the pp offer's default tier `2x` |
| 1 (downsell, after "No thanks") | 1 pouch | 12.99 | the pp offer's cheapest tier `1x` |

- **No complement twice (owner 2026-12-06).** A step is left out when the order already carries its product as a complement:
  - the checkout complement add-on (or a legacy order bump) of that product was accepted;
  - a post-purchase step of that product was already accepted on this order (recorded as `metadata.dr.post_purchase_products`).
    So an accepted upsell has no downsell of the same pouch, and an accepted downsell refuses the upsell.

  The pouches inside a v7 pack never count. Accepting a suppressed step answers 409 `complement_already_in_order`.
  The steps keep their list `index`.
- `GET /store/dr/post-purchase/:order_id/offers` returns exactly these steps, with a localized `title`.
  `POST …/accept` charges the saved method off-session. It needs the BFF secret plus the buyer's session token (within
  2 h) or a matching signed-in customer. It is idempotent on `idempotency_key`.
- The accepted step becomes a child order (`post_purchase: true`, `parent_order_id`) with shipping 0. Its fulfilment
  payload carries `ship_with_external_id: medusa:<parent>` and the tags `post-purchase` and `ship-with:<parent display id>`,
  so the warehouse packs it in the parent parcel.
- Post-purchase offers are never in `GET /store/dr/offers`, are refused by checkout sessions (`offer_not_sellable`),
  and must be skipped by storefront listings. A funnel's non-empty `post_purchase_offer_ids` overrides the offer's list.
- The routine has no post-purchase list.

## Reservation (cart hold)

Creating, updating or restoring a checkout session places or extends a **10-minute** hold. The hold is real inventory
reservations at the Portugal warehouse plus a price lock on the quoted offer version. When it lapses, the reservations
are released and the session is re-priced from the current offer version, with `reservation_expired: true`.
Completing the order releases the hold. The quote's `reservation.expires_at` drives the storefront countdown; `null`
means no hold and no countdown.

## Retention: cancel flow (owner spec §12), admin-editable

These are defaults in `DEFAULT_RETENTION_CONFIG`. A stored config (`POST /admin/dr/retention-config`) wins, and any keys
it lacks fall back to the defaults. Reasons are shown in this order:

| Reason key | Fix offered (alternative) | Request it submits |
|---|---|---|
| `too_much_product` | skip the next box | `skip_next` |
| `too_expensive` | drop to 1 pouch (`one_pouch`), at the real 1-pouch renewal price | `change_quantity` 1 |
| `travelling` | pause 30 / 60 / 90 days | `pause` |
| `not_noticed` | one more cycle at 50 % (`discount`, 1 cycle; the 30-day guarantee is unchanged) | `retention_discount` |
| `try_other` | swap protocol, same quantity and cadence | `swap_product` |
| `moving` | change the address (`change_address`, informational: portal `update_address` or support) | none |
| `still_cancel` | pause instead, price held 365 days (`pause_price_hold`) | `pause` |

- **Cancel anyway** is always available: a `cancel` request (any reason) moves the subscription to `cancel_requested`
  at once, so no further automatic charge happens, and the team then applies or rejects it.
- **Price hold:** a pause never changes `renewal_price_minor` or the lines, so the price is held by construction.
  Applying a `pause_price_hold` request also records `price_hold_days` and `price_held_until` (now + 365 d) on the
  request result for support.
- Other options: frequency 28 / 42 / 56 days (56 = "every 8 weeks"), quantity 1 / 3 / 5, delay 7 / 14 / 21 / 28 days.
- The original reason keys (`not_satisfied`, `temporary`, `delivery_issues`, `other`) still work.

## Renewal reminder

The hourly renewal job emits **Renewal Upcoming** once per due date, `RENEWAL_REMINDER_DAYS_BEFORE = 7` days before the
charge. On a 28-day cadence that is **day 21**. Medusa sends no email. The event goes to Klaviyo as
"Ritora Renewal Upcoming", and an email goes out only if a Klaviyo flow on that metric is live.

## Customer-facing names (`contracts/naming.ts`)

| Item | EN | ES | FR |
|---|---|---|---|
| relax | Ritora [01] Vesper | Ritora [01] Vesper | Ritora [01] Vesper |
| metabolism | Ritora [02] Baseline | Ritora [02] Baseline | Ritora [02] Baseline |
| routine | The Two-Sided Day | El Día de Dos Caras | La Journée à Deux Faces |
| complement | [02] Baseline — 1 pouch | [02] Baseline — 1 bolsa | [02] Baseline — 1 sachet |
| protection | Delivery protection | Protección del envío | Protection de la livraison |
| guide | The 90-Day Handover Protocol | Protocolo de Transición de 90 días | Protocole de Transition 90 jours |

Names are applied by order locale to quote lines, next-payment items, cart, order and renewal lines, the order summary,
subscription DTO lines and title, available add-ons, post-purchase step titles and lifecycle-event item and offer
titles. Handles, SKUs, offer ids, add-on ids, bonus ids and product keys (`relax` / `metabolism`) are identity and never
change. The seed renames the catalogue products in place.

## Formula 1 / Formula 2 (owner 2026-12-06: the pouches shipping from today are Formula 2)

- **SKUs:** each product has two variants and keeps the same product, title and handle.
  - Formula 1: `RIT-RELAX-POUCH-30` / `RIT-METAB-POUCH-30` (spec §3.2 / §3.3)
  - Formula 2: `RIT-RELAX-POUCH-30-F2` / `RIT-METAB-POUCH-30-F2` (spec §3.4 / §3.5)
  - Each variant has its own inventory item at the Portugal warehouse, the same price (39.99) and
    `metadata.formula_generation` 1 or 2.
  - Titles stay "Ritora [01] Vesper" / "Ritora [02] Baseline". No ingredient trademark (KSM-66®, Suntheanine®,
    PharmaGABA®, Carnipure®, BioPerine® belong to third parties) appears in any Medusa title.
- **Switch:** `RITORA_F2_ACTIVE`, a comma list of `relax` / `metabolism`, read on every call; a restart applies a new value.
  - Unset means both on (the default).
  - `none` or an empty value means both off, which goes back to Formula 1.
  - A Formula 2 version is served only when every product its packs sell is on, so the routine needs both.
- **Add-ons:** the complement add-on is sold in the generation of its own product's switch, at the same price.
- **Unchanged:** no preorder, no backorder, no automatic switch on stock. Checkout, funnels, reservation and the
  28-day logic are as before.
- **What it decides:** only which offer version is the current one. Exact versions (order and subscription snapshots)
  always resolve. A checkout session that names a Formula 2 version that is switched off is refused with
  422 `formula_not_active`.
- **`formula_generation` (1 | 2) is exposed on:**
  - the served offer
  - `quote.offer`, quote lines and next-payment items
  - order summary `offer` and lines
  - subscription DTO lines
  - the order snapshot (`metadata.dr.formula_generation`)
- **Existing Formula 1 subscriptions keep their record** (F1 SKU, price, cadence). There is no migration. Because only
  Formula 2 is produced:
  - every renewal ORDER carries the product's active SKU, so stock is drawn from F2 and the line keeps
    `metadata.ordered_sku` = the subscription's SKU;
  - every fulfilment payload maps a pouch SKU to its active SKU (`FulfilmentLine.ordered_sku` keeps the sold SKU), so
    the warehouse is never asked for Formula 1 while Formula 2 is on.

  See `activeSku` in `src/lib/formula.ts`, plus `createRenewalOrder` and `buildFulfilmentOrder`.
- **Reporting COGS:** the F2 SKUs have no confirmed COGS row yet. They use the €2.00 default and are listed in
  `missing_cogs_skus` until Finance provides a figure.

## Mixed cart checkout (owner P0 2026-12-06)

One checkout session can hold the whole storefront cart: several offers, several packs, quantities, one-time and
subscription lines together. Send `lines` on `POST /store/dr/checkout/sessions` (or `PATCH …/sessions/:id`); without
`lines` a session is the single-offer session, unchanged. Code: `src/lib/cart-lines.ts` (pure pricing, brand-agnostic) and
`src/lib/checkout.ts` (`planSession`). Contract: `contracts/store-api.ts` (`SessionLineInput`, `QuoteCartLine`).

- **Price per line** = what a single-offer session for that offer / tier / purchase charges, × `qty` (subscription lines
  at the first-order price, one-time lines at the one-time price). The same offer + version + tier + purchase twice is merged.
  Limits: 10 lines, qty 1..20. All lines must be offers of one brand, sold in the session market.
- **Shipping:** 0 when any line ships free under its own offer, otherwise the highest line fee, once. Today every Ritora
  offer ships free, so mixed carts ship free.
- **Add-ons** (`addon_ids`) are order-level, once each: resolved against the first subscription line whose offer lists the
  add-on (so protection recurs whenever the order has a subscription line), else the first line that lists it.
- **Gift:** each line's own tier rule, the guide at most once per order.
- **One payment, one order:** the cart is one Medusa cart, so Stripe / PayPal / Airwallex see one amount = the quote total;
  the method is saved for off-session use whenever any line is a subscription (same flags as a single subscription).
- **One subscription** when any line is a subscription: `lines` = the subscription packs × qty (renewal price × qty) + the
  recurring add-ons; one-time lines never recur. All subscription lines must share one cadence (28 today), else 422
  `cadence_mismatch`. The record's `offer_id` / `tier_id` name the first subscription line; `items` / `renewal_price_minor`
  sum the packs.
- **Reservation:** one 10-minute sliding hold over every line's SKU × qty; on lapse each line is re-priced from its own
  offer's current version.
- Back-compat fields of a mixed session: `offer_id` / `offer_version` / `tier_id` = lines[0]; `purchase` = `subscription`
  when any line is. The order snapshot adds `cart_lines`; order lines carry `line_index` / `offer_id` / `tier_id` / `purchase`.

## Deploy (VPS)

1. `git pull`, then `npm run build`. There is no database migration.
2. `npm run seed`. This upserts the served, superseded (relax / metabolism v6) and Formula 1 offer versions, so v7 is
   served from then on. It also renames the products in place. It also adds
   the Formula 2 variants and their inventory items; the levels are created at `RITORA_INITIAL_STOCK`, default 0.
   Existing levels, prices, orders and subscriptions are not touched.
3. **Stock:** the pouches in the warehouse are Formula 2. In Medusa Admin → Inventory, set the Portugal-warehouse
   level of `RIT-RELAX-POUCH-30-F2` and `RIT-METAB-POUCH-30-F2` to the physical count, and set
   `RIT-RELAX-POUCH-30` / `RIT-METAB-POUCH-30` to 0. Until then, Formula 2 checkouts answer 409 `out_of_stock`.
4. Leave `RITORA_F2_ACTIVE` unset (Formula 2 on). Set `RITORA_F2_ACTIVE=none` and restart only to go back to Formula 1.
5. Restart the server and the worker.
6. Copy `contracts/*.ts` and `provisional-offers.json` to datsites.

## Formulation

dat-commerce has no formulation model. Formulas live in the brand spec and the storefront; Medusa only knows which
formula a SKU is.
