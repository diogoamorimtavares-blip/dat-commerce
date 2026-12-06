/**
 * DR Store API — custom Medusa routes under /store/dr/* (owner: Commerce
 * stream). Called ONLY server-side by the datsites BFF (`/api/dr/checkout/*`),
 * with the brand's publishable key (x-publishable-api-key). Both checkout
 * presentations (standard cart-style and mobile DR one-page) use the SAME
 * calls — presentation never forks money logic.
 */
import type { MarketKey, OfferVersion } from './offer'
import type { AttributionRecord, ExperimentContext } from './attribution'

export type PurchaseType = 'subscription' | 'one_time'
/** Which surface created the session (2026-12-06 clean checkout URL). Never changes money logic — reporting + restore only. */
export type CheckoutPresentation = 'clean' | 'express' | 'funnel'
/** Cart hold: inventory reservation of every line + price lock of the quoted offer version (sliding, released on expiry). */
export const RESERVATION_MINUTES = 10
export type PaymentProviderId = 'stripe' | 'paypal' | 'airwallex' | 'manual_test'

// GET /store/dr/offers/:offer_id?market=es  → resolved current version
export type GetOfferResponse = { offer: OfferVersion }
// GET /store/dr/offers?market=es  → all current offers for the brand of the publishable key
export type ListOffersResponse = { offers: OfferVersion[] }

// POST /store/dr/checkout/sessions
/** Isolated test-order mode. The BFF forwards the operator's token (also accepted as header `x-dr-test-token`; `real` also as `?real=1`).
 *  Valid token, real=false → test=true orders (manual_test payment, even in production). Valid token, real=true → real payment, controlled_test=true.
 *  An invalid/absent token is ignored for `real`/`test` purposes only if omitted; a WRONG token is rejected 403. */
export interface TestModeFlag { token: string; real?: boolean }

export interface CreateSessionRequest {
  test?: TestModeFlag
  /** Optional funnel (contracts/funnel.ts): its bump / post-purchase lists and payment routing apply to this session. */
  funnel_id?: string
  offer_id: string
  offer_version?: number          // omitted → current approved/provisional
  tier_id: string
  purchase: PurchaseType
  market: MarketKey
  locale: 'es-ES' | 'fr-FR' | 'en'
  /** Opt-in add-ons of the offer (OfferVersion.addons). Never pre-selected by the storefront. Unknown id → 422 addon_not_allowed. */
  addon_ids?: string[]
  /** Legacy, old clients only. A bump and an add-on for the same SKU in one session → 422 bump_addon_conflict. */
  order_bump_offer_ids?: string[]
  /** Surface that created the session; stored and returned by GET /store/dr/checkout/session/:id. Default 'clean'. */
  presentation?: CheckoutPresentation
  attribution: AttributionRecord
  experiment: ExperimentContext
  /** Discount code (Medusa admin → Promotions). Applied with Medusa's promotion workflow; an unusable code does NOT fail
   *  the create — the session is created without it and the response carries `promotion_error`. */
  promo_code?: string
  /** Optional: the buyer's email when already known, so a once-per-customer code (campaign budget per email) can be
   *  evaluated on create. Only used together with promo_code. */
  email?: string
}
export interface CreateSessionResponse {
  session_id: string /* = Medusa cart id */
  /** Bearer secret for GET /store/dr/checkout/session/:id (clean-URL restore). Returned ONCE, at create; only its hash is stored.
   *  The storefront keeps {session_id, token} in sessionStorage + a first-party cookie. */
  token: string
  quote: Quote
  /** Id of the checkout-started event (InitiateCheckout). The Purchase / Subscribe ids are derived from the ORDER id and returned by Complete. */
  purchase_event_id: string
  /** Set when the requested promo_code was not applied (create), or a previously applied code stopped applying after a reprice (PATCH). */
  promotion_error?: PromotionError
}

