import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { gatewayFor, type Financials } from './gateway'

/**
 * dr_payment_ledger helpers. Every charge / refund / dispute is ONE row keyed `<provider>:<kind>:<provider id>`, so the
 * same money movement seen from several places (sync response, Medusa event, provider webhook, admin retry) is recorded
 * once. order.metadata.dr.reconciliation mirrors the order's totals for anyone reading the order alone.
 */
export type LedgerKind = 'charge' | 'refund' | 'dispute'
export interface LedgerInput {
  kind: LedgerKind; provider: string; provider_id: string
  order_id?: string | null; subscription_id?: string | null; seller_entity?: string | null; currency?: string
  amount_minor: number; fee_minor?: number | null; net_minor?: number | null
  provider_payment_id?: string | null; provider_charge_id?: string | null; provider_refund_id?: string | null; provider_dispute_id?: string | null
  medusa_refund_id?: string | null; balance_transaction_id?: string | null; payout_id?: string | null
  status?: string | null; reason?: string | null; test?: boolean; controlled_test?: boolean; occurred_at?: Date; details?: Record<string, unknown> | null
}
export const refKey = (provider: string, kind: LedgerKind, id: string) => `${provider}:${kind}:${id}`
const svc = (c: any): any => c.resolve('dr_event')
const isUnique = (e: any) => /unique|duplicate|already exists/i.test(String(e?.message ?? ''))

export async function findLedger(container: any, filters: Record<string, unknown>): Promise<any[]> {
  return svc(container).listDrPaymentLedgers(filters, { order: { occurred_at: 'ASC' } })
}

/** Insert once. `created` is false when the row already existed (a replay) — callers emit side effects only when created. */
export async function recordLedger(container: any, i: LedgerInput): Promise<{ row: any; created: boolean }> {
  const ref_key = refKey(i.provider, i.kind, i.provider_id)
  const [existing] = await svc(container).listDrPaymentLedgers({ ref_key })
  if (existing) return { row: existing, created: false }
  const net = i.net_minor ?? (i.kind === 'charge' && i.fee_minor != null ? i.amount_minor - i.fee_minor : null)
  try {
    const row = await svc(container).createDrPaymentLedgers({
      ref_key, kind: i.kind, provider: i.provider, order_id: i.order_id ?? null, subscription_id: i.subscription_id ?? null, seller_entity: i.seller_entity ?? null,
      currency: (i.currency ?? 'EUR').toUpperCase(), amount_minor: Math.round(i.amount_minor), fee_minor: i.fee_minor ?? null, net_minor: net,
      provider_payment_id: i.provider_payment_id ?? null, provider_charge_id: i.provider_charge_id ?? null, provider_refund_id: i.provider_refund_id ?? null,
      provider_dispute_id: i.provider_dispute_id ?? null, medusa_refund_id: i.medusa_refund_id ?? null, balance_transaction_id: i.balance_transaction_id ?? null,
      payout_id: i.payout_id ?? null, status: i.status ?? null, reason: i.reason ?? null, test: !!i.test, controlled_test: !!i.controlled_test,
      occurred_at: i.occurred_at ?? new Date(), details: i.details ?? null,
    })
    return { row, created: true }
  } catch (e: any) {
    if (!isUnique(e)) throw e
    const [row] = await svc(container).listDrPaymentLedgers({ ref_key })
    return { row, created: false }
  }
}

export async function patchLedger(container: any, id: string, patch: Record<string, unknown>) {
  return svc(container).updateDrPaymentLedgers({ id, ...patch })
}

/** Apply provider financials (fee / net / balance transaction / payout) to a charge row; only fills what is known. */
export async function applyFinancials(container: any, row: any, f: Financials | null | undefined) {
  if (!f) return row
  const patch: Record<string, unknown> = {}
  if (f.fee_minor != null && row.fee_minor == null) { patch.fee_minor = f.fee_minor; patch.net_minor = f.net_minor ?? row.amount_minor - f.fee_minor }
  if (f.charge_id && !row.provider_charge_id) patch.provider_charge_id = f.charge_id
  if (f.balance_transaction_id && !row.balance_transaction_id) patch.balance_transaction_id = f.balance_transaction_id
  if (f.payout_id && !row.payout_id) patch.payout_id = f.payout_id
  if (!Object.keys(patch).length) return row
  return patchLedger(container, row.id, patch)
}

/** Best-effort: ask the provider for fees of a charge whose fee is still unknown. Never throws (reconciliation is not on the money path). */
export async function enrichCharge(container: any, row: any): Promise<any> {
  if (!row || row.kind !== 'charge' || row.fee_minor != null || !row.provider_payment_id) return row
  try {
    const f = await gatewayFor(row.provider).financials(row.provider_payment_id)
    const out = await applyFinancials(container, row, f)
    if (row.order_id) await syncOrderReconciliation(container, row.order_id)
    return out
  } catch (e: any) {
    console.warn('[payments] fee lookup failed', row.provider, e?.message)
    return row
  }
}

/** Totals for one order's ledger rows (pure). */
export function summarizeLedger(rows: any[]) {
  const charges = rows.filter(r => r.kind === 'charge'), refunds = rows.filter(r => r.kind === 'refund'), disputes = rows.filter(r => r.kind === 'dispute')
  const sum = (xs: any[], k: string) => xs.reduce((n, r) => n + Number(r[k] ?? 0), 0)
  const gross = sum(charges, 'amount_minor'), refunded = sum(refunds, 'amount_minor')
  const feesKnown = charges.every(r => r.fee_minor != null)
  const fees = sum(charges, 'fee_minor') + sum(refunds, 'fee_minor')
  return {
    gross_minor: gross, refunds_minor: refunded, fees_minor: charges.length && !feesKnown && fees === 0 ? null : fees,
    net_minor: gross - fees - refunded, disputed_minor: sum(disputes.filter(d => !['won', 'warning_closed'].includes(String(d.status))), 'amount_minor'),
    refundable_minor: Math.max(0, gross - refunded),
    charge_ids: [...new Set(charges.map(r => r.provider_charge_id ?? r.provider_payment_id).filter(Boolean))] as string[],
    payout_ids: [...new Set(charges.map(r => r.payout_id).filter(Boolean))] as string[],
    reconciled: charges.length > 0 && feesKnown,
  }
}

/** Mirror the ledger onto order.metadata.dr.reconciliation (charge ids, fee, net, payout, refunds). */
export async function syncOrderReconciliation(container: any, orderId: string) {
  const rows = await findLedger(container, { order_id: orderId })
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ['id', 'metadata'], filters: { id: orderId } })
  const o = data[0]
  if (!o) return
  const s = summarizeLedger(rows)
  const charge = rows.find(r => r.kind === 'charge')
  const reconciliation = {
    provider: charge?.provider ?? o.metadata?.dr?.payment_provider ?? null, payment_id: charge?.provider_payment_id ?? null, charge_ids: s.charge_ids,
    gross_minor: s.gross_minor, fee_minor: s.fees_minor, net_minor: s.net_minor, refunded_minor: s.refunds_minor, disputed_minor: s.disputed_minor,
    balance_transaction_id: charge?.balance_transaction_id ?? null, payout_ids: s.payout_ids, updated_at: new Date().toISOString(),
  }
  await container.resolve(Modules.ORDER).updateOrders(orderId, { metadata: { ...(o.metadata ?? {}), dr: { ...(o.metadata?.dr ?? {}), reconciliation } } })
}
