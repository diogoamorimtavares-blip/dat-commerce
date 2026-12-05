import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow, refundPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { DrError } from '../offers'
import { emitLifecycle } from '../events'
import { gatewayFor } from './gateway'
import { findLedger, recordLedger, summarizeLedger, syncOrderReconciliation } from './ledger'
import { orderPayment, paymentRefsFromSessionData, recordOrderCharge } from './record'

/**
 * Refunds (full and partial) for every DR order, and the single 'Refund Issued' emission.
 *  - First orders carry a Medusa payment → refunded through Medusa's refundPaymentWorkflow, so the Medusa admin shows the
 *    refund and the provider is called by Medusa (our providers return the provider refund id in payment.data.dr_refunds).
 *  - Renewals and one-click post-purchase orders are charged off-session (no Medusa payment) → the provider charge is
 *    refunded directly through the gateway.
 *  - Refunds made anywhere else (provider dashboard) arrive by webhook (webhooks.ts → recordProviderRefund).
 * All three converge on ledger ref_key `<provider>:refund:<provider refund id>`; the event is emitted only by the call
 * that inserted the row, with event_id `refund:<provider>:<refund id>` (dr_event_log / Klaviyo dedup on it as well).
 */
const PROVIDER_BY_ID: Record<string, string> = { pp_stripe_stripe: 'stripe', pp_paypal_paypal: 'paypal', pp_airwallex_airwallex: 'airwallex', pp_system_default: 'manual_test' }
export const providerFromMedusaId = (id: string) => PROVIDER_BY_ID[id] ?? id.replace(/^pp_/, '').split('_')[0]

async function loadOrder(container: any, orderId: string) {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ['id', 'email', 'customer_id', 'metadata', 'total', 'created_at'], filters: { id: orderId } })
  return data[0] ?? null
}

/** Make sure the order's charge is in the ledger (orders placed before the ledger existed, or a missed write). */
export async function ensureChargeRow(container: any, order: any): Promise<any[]> {
  let rows = await findLedger(container, { order_id: order.id })
  if (rows.some(r => r.kind === 'charge')) return rows
  const dr = order.metadata?.dr ?? {}
  const provider = dr.payment_provider ?? 'manual_test'
  const amount = Number(dr.total_minor ?? Math.round(Number(order.total ?? 0) * 100))
  const base = { order_id: order.id, provider, amount_minor: amount, subscription_id: dr.subscription_id ?? null, seller_entity: dr.seller_entity ?? null, test: !!dr.test, controlled_test: !!dr.controlled_test, occurred_at: order.created_at ? new Date(order.created_at) : undefined }
  if (dr.payment_reference) await recordOrderCharge(container, { ...base, payment_id: dr.payment_reference, kind_detail: dr.is_renewal ? 'renewal' : 'post_purchase' })
  else {
    const pay = await orderPayment(container, order.id)
    const refs = paymentRefsFromSessionData(provider, pay?.data)
    await recordOrderCharge(container, { ...base, payment_id: refs.payment_id, charge_id: refs.charge_id, kind_detail: 'first_order' })
  }
  rows = await findLedger(container, { order_id: order.id })
  return rows
}

export interface RefundRecord {
  provider: string; refund_id: string; amount_minor: number; order_id?: string | null; payment_id?: string | null; charge_id?: string | null
  medusa_refund_id?: string | null; status?: string; reason?: string | null; fee_minor?: number | null; source: 'admin' | 'medusa_admin' | 'webhook'; occurred_at?: Date
}

