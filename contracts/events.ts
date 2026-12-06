/**
 * Lifecycle events — emitted by Medusa (owner: Commerce) on its event bus,
 * fanned out by subscribers to: Klaviyo (owner: Retention), Meta CAPI +
 * warehouse (owner: Growth/analytics inside Commerce repo `src/subscribers/analytics`).
 * Bus event name: `dr.lifecycle` with data = LifecycleEvent (one name; subscribers switch on data.name).
 * `event_id` is stable and shared with the browser pixel for dedup.
 */
export type LifecycleEventName =
  | 'Checkout Started' | 'Checkout Abandoned' | 'Order Placed' | 'Order Fulfilled' | 'Order Refunded'
  | 'Subscription Started' | 'Renewal Upcoming' | 'Renewal Succeeded' | 'Payment Failed' | 'Payment Recovered'
  | 'Subscription Skipped' | 'Subscription Paused' | 'Subscription Resumed' | 'Subscription Cancelled'
  | 'Subscription Reactivated' | 'Product Swapped' | 'Save Offer Accepted' | 'Post Purchase Accepted'
  /** Payments stream. 'Refund Issued': every provider refund (full or partial) exactly once, keyed `refund:<provider refund id>`
   *  whether it was issued from the Medusa admin, POST /admin/dr/orders/:id/refunds or the provider dashboard (webhook).
   *  'Payment Action Required': an off-session renewal needs the customer to authenticate (SCA) — email hook with action_url.
   *  'Dispute Opened': a chargeback / dispute was opened at the provider. */
  | 'Refund Issued' | 'Payment Action Required' | 'Dispute Opened'

export interface LifecycleEvent {
  event_id: string                 // uuid; Order Placed reuses the checkout's purchase event_id
  name: LifecycleEventName
  occurred_at: string
  brand: 'ritora'
  market: 'es' | 'fr'
  locale: string
  customer: { id: string; email: string; marketing_consent: boolean; first_name?: string; last_name?: string; phone?: string; postal_code?: string; city?: string; country_code?: string }
  order_id?: string
  subscription_id?: string
  value_minor?: number             // Order Placed / renewals: the amount actually CHARGED (after promotions)
  currency?: 'EUR'
  /** Order Placed: Medusa promotion discount on this order and the codes applied (customer code + automatic). */
  discount_minor?: number
  promo_codes?: string[]
  /** Every line of the order (pack + add-ons + gifts) — Order Placed / Renewal Succeeded / Subscription Started (recurring lines). */
  /** `title` = customer-facing localized name (contracts/naming.ts lineTitle), e.g. "Ritora [01] Vesper", "[02] Baseline — 1 bolsa". */
  items?: { sku: string; qty: number; unit_minor: number; title?: string; kind?: 'pack' | 'addon' | 'gift'; addon_id?: string; recurring?: boolean }[]
  /** Subscription orders / subscription events: what every renewal charges = sum of all recurring lines + renewal shipping (before promotions). */
  recurring_total_minor?: number
  cadence_days?: number
  /** `title` = customer-facing offer name (contracts/naming.ts offerTitle), e.g. "Ritora [01] Vesper", "The Two-Sided Day". */
  offer?: { offer_id: string; version: number; tier_id: string; purchase: 'subscription' | 'one_time'; title?: string }
  renewal_index?: number           // 0 = first order, 1 = first renewal …
  failure?: { code: string; attempt: number; involuntary: true }
  cancel_reason?: string
  /** Checkout URL (not the landing path) — Meta CAPI event_source_url. */
  event_source_url?: string
  /** Isolated test-order mode (DR_TEST_TOKEN). test=true: manual_test payment, never fulfilled/CAPI(unless META_TEST_EVENT_CODE)/Klaviyo/GA4. controlled_test=true: real payment, same exclusions, held from fulfilment until released. */
  test?: boolean
  controlled_test?: boolean
  /** Meta event_id the browser pixel must reuse: 'Order Placed' -> purchase_event_id, 'Subscription Started' -> subscribe_event_id. */
  /** ISO. On 'Subscription Resumed' (manual resume => now+1d), 'Subscription Paused', 'Renewal Upcoming'. */
  next_charge_at?: string
  attribution_id?: string
  /** Provider that moved the money (payments events). */
  payment_provider?: 'stripe' | 'paypal' | 'airwallex' | 'manual_test'
  /** 'Refund Issued': value_minor = refund amount (positive). */
  refund?: { refund_id: string; amount_minor: number; reason?: string; full: boolean; source: 'admin' | 'medusa_admin' | 'webhook' }
  /** 'Dispute Opened'. */
  dispute?: { dispute_id: string; amount_minor: number; reason?: string; status?: string }
  /** 'Order Fulfilled': carrier tracking from the Supply shipment notice, when it has it. */
  tracking?: { url?: string; number?: string; carrier?: string }
  /** 'Payment Action Required': where the customer authenticates the pending renewal (DR_PAYMENT_ACTION_URL). */
  action_url?: string
  /** Required on 'Checkout Started' and 'Order Placed' (analytics attributes one-time orders too). */
  attribution?: import('./attribution').AttributionRecord
  experiment?: import('./attribution').ExperimentContext
}
