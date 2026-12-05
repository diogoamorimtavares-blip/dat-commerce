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
  order_bump_offer_ids?: string[]
  attribution: AttributionRecord
  experiment: ExperimentContext
}
export interface CreateSessionResponse {
  session_id: string /* = Medusa cart id */
  quote: Quote
  /** Id of the checkout-started event (InitiateCheckout). The Purchase / Subscribe ids are derived from the ORDER id and returned by Complete. */
  purchase_event_id: string
}
// The BFF forwards x-client-ip, x-client-ua (and optionally x-client-url = the checkout page URL) on POST /store/dr/checkout/sessions;
// they are stored on the cart and used for CAPI user_data (client_ip_address, client_user_agent) and event_source_url.

// PATCH /store/dr/checkout/sessions/:id  (change tier / purchase type / bumps / address / email)
export interface UpdateSessionRequest {
  tier_id?: string
  purchase?: PurchaseType
  order_bump_offer_ids?: string[]
  email?: string
  marketing_consent?: boolean     // separate from order communications
  shipping_address?: Address
  shipping_option_id?: string
}
/** PATCH response — same shape as create. */
export type UpdateSessionResponse = CreateSessionResponse
/** Stripe publishable key is NOT in the Quote: the storefront reads PUBLIC_STRIPE_PUBLISHABLE_KEY; InitPaymentResponse.publishable_key may override per brand/merchant account. */

export interface Address {
  first_name: string; last_name: string; address_1: string; address_2?: string
  city: string; postal_code: string; province?: string; country_code: 'es' | 'fr'; phone?: string
}

export interface QuoteLine { sku: string; title: string; qty: number; unit_minor: number; total_minor: number; is_gift: boolean }

/** Everything the UI must show next to EVERY pay button (express or manual). */
export interface Quote {
  currency: 'EUR'
  lines: QuoteLine[]
  subtotal_minor: number
  discount_minor: number
  shipping_minor: number
  tax_included_minor: number      // VAT included in prices (B2C)
  total_now_minor: number         // charged today
  offer: { offer_id: string; version: number; tier_id: string; purchase: PurchaseType }
  next_payment: null | {          // null for one-time
    amount_minor: number
    date: string                  // ISO date of first renewal
    cadence_days: number
    units: number
    items: { sku: string; qty: number }[]
  }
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
  /** merchant-of-record entity for this provider (uk|hk), for reconciliation */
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
export interface PostPurchaseAcceptRequest { offer_id: string; tier_id: string; idempotency_key: string }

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
