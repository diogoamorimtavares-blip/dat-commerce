import { createHash } from 'node:crypto'
import { awx } from '../airwallex'
import { paypalApi } from '../paypal'

/**
 * Provider gateway: the money operations the DR layer performs OUTSIDE Medusa's payment-session lifecycle —
 * refunds of renewal / post-purchase charges, fee + payout lookups (reconciliation) and SCA-intent retrieval.
 * One object per provider; tests replace entries (`gateways.stripe = fake`) or inject a Stripe client (setStripeClient).
 */
export interface Financials {
  amount_minor?: number
  charge_id?: string | null
  fee_minor: number | null
  net_minor: number | null
  balance_transaction_id?: string | null
  payout_id?: string | null
}
export interface RefundResult { refund_id: string; status: string; amount_minor: number; fee_minor?: number | null }
export interface IntentInfo { id: string; status: 'succeeded' | 'requires_action' | 'requires_payment_method' | 'processing' | 'canceled' | string; amount_minor: number; client_secret?: string; payment_method?: string; financials?: Financials }
export interface Gateway {
  refund(p: { payment_id: string; amount_minor: number; idempotency_key: string; reason?: string; currency?: string }): Promise<RefundResult>
  financials(payment_id: string): Promise<Financials | null>
  retrieveIntent?(id: string): Promise<IntentInfo>
}

// ---------- Stripe ----------
let stripeOverride: any = null
/** Test seam: inject a fake Stripe client (null restores the real SDK). */
export const setStripeClient = (c: any) => { stripeOverride = c }
export async function stripeClient(): Promise<any> {
  if (stripeOverride) return stripeOverride
  const key = process.env.STRIPE_API_KEY
  if (!key) throw Object.assign(new Error('stripe_not_configured'), { code: 'stripe_not_configured' })
  const { default: Stripe } = await import('stripe')
  return new Stripe(key)
}
const idOf = (x: any): string | null => (x == null ? null : typeof x === 'string' ? x : x.id ?? null)

/** Fee / net from an expanded Stripe charge (balance_transaction expanded). Pure. */
export function stripeChargeFinancials(charge: any): Financials {
  const bt = charge?.balance_transaction
  const expanded = bt && typeof bt === 'object'
  return {
    amount_minor: charge?.amount_captured ?? charge?.amount,
    charge_id: idOf(charge),
    fee_minor: expanded ? Number(bt.fee) : null,
    net_minor: expanded ? Number(bt.net) : null,
    balance_transaction_id: idOf(bt),
    payout_id: null, // stamped by the payout.paid webhook (balance transactions do not name their payout)
  }
}
const STRIPE_REASONS = new Set(['duplicate', 'fraudulent', 'requested_by_customer'])

export const stripeGateway: Gateway = {
  async refund(p) {
    const stripe = await stripeClient()
    const r = await stripe.refunds.create(
      { payment_intent: p.payment_id, amount: p.amount_minor, ...(p.reason && STRIPE_REASONS.has(p.reason) ? { reason: p.reason } : {}), metadata: { dr_reason: p.reason ?? '' } },
      { idempotencyKey: p.idempotency_key },
    )
    return { refund_id: r.id, status: r.status, amount_minor: r.amount }
  },
  async financials(pi) {
    const stripe = await stripeClient()
    const intent = await stripe.paymentIntents.retrieve(pi, { expand: ['latest_charge.balance_transaction'] })
    if (!intent?.latest_charge) return null
    const charge = typeof intent.latest_charge === 'string' ? await stripe.charges.retrieve(intent.latest_charge, { expand: ['balance_transaction'] }) : intent.latest_charge
    return stripeChargeFinancials(charge)
  },
  async retrieveIntent(id) {
    const stripe = await stripeClient()
    const pi = await stripe.paymentIntents.retrieve(id, { expand: ['latest_charge.balance_transaction'] })
    return { id: pi.id, status: pi.status, amount_minor: pi.amount, client_secret: pi.client_secret ?? undefined, payment_method: idOf(pi.payment_method) ?? idOf(pi.last_payment_error?.payment_method) ?? undefined,
      financials: pi.latest_charge && typeof pi.latest_charge === 'object' ? stripeChargeFinancials(pi.latest_charge) : undefined }
  },
}

