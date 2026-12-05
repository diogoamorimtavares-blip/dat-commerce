/**
 * Payments — owner: Commerce (dat-commerce, payments stream). Admin-only surfaces; the storefront only uses the
 * payment-action pair at the bottom (renewal SCA recovery, via the BFF with x-dr-bff-secret).
 *
 * Providers: stripe (pp_stripe_stripe, launch-critical), paypal (pp_paypal_paypal), airwallex (pp_airwallex_airwallex),
 * manual_test (pp_system_default, test mode only). Every money movement lands once in the dr_payment_ledger.
 */
export type LedgerKind = 'charge' | 'refund' | 'dispute'
export type PaymentProvider = 'stripe' | 'paypal' | 'airwallex' | 'manual_test'

// GET /admin/dr/reconciliation?from=YYYY-MM-DD&to=YYYY-MM-DD  (admin session / secret API key; `to` exclusive, default now)
// Orders created in [from, to). Test orders (metadata test / controlled_test) are excluded.
export interface ReconciliationRow {
  order_id: string
  display_id: string | null
  created_at: string
  provider: PaymentProvider | null
  seller_entity: string | null
  currency: 'EUR'
  is_renewal: boolean
  subscription_id: string | null
  gross_minor: number          // captured
  refunds_minor: number        // refunded (all refunds, full + partial)
  fees_minor: number | null    // provider fees where the provider reports them (Stripe balance_transaction, PayPal breakdown, Airwallex financial transaction); null = not reported yet
  net_minor: number            // gross - fees(known) - refunds
  disputed_minor: number
  charge_ids: string[]         // Stripe ch_/pi_, PayPal capture, Airwallex intent
  payout_ids: string[]         // Stripe po_ / Airwallex settlement batch, once paid out
  reconciled: boolean          // every charge has a known fee
}
export interface ReconciliationReport {
  from: string; to: string
  rows: ReconciliationRow[]
  totals: { orders: number; gross_minor: number; refunds_minor: number; fees_minor: number; net_minor: number; disputed_minor: number }
  by_provider: Record<string, { orders: number; gross_minor: number; refunds_minor: number; fees_minor: number; net_minor: number }>
  by_entity: Record<string, { orders: number; gross_minor: number; refunds_minor: number; fees_minor: number; net_minor: number }>
}

// POST /admin/dr/orders/:id/refunds  { amount_minor?: number (default = remaining refundable), reason?: string, idempotency_key?: string }
// Works for every DR order: first orders refund through Medusa's payment (so the Medusa admin shows it), renewals and
// one-click post-purchase orders refund the provider charge directly. 'Refund Issued' is emitted once.
export interface AdminRefundRequest { amount_minor?: number; reason?: string; idempotency_key?: string }
export interface AdminRefundResponse {
  order_id: string
  refund: { refund_id: string; amount_minor: number; provider: PaymentProvider; status: string }
  refunded_total_minor: number
  refundable_minor: number
}
// GET /admin/dr/orders/:id/payments → { ledger: LedgerEntry[], refundable_minor }
export interface LedgerEntry {
  kind: LedgerKind; provider: PaymentProvider; amount_minor: number; fee_minor: number | null; net_minor: number | null
  provider_payment_id: string | null; provider_charge_id: string | null; provider_refund_id: string | null; payout_id: string | null
  status: string | null; occurred_at: string
}

// Renewal SCA recovery (customer present). 'Payment Action Required' carries action_url = DR_PAYMENT_ACTION_URL with
// {subscription_id} / {market} substituted (default https://ritora.shop/{market}/account/?payment_action={subscription_id}).
// GET  /store/dr/subscriptions/:id/payment-action          (BFF) → PaymentActionResponse | 404 no_payment_action
// POST /store/dr/subscriptions/:id/payment-action/complete (BFF) → { status: 'completed', order_id } | { status: 'requires_action' }
//   The browser confirms with Stripe.js: stripe.confirmCardPayment(client_secret, { payment_method }) then calls complete.
//   The payment_intent.succeeded webhook completes the renewal too (whichever is first; idempotent).
export interface PaymentActionResponse {
  provider: 'stripe' | 'manual_test'
  client_secret: string
  payment_method?: string
  publishable_key?: string
  amount_minor: number
  currency: 'EUR'
  renewal_index: number
}