/** Stable, locale-neutral promotion error codes (also the `code` of a 422 on PATCH with an unusable promo_code).
 *  The storefront owns the translation (ES / FR / …); codes themselves are language-neutral (10OFF, WELCOME, EXTRA20) and
 *  matched case-insensitively after trimming. */
export type PromoErrorCode =
  | 'promo_code_invalid'          // unknown, draft, or not a code
  | 'promo_code_expired'          // outside its campaign dates, or switched off (inactive)
  | 'promo_code_exhausted'        // global usage limit or campaign budget used up
  | 'promo_code_already_used'     // per-customer limit (campaign budget "use by attribute") reached for this customer
  | 'promo_code_requires_email'   // a per-customer code: set the email first
  | 'promo_code_not_applicable'   // valid code, but its rules do not match this order
export interface PromotionError { code: PromoErrorCode; promo_code: string }
// The BFF forwards x-client-ip, x-client-ua (and optionally x-client-url = the checkout page URL) on POST /store/dr/checkout/sessions;
// they are stored on the cart and used for CAPI user_data (client_ip_address, client_user_agent) and event_source_url.

// PATCH /store/dr/checkout/sessions/:id  (change tier / purchase type / bumps / address / email)
export interface UpdateSessionRequest {
  tier_id?: string
  purchase?: PurchaseType
  /** Replaces the session's add-on selection ([] = none). Omit to keep it. */
  addon_ids?: string[]
  order_bump_offer_ids?: string[]
  email?: string
  marketing_consent?: boolean     // separate from order communications
  shipping_address?: Address
  shipping_option_id?: string
  /** Apply / replace the session's discount code; `null` or "" removes it. Applied AFTER email / address in the same PATCH
   *  (per-customer codes need the email). An unusable code → 422 `{ code: PromoErrorCode }` and the previous code stays;
   *  the rest of the PATCH is already saved. Omit to leave the code unchanged. Re-validated on every reprice. */
  promo_code?: string | null
}
/** PATCH response — same shape as create (`purchase_event_id` and `token` omitted). */
export type UpdateSessionResponse = Omit<CreateSessionResponse, 'purchase_event_id' | 'token'> & { purchase_event_id?: string }

// GET /store/dr/checkout/session/:id   (singular `session`) — restore a session for the clean /es/checkout/ URL.
// Auth: header `x-dr-session-token: <token from create>` (or `?token=`). Wrong / missing token → 401 `session_token_invalid`;
// unknown id → 404. Slides the reservation like a PATCH (the buyer is on the page).
export interface CheckoutSessionState {
  session_id: string
  offer_id: string
  offer_version: number           // the locked version (re-priced to the current one when the reservation lapsed)
  tier_id: string
  purchase: PurchaseType
  addon_ids: string[]
  order_bump_offer_ids: string[]
  presentation: CheckoutPresentation
  funnel_id: string | null
  market: MarketKey
  locale: string
  attribution: AttributionRecord | null
  experiment: ExperimentContext | null
  email: string | null
  shipping_address: Address | null
  marketing_consent: boolean
  promo_code: string | null
  payment_provider: PaymentProviderId | null
  status: 'open' | 'completed'
  order_id: string | null
}
export interface GetSessionResponse { session: CheckoutSessionState; quote: Quote }
/** Stripe publishable key is NOT in the Quote: the storefront reads PUBLIC_STRIPE_PUBLISHABLE_KEY; InitPaymentResponse.publishable_key may override per brand/merchant account. */

export interface Address {
  first_name: string; last_name: string; address_1: string; address_2?: string
  city: string; postal_code: string; province?: string; country_code: 'es' | 'fr'; phone?: string
}

