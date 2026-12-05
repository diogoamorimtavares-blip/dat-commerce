import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import { verifyAirwallexWebhook } from '../airwallex'
import { verifyPaypalWebhook } from '../paypal'
import { emitLifecycle } from '../events'
import { completeRenewalFromIntent } from '../subscriptions'
import { airwallexFinancials, paypalCaptureFinancials, stripeChargeFinancials, stripeClient, type Financials } from './gateway'
import { applyFinancials, enrichCharge, findLedger, patchLedger, recordLedger, syncOrderReconciliation } from './ledger'
import { recordRefund } from './refunds'

/**
 * Provider webhooks for the DR layer, on the SAME deliveries Medusa receives at /hooks/payment/<provider>_<id>
 * (Medusa's own subscriber completes carts from payment_intent.*; this one does refunds, disputes, SCA renewals,
 * fees and payouts). Each provider event is verified, normalised, and processed once (dr_payment_webhook receipt).
 */
export type Provider = 'stripe' | 'paypal' | 'airwallex'
export type NormalizedEvent =
  | { type: 'charge_succeeded'; payment_id: string; charge_id?: string | null; amount_minor: number; financials?: Financials; metadata: Record<string, any> }
  | { type: 'charge_financials'; payment_id?: string | null; charge_id?: string | null; financials?: Financials }
  | { type: 'charge_failed'; payment_id: string; error_code?: string; requires_action?: boolean; metadata: Record<string, any> }
  | { type: 'refund'; refund_id: string; payment_id?: string | null; charge_id?: string | null; amount_minor: number; status: string; reason?: string | null; fee_minor?: number | null }
  | { type: 'charge_refunded'; payment_id?: string | null; charge_id: string; refunds: { id: string; amount: number; status: string; reason?: string | null }[] | null }
  | { type: 'dispute'; dispute_id: string; payment_id?: string | null; charge_id?: string | null; amount_minor: number; reason?: string | null; status: string; opened: boolean }
  | { type: 'payout'; payout_id: string }
  | { type: 'ignored' }
export interface ParsedEvent { provider: Provider; event_id: string; event_type: string; event: NormalizedEvent }

const idOf = (x: any): string | null => (x == null ? null : typeof x === 'string' ? x : x.id ?? null)
const minor = (v: any) => Math.round(Number(v ?? 0) * 100)

// ---------- normalisers (pure) ----------
export function normalizeStripe(ev: any): NormalizedEvent {
  const o = ev?.data?.object ?? {}
  switch (ev?.type) {
    case 'payment_intent.succeeded':
      return { type: 'charge_succeeded', payment_id: o.id, charge_id: idOf(o.latest_charge), amount_minor: Number(o.amount_received ?? o.amount ?? 0),
        financials: o.latest_charge && typeof o.latest_charge === 'object' ? stripeChargeFinancials(o.latest_charge) : undefined, metadata: o.metadata ?? {} }
    case 'payment_intent.payment_failed':
    case 'payment_intent.requires_action':
      return { type: 'charge_failed', payment_id: o.id, error_code: o.last_payment_error?.code ?? (ev.type === 'payment_intent.requires_action' ? 'authentication_required' : undefined), requires_action: ev.type === 'payment_intent.requires_action', metadata: o.metadata ?? {} }
    case 'charge.succeeded':
    case 'charge.updated':
      return { type: 'charge_financials', payment_id: idOf(o.payment_intent), charge_id: o.id, financials: stripeChargeFinancials(o) }
    case 'charge.refunded':
      return { type: 'charge_refunded', payment_id: idOf(o.payment_intent), charge_id: o.id, refunds: Array.isArray(o.refunds?.data) ? o.refunds.data.map((r: any) => ({ id: r.id, amount: r.amount, status: r.status, reason: r.reason ?? null })) : null }
    case 'refund.created':
    case 'refund.updated':
    case 'charge.refund.updated':
      return { type: 'refund', refund_id: o.id, payment_id: idOf(o.payment_intent), charge_id: idOf(o.charge), amount_minor: Number(o.amount ?? 0), status: String(o.status ?? 'pending'), reason: o.reason ?? o.metadata?.dr_reason ?? null }
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed':
      return { type: 'dispute', dispute_id: o.id, payment_id: idOf(o.payment_intent), charge_id: idOf(o.charge), amount_minor: Number(o.amount ?? 0), reason: o.reason ?? null, status: String(o.status ?? 'needs_response'), opened: ev.type === 'charge.dispute.created' }
    case 'payout.paid':
      return { type: 'payout', payout_id: o.id }
    default:
      return { type: 'ignored' }
  }
}

