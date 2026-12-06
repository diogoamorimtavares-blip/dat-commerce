/**
 * Subscriptions — Medusa custom module `dr_subscription` (owner: Commerce).
 * Portal UI (owner: Retention, datsites) calls /store/dr/subscriptions/* via
 * the BFF with a customer session (magic link issued by Medusa auth).
 * Medusa is the only subscription system for DAT Commerce brands. Nothing is imported from Shopify/Appstle;
 * TuttiBear's Shopify subscriptions are out of scope (see docs/PLATFORM_SHOPIFY_INDEPENDENCE.md).
 */
export type SubscriptionStatus = 'active' | 'paused' | 'past_due' | 'cancel_requested' | 'cancelled' | 'expired'  // cancel_requested: a member asked to cancel (contracts/subscription-requests.ts) — never charged

/** One recurring line of a subscription (charged + shipped at every renewal). */
export interface SubscriptionLine {
  sku: string
  qty: number
  renewal_price_minor: number     // this line's total per renewal (qty included)
  kind: 'pack' | 'addon'
  addon_id?: string
  /** API output only (never stored): customer-facing localized name (contracts/naming.ts lineTitle). */
  title?: string
  /** API output only: the formula this line's SKU ships (pouch lines). A subscription keeps the SKU it was sold with. */
  formula_generation?: import('./offer').FormulaGeneration
  /** Mixed-cart subscriptions (2026-12-06), pack lines: the checkout cart line and offer this pack was sold on. The record's
   *  offer_id / offer_version / tier_id then name the FIRST subscription line; items / renewal_price_minor sum every pack. */
  line_index?: number
  offer_id?: string
  offer_version?: number
  tier_id?: string
}

/** An add-on the customer can add to an active subscription from the portal (from the next renewal). */
export interface AvailableAddon { addon_id: string; kind: 'product' | 'protection'; sku: string; qty: number; renewal_price_minor: number; title?: string }

export interface Subscription {
  id: string
  brand: 'ritora'
  customer_id: string
  status: SubscriptionStatus
  offer_id: string
  offer_version: number
  tier_id: string
  /** Customer-facing offer name ("Ritora [01] Vesper", "The Two-Sided Day"), localized by the subscription locale. */
  title?: string
  items: { sku: string; qty: number }[]   // the PACK only (unchanged meaning)
  renewal_price_minor: number              // the PACK renewal price only (unchanged meaning)
  /** Every recurring line: the pack + recurring add-ons. Records created before 2026-12-06 have no stored lines; the API derives
   *  a single pack line from items + renewal_price_minor (the record itself is not rewritten). */
  lines: SubscriptionLine[]
  /** What the next renewal charges before save-offer / renewal promotions: sum(lines.renewal_price_minor) + shipping_minor. */
  next_payment_minor: number
  shipping_minor: number
  currency: 'EUR'
  cadence_days: number            // snapshotted at creation (28 for new Ritora subscriptions); never rewritten by an offer change
  next_charge_at: string | null   // ISO
  paused_until: string | null
  payment_provider: 'stripe' | 'paypal' | 'airwallex' | 'manual_test'
  payment_method_ref: string      // provider vault token / pm_… — never a PAN
  shipping_address_id: string
  origin_order_id: string
  attribution_id: string          // carried to every renewal
  failed_attempts: number
  created_at: string
  cancelled_at: string | null
  cancel_reason: CancelReason | null
}

export type CancelReason =
  | 'too_much_product' | 'too_expensive' | 'no_results' | 'taste_or_format'
  | 'side_effect' | 'moving_or_travel' | 'other'

export type SubscriptionCommand =
  | { type: 'skip_next' }
  | { type: 'pause'; until: string }                      // ISO date, max 90 days
  | { type: 'resume' }
  | { type: 'reschedule'; next_charge_at: string }
  | { type: 'change_cadence'; cadence_days: number }       // validated against supply
  | { type: 'swap'; items: { sku: string; qty: number }[] }
  | { type: 'update_address'; address: import('./store-api').Address }  // inline; Medusa stores it
  | { type: 'update_payment_method'; provider_setup_ref: string } // from a provider-hosted SetupIntent / PayPal vault
  | { type: 'cancel'; reason: CancelReason; comment?: string }
  | { type: 'accept_save_offer'; save_offer_id: string; items?: { sku: string; qty: number }[] } // 'save-swap' REQUIRES items (delegates to the swap command); 'save-qty-1' needs none
  /** Add a recurring add-on (complement / shipping protection) from the NEXT renewal, at its offer renewal price. One per add-on.
   *  409 addon_already_active; 422 addon_not_available (not an add-on of the subscription's offer, or cannot recur). */
  | { type: 'add_addon'; addon_id: string }
  /** Remove a recurring add-on from the next renewal on. The pack line cannot be removed (cancel instead). 404 addon_not_active. */
  | { type: 'remove_addon'; addon_id: string }

// Auth (pilot): server-to-server from the datsites BFF only. Medusa trusts x-dr-customer-id / x-dr-customer-email
// ONLY when x-dr-bff-secret matches env DR_BFF_SECRET (constant-time compare); otherwise 401. The BFF authenticates
// the customer with the existing magic-link token (datsites portal/access-token.ts).
// GET  /store/dr/subscriptions                          → { subscriptions: Subscription[] }
// POST /store/dr/subscriptions/:id/commands             body: SubscriptionCommand, header Idempotency-Key
//                                                       → 200 { subscription } | 4xx { code, message }
// GET  /store/dr/subscriptions/:id/save-offers?reason=  → { save_offers: SaveOffer[] }
// GET  /store/dr/subscriptions/:id/lines                → SubscriptionLinesResponse
export interface SubscriptionLinesResponse {
  subscription_id: string
  lines: SubscriptionLine[]
  shipping_minor: number
  next_payment_minor: number      // sum(lines) + shipping, before save-offer / renewal promotions
  cadence_days: number
  next_charge_at: string | null
  available_addons: AvailableAddon[]   // add-ons of the offer not on the subscription yet (add with the add_addon command)
}
// POST /store/dr/subscriptions/:id/payment-method/setup → { provider, client_secret?: string, approval_url?: string }
export interface SaveOffer {
  save_offer_id: string
  kind: 'skip' | 'pause' | 'delay_30' | 'slower_cadence' | 'discount_next' | 'swap_product'
  discount_percent?: number       // configured, never urgency
}

/** Renewal job (Medusa scheduled job, worker mode). Dunning: retry +1d, +3d, +7d then past_due → cancelled after 14d. */
export const DUNNING_RETRY_DAYS = [1, 3, 7] as const
export const RENEWAL_REMINDER_DAYS_BEFORE = 7
