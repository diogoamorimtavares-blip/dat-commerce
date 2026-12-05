import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import type { ReconciliationReport, ReconciliationRow } from '../../../contracts/payments'
import { DrError } from '../offers'
import { isTestRecord } from '../test-mode'
import { summarizeLedger } from './ledger'

/**
 * Reconciliation report core (admin route GET /admin/dr/reconciliation; the reporting stream calls reconciliationReport()).
 * Per order created in [from, to): gross, refunds, fees, net, provider, seller entity, payout ids. Test and controlled_test
 * orders are excluded. Fees are those the provider reported (null until known: Stripe immediately, PayPal on capture,
 * Airwallex at settlement).
 */
export function aggregateReconciliation(orders: any[], ledger: any[], range: { from: string; to: string }): ReconciliationReport {
  const byOrder = new Map<string, any[]>()
  for (const r of ledger) if (r.order_id) byOrder.set(r.order_id, [...(byOrder.get(r.order_id) ?? []), r])
  const rows: ReconciliationRow[] = []
  for (const o of orders) {
    const dr = o.metadata?.dr ?? {}
    if (!dr.brand && !dr.offer) continue // not a DR order
    if (isTestRecord(o.metadata) || isTestRecord(dr)) continue
    const lr = (byOrder.get(o.id) ?? []).filter(r => !r.test && !r.controlled_test && !['failed', 'canceled', 'cancelled'].includes(String(r.status)))
    const s = summarizeLedger(lr)
    const charged = lr.some(r => r.kind === 'charge')
    const gross = charged ? s.gross_minor : Number(dr.total_minor ?? Math.round(Number(o.total ?? 0) * 100))
    const fees = charged ? s.fees_minor : null
    rows.push({
      order_id: o.id, display_id: dr.display_id ?? null, created_at: new Date(o.created_at).toISOString(), provider: lr.find(r => r.kind === 'charge')?.provider ?? dr.payment_provider ?? null,
      seller_entity: lr.find(r => r.kind === 'charge')?.seller_entity ?? dr.seller_entity ?? null, currency: 'EUR', is_renewal: !!dr.is_renewal, subscription_id: dr.subscription_id ?? null,
      gross_minor: gross, refunds_minor: s.refunds_minor, fees_minor: fees, net_minor: gross - (fees ?? 0) - s.refunds_minor, disputed_minor: s.disputed_minor,
      charge_ids: s.charge_ids, payout_ids: s.payout_ids, reconciled: charged && s.reconciled,
    })
  }
  rows.sort((a, b) => a.created_at.localeCompare(b.created_at))
  const zero = () => ({ orders: 0, gross_minor: 0, refunds_minor: 0, fees_minor: 0, net_minor: 0 })
  const add = (t: any, r: ReconciliationRow) => { t.orders++; t.gross_minor += r.gross_minor; t.refunds_minor += r.refunds_minor; t.fees_minor += r.fees_minor ?? 0; t.net_minor += r.net_minor }
  const totals = { ...zero(), disputed_minor: 0 }, by_provider: Record<string, any> = {}, by_entity: Record<string, any> = {}
  for (const r of rows) {
    add(totals, r); totals.disputed_minor += r.disputed_minor
    add((by_provider[r.provider ?? 'unknown'] ??= zero()), r)
    add((by_entity[r.seller_entity ?? 'unassigned'] ??= zero()), r)
  }
  return { from: range.from, to: range.to, rows, totals, by_provider, by_entity }
}

const parseDate = (v: unknown, field: string, fallback?: Date): Date => {
  if (v === undefined || v === null || v === '') { if (fallback) return fallback; throw new DrError('invalid_range', `${field} is required (YYYY-MM-DD or ISO)`, 400) }
  const d = new Date(String(v))
  if (isNaN(+d)) throw new DrError('invalid_range', `${field} is not a date`, 400)
  return d
}

export async function reconciliationReport(container: any, range: { from?: unknown; to?: unknown }): Promise<ReconciliationReport> {
  const from = parseDate(range.from, 'from'), to = parseDate(range.to, 'to', new Date())
  if (to <= from) throw new DrError('invalid_range', 'to must be after from', 400)
  if (+to - +from > 400 * 86_400_000) throw new DrError('invalid_range', 'range is limited to 400 days', 400)
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const orders: any[] = []
  for (let skip = 0; ; skip += 500) {
    const { data } = await q.graph({ entity: 'order', fields: ['id', 'created_at', 'total', 'metadata'], filters: { created_at: { $gte: from, $lt: to } }, pagination: { skip, take: 500, order: { created_at: 'ASC' } } })
    orders.push(...data)
    if (data.length < 500) break
  }
  const ids = orders.map(o => o.id)
  const ledger: any[] = []
  const svc: any = container.resolve('dr_event')
  for (let i = 0; i < ids.length; i += 500) ledger.push(...(await svc.listDrPaymentLedgers({ order_id: ids.slice(i, i + 500) })))
  return aggregateReconciliation(orders, ledger, { from: from.toISOString(), to: to.toISOString() })
}