export function normalizePaypal(ev: any): NormalizedEvent {
  const r = ev?.resource ?? {}
  const up = (r.links ?? []).find((l: any) => l.rel === 'up')?.href as string | undefined
  switch (ev?.event_type) {
    case 'PAYMENT.CAPTURE.COMPLETED':
      return { type: 'charge_succeeded', payment_id: r.id, charge_id: r.id, amount_minor: minor(r.amount?.value), financials: paypalCaptureFinancials(r), metadata: { custom_id: r.custom_id } }
    case 'PAYMENT.CAPTURE.DENIED':
      return { type: 'charge_failed', payment_id: r.id, error_code: 'paypal_capture_denied', metadata: { custom_id: r.custom_id } }
    case 'PAYMENT.CAPTURE.REFUNDED':
    case 'PAYMENT.CAPTURE.REVERSED': {
      const capture = up ? up.split('/').filter(Boolean).pop() : null
      return { type: 'refund', refund_id: r.id, payment_id: capture, charge_id: capture, amount_minor: minor(r.amount?.value), status: String(r.status ?? 'COMPLETED').toLowerCase(), reason: r.note_to_payer ?? (ev.event_type === 'PAYMENT.CAPTURE.REVERSED' ? 'reversed' : null), fee_minor: r.seller_payable_breakdown?.paypal_fee ? minor(r.seller_payable_breakdown.paypal_fee.value) : null }
    }
    case 'CUSTOMER.DISPUTE.CREATED':
    case 'CUSTOMER.DISPUTE.UPDATED':
    case 'CUSTOMER.DISPUTE.RESOLVED': {
      const tx = r.disputed_transactions?.[0] ?? {}
      return { type: 'dispute', dispute_id: r.dispute_id, payment_id: tx.seller_transaction_id ?? null, charge_id: tx.seller_transaction_id ?? null, amount_minor: minor(r.dispute_amount?.value), reason: r.reason ?? null, status: String(r.status ?? 'OPEN').toLowerCase(), opened: ev.event_type === 'CUSTOMER.DISPUTE.CREATED' }
    }
    default:
      return { type: 'ignored' }
  }
}

export function normalizeAirwallex(ev: any): NormalizedEvent {
  const o = ev?.data?.object ?? {}
  const name = String(ev?.name ?? '')
  if (name === 'payment_intent.succeeded') return { type: 'charge_succeeded', payment_id: o.id, charge_id: o.latest_payment_attempt?.id ?? null, amount_minor: minor(o.captured_amount ?? o.amount), metadata: o.metadata ?? {} }
  if (name === 'payment_intent.requires_customer_action') return { type: 'charge_failed', payment_id: o.id, error_code: 'authentication_required', requires_action: true, metadata: o.metadata ?? {} }
  if (name === 'refund.received' || name === 'refund.accepted' || name === 'refund.settled' || name === 'refund.succeeded' || name === 'refund.failed')
    return { type: 'refund', refund_id: o.id, payment_id: o.payment_intent_id ?? null, charge_id: o.payment_attempt_id ?? null, amount_minor: minor(o.amount), status: name === 'refund.failed' ? 'failed' : String(o.status ?? name.split('.')[1]).toLowerCase(), reason: o.reason ?? null }
  if (name.startsWith('payment_dispute.'))
    return { type: 'dispute', dispute_id: o.id, payment_id: o.payment_intent_id ?? null, charge_id: o.payment_attempt_id ?? null, amount_minor: minor(o.amount), reason: o.reason?.type ?? o.reason ?? null, status: String(o.status ?? name.split('.')[1]).toLowerCase(), opened: /requires_response|created|pending/.test(name) }
  if (name === 'payment_attempt.settled' || name === 'payment_intent.settled' || name.startsWith('settlement.'))
    return { type: 'charge_financials', payment_id: o.payment_intent_id ?? o.id ?? null, charge_id: o.payment_attempt_id ?? null, financials: airwallexFinancials(o) ?? undefined }
  return { type: 'ignored' }
}

// ---------- verification + parsing ----------
export const providerOf = (medusaProvider: string): Provider | null => {
  const p = String(medusaProvider ?? '').replace(/^pp_/, '').split('_')[0]
  return p === 'stripe' || p === 'paypal' || p === 'airwallex' ? p : null
}
const rawOf = (payload: any): string => {
  const r = payload?.rawData
  if (r?.type === 'Buffer' && Array.isArray(r.data)) return Buffer.from(r.data).toString('utf8')
  if (Buffer.isBuffer(r)) return r.toString('utf8')
  return typeof r === 'string' ? r : JSON.stringify(payload?.data ?? {})
}
const header = (h: any, k: string) => { const v = h?.[k] ?? h?.[k.toLowerCase()]; return Array.isArray(v) ? v[0] : v }

