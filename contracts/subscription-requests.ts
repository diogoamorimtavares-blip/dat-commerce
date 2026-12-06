/**
 * Subscription management REQUESTS — Medusa custom module `dr_subscription_request` (owner: Commerce / Retention).
 *
 * The member portal (datsites, ES/FR) never changes a subscription directly from these flows: the customer SUBMITS a
 * request, the team reviews it in the admin API and APPLIES it (the change is made on the subscription where the type is
 * supported) or REJECTS it. One exception, by design: a `cancel` request is recorded and STOPS automatic charges at once —
 * the subscription moves to `cancel_requested`, which the renewal job never charges — while the team checks operational
 * details (an order already processed / shipped) before applying (→ `cancelled`) or rejecting (→ previous status).
 *
 * Mirrored in datsites `src/direct-response/portal/contracts/subscription-requests.ts`.
 */

export type SubscriptionRequestType =
  | 'skip_next'
  | 'delay_next'                  // payload.days
  | 'pause'                       // payload.days
  | 'change_frequency'            // payload.cadence_days
  | 'change_quantity'             // payload.quantity (1 | 3 | 5 packs)
  | 'swap_product'                // payload.product ('relax' | 'metabolism')
  | 'add_product'                 // payload.product
  | 'remove_product'              // payload.product
  | 'add_shipping_protection'
  | 'remove_shipping_protection'
  | 'retention_discount'          // only as a retention alternative; payload.discount_percent + payload.cycles come from config
  | 'cancel'

export const SUBSCRIPTION_REQUEST_TYPES: readonly SubscriptionRequestType[] = [
  'skip_next', 'delay_next', 'pause', 'change_frequency', 'change_quantity', 'swap_product', 'add_product', 'remove_product',
  'add_shipping_protection', 'remove_shipping_protection', 'retention_discount', 'cancel',
] as const

export type SubscriptionRequestStatus = 'pending' | 'completed' | 'rejected'

/** Why the customer wants to cancel (the cancellation journey's first question). */
export type CancellationReason = 'too_expensive' | 'too_much_product' | 'not_satisfied' | 'temporary' | 'delivery_issues' | 'other'
export const CANCELLATION_REASONS: readonly CancellationReason[] = ['too_expensive', 'too_much_product', 'not_satisfied', 'temporary', 'delivery_issues', 'other'] as const

export type ProductKey = 'relax' | 'metabolism'
export const PRODUCT_SKUS: Record<ProductKey, string> = { relax: 'RIT-RELAX-POUCH-30', metabolism: 'RIT-METAB-POUCH-30' }
export const QUANTITY_OPTIONS = [1, 3, 5] as const

export interface SubscriptionRequestPayload {
  days?: number
  cadence_days?: number
  quantity?: number
  product?: ProductKey
  discount_percent?: number
  cycles?: number
}

export interface SubscriptionRequest {
  id: string
  subscription_id: string
  customer_id: string
  email: string
  type: SubscriptionRequestType
  payload: SubscriptionRequestPayload
  reason: CancellationReason | null
  /** The retention alternative the customer picked instead of cancelling (alternative_id), or null. */
  alternative: string | null
  comment: string | null
  status: SubscriptionRequestStatus
  /** Team notes (admin only — the store DTO returns only `customer_note`). */
  notes: string | null
  customer_note: string | null
  /** Subscription status before a cancel request (restored when the request is rejected). */
  previous_status: string | null
  result: Record<string, unknown> | null
  resolved_at: string | null
  resolved_by: string | null
  created_at: string
  updated_at: string
}

/** Retention alternative offered for a cancellation reason. `request` is what the portal submits when the customer picks it. */
export interface RetentionAlternative {
  alternative_id: 'smaller_pack' | 'discount' | 'skip_next' | 'delay_next' | 'swap_product' | 'pause' | 'support' | 'comment'
  request: { type: SubscriptionRequestType; payload: SubscriptionRequestPayload } | null   // null ⇒ informational (support / comment)
  /** Renewal amount after the change, when it is known (real offer price). */
  renewal_price_minor?: number
  discount_percent?: number
  cycles?: number
  options_days?: number[]          // delay / pause choices
  support_email?: string
}

/** Admin-editable retention + request configuration (one row per brand; defaults below when none is stored). */
export interface RetentionConfig {
  brand: 'ritora'
  version: number
  support_email: string
  discount: { enabled: boolean; percent: number; cycles: number }
  delay_days_options: number[]
  pause_days_options: number[]
  frequency_options_days: number[]
  /** Which alternatives each reason offers, in presentation order. */
  reasons: Record<CancellationReason, RetentionAlternative['alternative_id'][]>
}

export const DEFAULT_RETENTION_CONFIG: RetentionConfig = {
  brand: 'ritora',
  version: 1,
  support_email: 'info@ritora.shop',
  discount: { enabled: true, percent: 15, cycles: 1 },
  delay_days_options: [7, 14, 21, 28],
  pause_days_options: [30, 60, 90],
  frequency_options_days: [28, 42, 56],
  reasons: {
    too_expensive: ['smaller_pack', 'discount'],
    too_much_product: ['skip_next', 'delay_next'],
    not_satisfied: ['swap_product'],
    temporary: ['pause'],
    delivery_issues: ['support'],
    other: ['comment'],
  },
}

// ---- HTTP ----
// Store (member portal, via the datsites BFF — x-dr-bff-secret + x-dr-customer-email, same auth as /store/dr/subscriptions):
// GET  /store/dr/subscription-requests                                → { requests: SubscriptionRequest[] }  (own, newest first)
// POST /store/dr/subscription-requests                                body { subscription_id, type, payload?, reason?, alternative?, comment? }
//                                                                     header Idempotency-Key → 201 { request, subscription }
// GET  /store/dr/subscription-requests/retention?subscription_id=&reason= → { alternatives: RetentionAlternative[], config: { support_email, delay_days_options, pause_days_options, frequency_options_days } }
// Admin (Medusa admin auth):
// GET  /admin/dr/subscription-requests?status=&type=&subscription_id=&email=&limit=&offset= → { requests, count }
// GET  /admin/dr/subscription-requests/:id                            → { request, subscription }
// POST /admin/dr/subscription-requests/:id/apply   body { notes?, customer_note? } → { request, subscription }
// POST /admin/dr/subscription-requests/:id/reject  body { notes?, customer_note? } → { request, subscription }
// GET  /admin/dr/retention-config                                     → { config }
// POST /admin/dr/retention-config  body Partial<RetentionConfig>       → { config }  (validated; version + 1)