// ---------- PayPal ----------
const ppMinor = (v: any) => (v?.value != null ? Math.round(Number(v.value) * 100) : null)
/** Fee / net from a PayPal capture (seller_receivable_breakdown). Pure. */
export function paypalCaptureFinancials(cap: any): Financials {
  const b = cap?.seller_receivable_breakdown ?? {}
  return { amount_minor: ppMinor(b.gross_amount ?? cap?.amount) ?? undefined, charge_id: cap?.id ?? null, fee_minor: ppMinor(b.paypal_fee), net_minor: ppMinor(b.net_amount), balance_transaction_id: null, payout_id: null }
}
export const paypalGateway: Gateway = {
  async refund(p) {
    const r = await paypalApi(`/v2/payments/captures/${p.payment_id}/refund`, {
      method: 'POST', requestId: p.idempotency_key,
      body: { amount: { value: (p.amount_minor / 100).toFixed(2), currency_code: (p.currency ?? 'EUR').toUpperCase() }, ...(p.reason ? { note_to_payer: p.reason.slice(0, 255) } : {}) },
    })
    return { refund_id: r.id, status: String(r.status ?? 'PENDING').toLowerCase(), amount_minor: ppMinor(r.amount) ?? p.amount_minor, fee_minor: ppMinor(r.seller_payable_breakdown?.paypal_fee) }
  },
  async financials(captureId) { return paypalCaptureFinancials(await paypalApi(`/v2/payments/captures/${captureId}`)) },
}

// ---------- Airwallex ----------
const awxMinor = (v: any) => (v == null ? null : Math.round(Number(v) * 100))
/** Fee / net / settlement batch from an Airwallex financial transaction. Pure. */
export function airwallexFinancials(tx: any): Financials | null {
  if (!tx) return null
  return { amount_minor: awxMinor(tx.amount) ?? undefined, charge_id: tx.source_id ?? null, fee_minor: awxMinor(tx.fee), net_minor: awxMinor(tx.net), balance_transaction_id: tx.id ?? null, payout_id: tx.batch_id ?? tx.settlement_batch_id ?? null }
}
export const airwallexGateway: Gateway = {
  async refund(p) {
    const r = await awx('/pa/refunds/create', { request_id: p.idempotency_key, payment_intent_id: p.payment_id, amount: Number((p.amount_minor / 100).toFixed(2)), reason: p.reason ?? 'requested_by_customer' })
    return { refund_id: r.id, status: String(r.status ?? 'RECEIVED').toLowerCase(), amount_minor: awxMinor(r.amount) ?? p.amount_minor }
  },
  async financials(intentId) {
    const r = await awx(`/financial_transactions?source_id=${encodeURIComponent(intentId)}`)
    const items: any[] = r.items ?? []
    return airwallexFinancials(items.find(t => String(t.transaction_type ?? '').toUpperCase().includes('PAYMENT')) ?? items[0])
  },
}

// ---------- manual_test ----------
/** manual_test intents awaiting "authentication" (renewal SCA simulation). Tests flip them with authenticateManualTestIntent. */
const manualIntents = new Map<string, IntentInfo>()
export function registerManualTestIntent(id: string, amount_minor: number, payment_method: string) {
  if (!manualIntents.has(id)) manualIntents.set(id, { id, status: 'requires_payment_method', amount_minor, client_secret: `${id}_secret_test`, payment_method })
}
export function authenticateManualTestIntent(id: string) {
  const it = manualIntents.get(id)
  if (it) it.status = 'succeeded'
}
export const manualTestGateway: Gateway = {
  async refund(p) { return { refund_id: `test_re_${createHash('sha256').update(p.idempotency_key).digest('hex').slice(0, 20)}`, status: 'succeeded', amount_minor: p.amount_minor } },
  async financials() { return { fee_minor: 0, net_minor: null, payout_id: null } },
  async retrieveIntent(id) { return manualIntents.get(id) ?? { id, status: 'canceled', amount_minor: 0 } },
}

export const gateways: Record<string, Gateway> = { stripe: stripeGateway, paypal: paypalGateway, airwallex: airwallexGateway, manual_test: manualTestGateway }
export function gatewayFor(provider: string): Gateway {
  const g = gateways[provider]
  if (!g) throw Object.assign(new Error(`provider_unknown:${provider}`), { code: 'provider_unknown' })
  return g
}