/** Verify the delivery and normalise it. Returns null when the signature does not verify (never act on it). */
export async function parseWebhook(provider: Provider, payload: { data?: any; rawData?: any; headers?: any }): Promise<ParsedEvent | null> {
  const raw = rawOf(payload)
  if (provider === 'stripe') {
    const secret = process.env.STRIPE_WEBHOOK_SECRET
    if (!secret) return null
    let ev: any
    try {
      const { default: Stripe } = await import('stripe')
      ev = new Stripe(process.env.STRIPE_API_KEY || 'sk_test_signature_only').webhooks.constructEvent(raw, header(payload.headers, 'stripe-signature'), secret)
    } catch { return null }
    return { provider, event_id: ev.id, event_type: ev.type, event: normalizeStripe(ev) }
  }
  if (provider === 'paypal') {
    const ev = payload.data ?? JSON.parse(raw)
    if (!(await verifyPaypalWebhook(payload.headers ?? {}, ev))) return null
    return { provider, event_id: ev.id, event_type: ev.event_type, event: normalizePaypal(ev) }
  }
  if (!verifyAirwallexWebhook(raw, Object.fromEntries(Object.entries(payload.headers ?? {}).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v])) as any)) return null
  const ev = JSON.parse(raw)
  return { provider, event_id: ev.id, event_type: ev.name, event: normalizeAirwallex(ev) }
}

// ---------- processing (idempotent) ----------
const evtSvc = (c: any): any => c.resolve('dr_event')

/** Process one verified provider event exactly once. Returns 'duplicate' for a replayed delivery. */
export async function processPaymentEvent(container: any, p: ParsedEvent): Promise<string> {
  if (p.event.type === 'ignored') return 'ignored'
  const svc = evtSvc(container)
  const [seen] = await svc.listDrPaymentWebhooks({ provider: p.provider, event_id: p.event_id })
  if (seen) return 'duplicate'
  let receipt: any
  try { receipt = await svc.createDrPaymentWebhooks({ provider: p.provider, event_id: p.event_id, type: p.event_type, received_at: new Date() }) }
  catch (e: any) { if (/unique|duplicate/i.test(String(e?.message))) return 'duplicate'; throw e }
  try {
    const outcome = await handle(container, p.provider, p.event)
    await svc.updateDrPaymentWebhooks({ id: receipt.id, outcome })
    return outcome
  } catch (e) {
    await svc.deleteDrPaymentWebhooks(receipt.id).catch(() => {}) // let the provider / event-bus retry re-run it
    throw e
  }
}

async function chargeRow(container: any, provider: string, payment_id?: string | null, charge_id?: string | null) {
  return (payment_id && (await findLedger(container, { kind: 'charge', provider, provider_payment_id: payment_id }))[0])
    || (charge_id && (await findLedger(container, { kind: 'charge', provider, provider_charge_id: charge_id }))[0]) || null
}

async function handle(container: any, provider: Provider, e: NormalizedEvent): Promise<string> {
  switch (e.type) {
    case 'charge_succeeded': {
      if (e.metadata?.dr_kind === 'renewal' && e.metadata.subscription_id) {
        const r = await completeRenewalFromIntent(container, e.metadata.subscription_id, e.payment_id)
        if (r.status === 'completed') return 'renewal_completed'
      }
      const row = await chargeRow(container, provider, e.payment_id, e.charge_id)
      if (!row) return 'charge_unmatched' // first-order rows are written by finalizeOrder; a later charge.updated fills fees
      const out = e.financials?.fee_minor != null ? await applyFinancials(container, row, e.financials) : await enrichCharge(container, row)
      if (out?.order_id) await syncOrderReconciliation(container, out.order_id)
      return 'charge_reconciled'
    }
    case 'charge_financials': {
      const row = await chargeRow(container, provider, e.payment_id, e.charge_id)
      if (!row) return 'charge_unmatched'
      const out = e.financials ? await applyFinancials(container, row, e.financials) : await enrichCharge(container, row)
      if (out?.order_id) await syncOrderReconciliation(container, out.order_id)
      return 'charge_reconciled'
    }
    case 'charge_failed':
      return e.requires_action ? 'requires_action_noted' : 'failure_noted' // checkout: Medusa's subscriber; renewals: dunning already ran synchronously
    case 'refund': {
      if (['failed', 'canceled', 'cancelled'].includes(e.status)) {
        const [row] = await findLedger(container, { ref_key: `${provider}:refund:${e.refund_id}` })
        if (row) { await patchLedger(container, row.id, { status: e.status }); if (row.order_id) await syncOrderReconciliation(container, row.order_id) }
        return 'refund_failed'
      }
      const { created } = await recordRefund(container, { provider, refund_id: e.refund_id, amount_minor: e.amount_minor, payment_id: e.payment_id, charge_id: e.charge_id, status: e.status, reason: e.reason, fee_minor: e.fee_minor, source: 'webhook' })
      return created ? 'refund_recorded' : 'refund_known'
    }
    case 'charge_refunded': {
      let refunds = e.refunds
      if (!refunds) {
        const list = await (await stripeClient()).refunds.list({ charge: e.charge_id, limit: 100 })
        refunds = (list.data ?? []).map((r: any) => ({ id: r.id, amount: r.amount, status: r.status, reason: r.reason ?? r.metadata?.dr_reason ?? null }))
      }
      let n = 0
      for (const r of refunds ?? []) {
        if (['failed', 'canceled'].includes(r.status)) continue
        if ((await recordRefund(container, { provider, refund_id: r.id, amount_minor: r.amount, payment_id: e.payment_id, charge_id: e.charge_id, status: r.status, reason: r.reason, source: 'webhook' })).created) n++
      }
      return n ? 'refund_recorded' : 'refund_known'
    }
    case 'dispute': return recordDispute(container, provider, e)
    case 'payout': return `payout_stamped:${await stampStripePayout(container, e.payout_id)}`
  }
  return 'ignored'
}