/** Ledger + event for one provider refund. Idempotent: replays return created=false and emit nothing. */
export async function recordRefund(container: any, r: RefundRecord): Promise<{ row: any; created: boolean }> {
  let orderId = r.order_id ?? null
  let charge: any = null
  if (!orderId && (r.payment_id || r.charge_id)) {
    charge = (r.payment_id && (await findLedger(container, { kind: 'charge', provider_payment_id: r.payment_id }))[0])
      || (r.charge_id && (await findLedger(container, { kind: 'charge', provider_charge_id: r.charge_id }))[0]) || null
    orderId = charge?.order_id ?? null
  }
  const order = orderId ? await loadOrder(container, orderId) : null
  const dr = order?.metadata?.dr ?? {}
  const { row, created } = await recordLedger(container, {
    kind: 'refund', provider: r.provider, provider_id: r.refund_id, order_id: orderId, subscription_id: dr.subscription_id ?? charge?.subscription_id ?? null,
    seller_entity: dr.seller_entity ?? charge?.seller_entity ?? null, amount_minor: r.amount_minor, fee_minor: r.fee_minor ?? null,
    provider_payment_id: r.payment_id ?? charge?.provider_payment_id ?? null, provider_charge_id: r.charge_id ?? charge?.provider_charge_id ?? null,
    provider_refund_id: r.refund_id, medusa_refund_id: r.medusa_refund_id ?? null, status: r.status ?? 'succeeded', reason: r.reason ?? null,
    test: !!dr.test, controlled_test: !!dr.controlled_test, occurred_at: r.occurred_at, details: { source: r.source },
  })
  if (!created || !order) return { row, created }
  await syncOrderReconciliation(container, order.id)
  const sum = summarizeLedger(await findLedger(container, { order_id: order.id }))
  await emitLifecycle(container, {
    event_id: `refund:${r.provider}:${r.refund_id}`, name: 'Refund Issued', market: dr.market ?? 'es', locale: dr.locale ?? 'es-ES',
    customer: { id: order.customer_id ?? '', email: order.email, marketing_consent: !!dr.marketing_consent }, order_id: order.id,
    ...(dr.subscription_id ? { subscription_id: dr.subscription_id } : {}), value_minor: r.amount_minor, currency: 'EUR', payment_provider: r.provider as any,
    refund: { refund_id: r.refund_id, amount_minor: r.amount_minor, ...(r.reason ? { reason: r.reason } : {}), full: sum.refundable_minor === 0, source: r.source },
    attribution_id: dr.attribution_id, ...(dr.test ? { test: true } : {}), ...(dr.controlled_test ? { controlled_test: true } : {}),
  } as any).catch((e: any) => console.error('[payments] Refund Issued emit failed', e?.message))
  return { row, created }
}

/** Every Medusa refund on a payment → ledger (used after refundPaymentWorkflow and by the payment.refunded subscriber). */
export async function recordMedusaPaymentRefunds(container: any, paymentId: string, source: 'admin' | 'medusa_admin', reason?: string) {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'payment', fields: ['id', 'provider_id', 'data', 'amount', 'refunds.*', 'payment_collection.order.id'], filters: { id: paymentId } })
  const p = data[0]
  if (!p) return []
  const provider = providerFromMedusaId(p.provider_id)
  const orderId = p.payment_collection?.order?.id ?? null
  const byMedusa: Record<string, any> = Object.fromEntries(((p.data?.dr_refunds ?? []) as any[]).map(x => [x.medusa_refund_id, x]))
  const refs = paymentRefsFromSessionData(provider, p.data)
  const out: { row: any; created: boolean }[] = []
  for (const rf of p.refunds ?? []) {
    const known = byMedusa[rf.id] ?? (rf.idempotency_key ? byMedusa[rf.idempotency_key] : undefined)
    const amount = Math.round(Number(rf.amount ?? rf.raw_amount?.value ?? 0) * 100)
    out.push(await recordRefund(container, {
      provider, refund_id: known?.provider_refund_id ?? `medusa:${rf.id}`, amount_minor: known?.amount_minor ?? amount, order_id: orderId,
      payment_id: refs.payment_id, charge_id: refs.charge_id, medusa_refund_id: rf.id, status: known?.status ?? 'succeeded',
      reason: rf.note ?? reason ?? null, source, occurred_at: rf.created_at ? new Date(rf.created_at) : undefined,
    }))
  }
  return out
}

export interface RefundOrderInput { amount_minor?: number; reason?: string; idempotency_key?: string; actor?: string }