export type QuoteLineKind = 'pack' | 'addon' | 'gift'
export interface QuoteLine {
  sku: string                     // gift without a SKU (digital guide): `bonus:<bonus_id>`
  title: string                   // customer-facing, localized by the session locale (contracts/naming.ts lineTitle)
  qty: number; unit_minor: number; total_minor: number
  is_gift: boolean                // = kind === 'gift' (kept for old clients)
  kind: QuoteLineKind             // legacy bump lines are kind 'addon' with addon_id `bump:<offer_id>`
  addon_id?: string
  bonus_id?: string               // kind 'gift'
  compare_at_minor?: number       // add-on reference price (only when the offer states one)
  recurring: boolean              // true ⇒ this line is charged + shipped again at every renewal
  formula_generation?: import('./offer').FormulaGeneration   // pouch lines only: the formula this SKU ships
}
/** One line of the first renewal (pack + every recurring add-on). */
export interface NextPaymentItem { sku: string; qty: number; title: string; unit_minor: number; total_minor: number; kind: 'pack' | 'addon'; addon_id?: string; formula_generation?: import('./offer').FormulaGeneration }

/** One promotion Medusa applied to the session (the customer's code, or an automatic promotion). */
export interface QuotePromotion {
  code: string
  label: string                   // promotion metadata `ritora_label`, else the code
  discount_minor: number          // taken off today's charge (VAT-inclusive EUR)
  automatic: boolean              // Medusa automatic promotion (no code entered)
  applies_to_renewals: boolean    // promotion metadata `ritora_apply_to_renewals`; default false = first order only
  renewal_cycles: number | null   // promotion metadata `renewal_cycles`; null = every renewal (only when applies_to_renewals)
}

/** Everything the UI must show next to EVERY pay button (express or manual). */
export interface Quote {
  currency: 'EUR'
  lines: QuoteLine[]
  subtotal_minor: number
  discount_minor: number          // sum of all Medusa promotion discounts on today's charge (from Medusa's totals)
  shipping_minor: number
  tax_included_minor: number      // VAT included in prices (B2C)
  total_now_minor: number         // charged today = subtotal + shipping − discount (= the payment collection amount)
  /** The customer-entered code currently applied (stored spelling), or null. */
  promo_code: string | null
  /** Every promotion applied (customer code + automatic), each with its share of discount_minor. */
  promotions: QuotePromotion[]
  /** `title`: customer-facing offer name ("Ritora [01] Vesper", "The Two-Sided Day" / ES / FR), absent for an unnamed offer. */
  /** `formula_generation`: 1 | 2 — the formula this version's packs ship (contracts/offer.ts FORMULA_SKUS). */
  offer: { offer_id: string; version: number; tier_id: string; purchase: PurchaseType; title?: string; formula_generation: import('./offer').FormulaGeneration }
  next_payment: null | {          // null for one-time
    /** The first renewal charge = pack renewal + every recurring add-on renewal + renewal shipping, AFTER any
     *  renewal-flagged promotion (default: full renewal prices). */
    amount_minor: number
    discount_minor?: number       // renewal-flagged promotion discount included in amount_minor (0 / absent = none)
    shipping_minor: number        // renewal shipping included in amount_minor
    date: string                  // ISO date of first renewal = today + cadence_days
    cadence_days: number          // 28 for every new Ritora subscription
    units: number                 // pouches per renewal (pack + product add-ons; protection is not a unit)
    items: NextPaymentItem[]      // ALL recurring lines
  }
  /** Cart hold (inventory reservation + price lock). null ⇒ no hold ⇒ the storefront shows NO countdown. */
  reservation: { expires_at: string } | null
  /** true when the previous hold lapsed: holds were released and this quote re-priced from the CURRENT offer version. */
  reservation_expired?: boolean
  consent_text_key: string        // i18n key of the affirmative subscription consent shown at the button
  shipping_options: { id: string; label: string; amount_minor: number }[]
}

