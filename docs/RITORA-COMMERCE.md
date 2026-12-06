# Ritora — locked commerce model (Medusa, 2026-12-06)

This is what Medusa sells and charges today. Source of truth: `contracts/provisional-offers.json` (seeded into
`dr_offer` by `npm run seed`), `contracts/subscription-requests.ts` (retention defaults) and `contracts/naming.ts`
(customer-facing names). Prices are EUR minor units, VAT-inclusive. Changing a price or term = a NEW offer version;
a published version is never edited in place, and every order / subscription snapshots `offer_id@version`.

## Offers and versions

| Offer | Version | Sold as | Notes |
|---|---|---|---|
| `ritora-relax` | 5 | [01] Vesper, pack ladder | v4 terms + post-purchase list + complement refill 24.99 |
| `ritora-metabolism` | 5 | [02] Baseline, pack ladder | same as relax |
| `ritora-routine` | 4 | The Two-Sided Day (both products) | unchanged; no complement add-on, no post-purchase |
| `ritora-pp-metabolism` | 1 | one-click step after a Vesper order | `presentation: post_purchase` |
| `ritora-pp-relax` | 1 | one-click step after a Baseline order | `presentation: post_purchase` |

Older versions stay in the database (not retired), so orders and subscriptions sold on them keep their terms.

## Tiers and prices (relax / metabolism, v4 = v5)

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

## Formulation

dat-commerce has no product-spec or formulation model; formulas live in the brand spec and the storefront.