/** POST /admin/dr/orders/:id/refunds. Full (default) or partial; validated against what is still refundable. */
export async function refundOrder(container: any, orderId: string, input: RefundOrderInput = {}) {
  const locking = container.resolve(Modules.LOCKING)
  return locking.execute(`dr:refund:${orderId}`, async () => {
    const order = await loadOrder(container, orderId)
    if (!order) throw new DrError('order_not_found', 'order not found', 404)
    const dr = order.metadata?.dr
    if (!dr) throw new DrError('not_a_dr_order', 'order is not a DR order', 422)
    if (input.idempotency_key) {
      const [prev] = (await findLedger(container, { order_id: orderId, kind: 'refund' })).filter((r: any) => r.details?.idempotency_key === input.idempotency_key)
      if (prev) return response(container, orderId, prev)
    }
    const rows = await ensureChargeRow(container, order)
    const sum = summarizeLedger(rows)
    const amount = input.amount_minor ?? sum.refundable_minor
    if (!Number.isInteger(amount) || amount <= 0) throw new DrError('invalid_amount', 'amount_minor must be a positive integer (cents)', 422)
    if (amount > sum.refundable_minor) throw new DrError('refund_exceeds_refundable', `refundable: ${sum.refundable_minor}`, 422)
    const charge = rows.find((r: any) => r.kind === 'charge')
    const provider = charge?.provider ?? dr.payment_provider
    const pay = dr.payment_reference ? null : await orderPayment(container, orderId)
    let row: any
    if (pay) {
      const captured = (pay.captures ?? []).reduce((n: number, c: any) => n + Math.round(Number(c.amount ?? 0) * 100), 0)
      if (captured === 0 && provider === 'manual_test') await capturePaymentWorkflow(container).run({ input: { payment_id: pay.id, captured_by: input.actor } as any }) // system provider only authorizes
      else if (captured < sum.refunds_minor + amount) throw new DrError('payment_not_captured', `captured ${captured}; capture the payment before refunding`, 409)
      const before = new Set((pay.refunds ?? []).map((r: any) => r.id))
      await refundPaymentWorkflow(container).run({ input: { payment_id: pay.id, amount: amount / 100, created_by: input.actor, note: input.reason } as any })
      const recorded = await recordMedusaPaymentRefunds(container, pay.id, 'admin', input.reason)
      row = recorded.map(r => r.row).find((r: any) => r && !before.has(r.medusa_refund_id)) ?? recorded.at(-1)?.row
    } else {
      if (!charge?.provider_payment_id) throw new DrError('refund_unavailable', 'no provider charge recorded for this order', 409)
      const idem = input.idempotency_key ? `dr-refund:${orderId}:${input.idempotency_key}` : `dr-refund:${orderId}:${sum.refunds_minor}:${amount}`
      const g = await gatewayFor(provider).refund({ payment_id: charge.provider_payment_id, amount_minor: amount, idempotency_key: idem, reason: input.reason })
      row = (await recordRefund(container, { provider, refund_id: g.refund_id, amount_minor: g.amount_minor ?? amount, order_id: orderId, payment_id: charge.provider_payment_id,
        charge_id: charge.provider_charge_id, status: g.status, reason: input.reason ?? null, fee_minor: g.fee_minor ?? null, source: 'admin' })).row
    }
    if (row && input.idempotency_key && row.details?.idempotency_key !== input.idempotency_key) {
      row = await container.resolve('dr_event').updateDrPaymentLedgers({ id: row.id, details: { ...(row.details ?? {}), idempotency_key: input.idempotency_key } })
    }
    return response(container, orderId, row)
  })
}

async function response(container: any, orderId: string, row: any) {
  const s = summarizeLedger(await findLedger(container, { order_id: orderId }))
  return { order_id: orderId, refund: { refund_id: row?.provider_refund_id, amount_minor: row?.amount_minor, provider: row?.provider, status: row?.status ?? 'succeeded' }, refunded_total_minor: s.refunds_minor, refundable_minor: s.refundable_minor }
}