// POST /store/dr/checkout/sessions/:id/payment
export interface InitPaymentRequest {
  test?: TestModeFlag
  provider: PaymentProviderId
  idempotency_key: string
  subscription_consent?: { accepted: true; text_key: string; shown_at: string } // REQUIRED when purchase = subscription
  /** Optional: true when the buyer used an express wallet button (Apple Pay / Google Pay / PayPal express). Reporting only
   *  (funnel_daily checkout_type=express); never changes price, consent or routing. */
  express?: boolean
}
export interface InitPaymentResponse {
  provider: PaymentProviderId
  /** Stripe: PaymentIntent client_secret. ALWAYS setup_future_usage=off_session (renewals + one-click post-purchase; the Payment Element
   *  is mounted with setupFutureUsage:'off_session' and Stripe rejects a mismatch). Cards, Apple Pay, Google Pay via automatic_payment_methods. */
  client_secret?: string
  /** PayPal: order id (vaulted when subscription) */
  paypal_order_id?: string
  /** Airwallex: PaymentIntent id + client_secret (client confirms with payment_consent {next_triggered_by:'merchant', merchant_trigger_reason:'scheduled'} when subscription) */
  intent_id?: string
  /** merchant-of-record entity for this provider (pt|uk|hk), for reconciliation */
  seller_entity?: string
  publishable_key?: string
  quote: Quote                    // re-quoted server-side; UI must re-render if changed
}

// POST /store/dr/checkout/sessions/:id/complete
export interface CompleteRequest { idempotency_key: string }
export interface CompleteResponse {
  status: 'completed' | 'requires_action' | 'failed'
  order_id?: string
  order_display_id?: string       // brand-namespaced, e.g. RIT-10023
  subscription_id?: string
  next_action_url?: string
  /** status 'requires_action' on Stripe: the PaymentIntent still needs 3DS / SCA — the browser runs
   *  stripe.handleNextAction({ clientSecret }) and calls complete again (the payment_intent.succeeded webhook also completes it). */
  client_secret?: string
  /** Where the storefront sends the buyer after success: DR_CHECKOUT_SUCCESS_URL + `?session_token=<session_id>` (same token the BFF already holds). */
  success_url?: string
  purchase_event_id?: string      // `purchase:<order_id>` — the browser Purchase pixel reuses it as event_id (server CAPI Purchase has the same id)
  subscribe_event_id?: string     // `subscribe:<order_id>` (subscription orders only) — browser Subscribe pixel event_id
  test?: boolean; controlled_test?: boolean
  error_code?: string
}

// POST /store/dr/post-purchase/:order_id/accept  { offer_id, tier_id, idempotency_key }
// one-click: charges the saved method off-session, appends to the same fulfilment where possible.
/** POST /store/dr/post-purchase/:order_id/accept — server-to-server only: header x-dr-bff-secret = DR_BFF_SECRET (401 otherwise),
 *  and bound to the buyer (403 otherwise): `session_token` = the checkout session token (cart_…) the order was completed from,
 *  within 2 h of the order — or BFF-verified x-dr-customer-id / x-dr-customer-email headers matching the order (account flow). */
export interface PostPurchaseAcceptRequest { offer_id: string; tier_id: string; idempotency_key: string; session_token?: string }
/** status 'completed' → charged_minor is the EXACT amount charged to the saved method (price + shipping of the step's one-time terms). */
export interface PostPurchaseAcceptResponse {
  status: 'completed' | 'requires_action' | 'failed'
  order_id?: string; order_display_id?: string
  charged_minor?: number; currency?: 'EUR'
  error_code?: string
}
/** One one-click step, priced by the same function accept charges with (lib/post-purchase.ts postPurchaseStep).
 *  Tier rule: step 0 (upsell) = the offer's default tier; step 1+ (downsell) = its cheapest one-time tier. One-time only. */
