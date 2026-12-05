import type { MedusaContainer } from '@medusajs/framework/types'
import { enrichCharge } from '../lib/payments/ledger'

/** Hourly: fill provider fees still unknown on recent charges (Airwallex settles later; a missed charge.updated on Stripe). */
export default async function reconcilePayments(container: MedusaContainer) {
  const svc: any = container.resolve('dr_event')
  const since = new Date(Date.now() - 45 * 86_400_000)
  const rows = await svc.listDrPaymentLedgers({ kind: 'charge', fee_minor: null, occurred_at: { $gte: since } }, { take: 200 })
  for (const r of rows) if (r.provider !== 'manual_test') await enrichCharge(container, r)
}
export const config = { name: 'dr-reconcile-payments', schedule: '17 * * * *' }
