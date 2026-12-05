import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import { enrichCharge, recordLedger, syncOrderReconciliation } from './ledger'
import { stripeChargeFinancials } from './gateway'

/** Provider ids of a Medusa payment's data (after authorization). Pure. */
export function paymentRefsFromSessionData(provider: string, d: any): { payment_id: string | null; charge_id: string | null; financials?: any } {
  if (!d) return { payment_id: null, charge_id: null }
  if (provider === 'stripe') {
    const ch = d.latest_charge
    return { payment_id: d.id ?? null, charge_id: typeof ch === 'string' ? ch : ch?.id ?? null, financials: ch && typeof ch === 'object' ? stripeChargeFinancials(ch) : undefined }
  }
  if (provider === 'paypal') return { payment_id: d.capture_id ?? null, charge_id: d.capture_id ?? null }
  if (provider === 'airwallex') return { payment_id: d.intent_id ?? null, charge_id: d.payment_id ?? null }
  return { payment_id: null, charge_id: null }
}

/** The order's captured Medusa payment (first orders). */
export async function orderPayment(container: any, orderId: string): Promise<any | null> {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ['id', 'payment_collections.payments.*', 'payment_collections.payments.refunds.*', 'payment_collections.payments.captures.*'], filters: { id: orderId } }).catch(() => ({ data: [] as any[] }))
  const payments = (data[0]?.payment_collections ?? []).flatMap((pc: any) => pc?.payments ?? []).filter((p: any) => p && !p.canceled_at)
  return payments[0] ?? null
}

export interface ChargeRecord {
  order_id: string; provider: string; amount_minor: number; payment_id?: string | null; charge_id?: string | null
  fee_minor?: number | null; net_minor?: number | null; balance_transaction_id?: string | null
  subscription_id?: string | null; seller_entity?: string | null; test?: boolean; controlled_test?: boolean; occurred_at?: Date; kind_detail: 'first_order' | 'renewal' | 'post_purchase'
}

/** Record a captured charge for an order (idempotent), then fetch fees best-effort. Never throws into the money path. */
export async function recordOrderCharge(container: any, c: ChargeRecord) {
  try {
    const provider_id = c.payment_id ?? `order:${c.order_id}`
    const { row, created } = await recordLedger(container, {
      kind: 'charge', provider: c.provider, provider_id, order_id: c.order_id, subscription_id: c.subscription_id ?? null, seller_entity: c.seller_entity ?? null,
      amount_minor: c.amount_minor, fee_minor: c.fee_minor ?? (c.provider === 'manual_test' ? 0 : null), net_minor: c.net_minor ?? null,
      provider_payment_id: c.payment_id ?? null, provider_charge_id: c.charge_id ?? null, balance_transaction_id: c.balance_transaction_id ?? null,
      status: 'captured', test: c.test, controlled_test: c.controlled_test, occurred_at: c.occurred_at, details: { source: c.kind_detail },
    })
    if (created && row.fee_minor == null) await enrichCharge(container, row)
    else await syncOrderReconciliation(container, c.order_id)
    return row
  } catch (e: any) {
    console.error('[payments] ledger charge failed', c.order_id, e?.message)
    return null
  }
}