async function recordDispute(container: any, provider: Provider, e: Extract<NormalizedEvent, { type: 'dispute' }>) {
  const charge = await chargeRow(container, provider, e.payment_id, e.charge_id)
  const { row, created } = await recordLedger(container, {
    kind: 'dispute', provider, provider_id: e.dispute_id, order_id: charge?.order_id ?? null, subscription_id: charge?.subscription_id ?? null, seller_entity: charge?.seller_entity ?? null,
    amount_minor: e.amount_minor, provider_payment_id: charge?.provider_payment_id ?? e.payment_id ?? null, provider_charge_id: charge?.provider_charge_id ?? e.charge_id ?? null,
    provider_dispute_id: e.dispute_id, status: e.status, reason: e.reason ?? null, test: !!charge?.test, controlled_test: !!charge?.controlled_test,
  })
  if (!created && row.status !== e.status) await patchLedger(container, row.id, { status: e.status })
  if (row.order_id) await syncOrderReconciliation(container, row.order_id)
  if (created && row.order_id) {
    const q = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await q.graph({ entity: 'order', fields: ['id', 'email', 'customer_id', 'metadata'], filters: { id: row.order_id } })
    const o = data[0], dr = o?.metadata?.dr ?? {}
    if (o) await emitLifecycle(container, {
      event_id: `dispute:${provider}:${e.dispute_id}`, name: 'Dispute Opened', market: dr.market ?? 'es', locale: dr.locale ?? 'es-ES',
      customer: { id: o.customer_id ?? '', email: o.email, marketing_consent: !!dr.marketing_consent }, order_id: o.id, ...(dr.subscription_id ? { subscription_id: dr.subscription_id } : {}),
      value_minor: e.amount_minor, currency: 'EUR', payment_provider: provider, dispute: { dispute_id: e.dispute_id, amount_minor: e.amount_minor, ...(e.reason ? { reason: e.reason } : {}), status: e.status },
      ...(dr.test ? { test: true } : {}), ...(dr.controlled_test ? { controlled_test: true } : {}),
    } as any).catch((err: any) => console.error('[payments] Dispute Opened emit failed', err?.message))
  }
  return created ? 'dispute_recorded' : 'dispute_updated'
}

/** Stripe payout.paid: stamp the payout id on every ledger row whose balance transaction it contains. Returns rows stamped. */
export async function stampStripePayout(container: any, payoutId: string): Promise<number> {
  const stripe = await stripeClient()
  let n = 0, starting_after: string | undefined
  for (let page = 0; page < 50; page++) {
    const list = await stripe.balanceTransactions.list({ payout: payoutId, limit: 100, ...(starting_after ? { starting_after } : {}) })
    for (const bt of list.data ?? []) {
      const rows = await findLedger(container, { provider: 'stripe', balance_transaction_id: bt.id })
      const byCharge = !rows.length && bt.source ? await findLedger(container, { provider: 'stripe', provider_charge_id: idOf(bt.source) }) : []
      for (const r of [...rows, ...byCharge]) if (r.payout_id !== payoutId) { await patchLedger(container, r.id, { payout_id: payoutId, ...(r.balance_transaction_id ? {} : { balance_transaction_id: bt.id }) }); n++; if (r.order_id) await syncOrderReconciliation(container, r.order_id) }
    }
    if (!list.has_more || !list.data?.length) break
    starting_after = list.data[list.data.length - 1].id
  }
  return n
}