export interface PostPurchaseStep {
  index: number                   // position in the order's post_purchase_offer_ids (funnel list, else the offer's)
  offer_id: string; offer_version: number; tier_id: string; purchase: 'one_time'; currency: 'EUR'
  items: { sku: string; qty: number }[]; units: number
  price_minor: number; shipping_minor: number
  total_minor: number             // = charged on accept
  compare_at_minor?: number       // cheapest tier's one-time unit price × units, only when above price_minor
  /** Customer-facing, localized by the order locale, e.g. "[02] Baseline — 2 pouches" / "[02] Baseline — 2 bolsas". */
  title?: string
}
// GET /store/dr/post-purchase/:order_id/offers → { order_id, steps: PostPurchaseStep[] }
export type PostPurchaseOffersResponse = { order_id: string; steps: PostPurchaseStep[] }

// GET /store/dr/orders/:ref/summary  (ref = order_… or the checkout session token cart_…) → { summary: OrderSummary }
// For the confirmation page only: refused (410) once the order is older than DR_ORDER_SUMMARY_MAX_AGE_HOURS (72); when DR_BFF_SECRET is
// set, x-dr-bff-secret is required. 404 code 'order_pending' = the session exists but its order is not completed yet.
export interface OrderSummaryLine { sku: string; title: string; qty: number; unit_minor: number; total_minor: number; kind?: QuoteLineKind; addon_id?: string; recurring?: boolean; formula_generation?: import('./offer').FormulaGeneration }
export interface OrderSummary {
  order_id: string; order_display_id: string; created_at: string; currency: 'EUR'; market: MarketKey
  email_masked: string
  lines: OrderSummaryLine[]
  subtotal_minor: number; shipping_minor: number; discount_minor: number; total_minor: number; tax_included_minor: number
  offer: { offer_id: string; version: number; tier_id: string; purchase: PurchaseType; title?: string; formula_generation: import('./offer').FormulaGeneration }
  funnel_id?: string
  shipping_address: Omit<Address, 'phone' | 'country_code'> & { country_code: string }
  subscription: null | { id: string; status: string; next_charge_at: string | null; amount_minor: number; cadence_days: number; items: { sku: string; qty: number }[]; units: number
    /** Every recurring line (pack + add-ons); amount_minor = their sum + renewal shipping. */
    lines: import('./subscription').SubscriptionLine[] }
  /** Bonuses granted with this order (e.g. the 3+2 digital guide). */
  bonuses?: { bonus_id: string; kind: 'digital_guide' | 'gift_item' }[]
  post_purchase_orders: { order_id: string; order_display_id?: string; total_minor: number; lines: OrderSummaryLine[] }[]
  purchase_event_id: string; subscribe_event_id?: string
  post_purchase: PostPurchaseStep[]
  test?: boolean; controlled_test?: boolean
}

// GET /store/dr/checkout/providers → { providers: ProviderInfo[] } ordered per DR_PAYMENT_PROVIDER_ORDER (default stripe,airwallex,paypal); only configured providers (+ manual_test outside production)
export interface ProviderInfo { id: PaymentProviderId; seller_entity: string | null }
export type ListProvidersResponse = { providers: ProviderInfo[] }

// GET /store/dr/funnels/:id?market=es → the funnel's current version, public view (payment routing already resolved for `market`)
export interface FunnelPublic {
  funnel_id: string
  version: number
  offer_ids: string[]
  default_offer_id: string
  checkout_variant: string
  order_bump_offer_ids: string[]      // funnel-level override ([] = use each offer's own list)
  post_purchase_offer_ids: string[]   // ditto
  providers: ProviderInfo[]           // same shape/order as GET /store/dr/checkout/providers for this funnel+market
}
export type GetFunnelResponse = { funnel: FunnelPublic }
// GET /store/dr/checkout/providers?funnel_id=ritora-main&market=es  (both optional) → ListProvidersResponse using the funnel's routing
// Admin (staff session / secret key, NOT public): GET|POST /admin/dr/funnels, GET|POST /admin/dr/offers.
// POST creates the NEXT version (server assigns `version`), validated (validateFunnel / validateOffer) — never edits a version in place.
