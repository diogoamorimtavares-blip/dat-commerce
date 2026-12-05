import type { MedusaContainer } from '@medusajs/framework/types'
import { runRenewals } from '../lib/subscriptions'

/** Renewal + dunning tick (worker mode). Hourly; per-subscription idempotency lives in the charge key. */
export default async function renewSubscriptions(container: MedusaContainer) {
  if (process.env.RENEWAL_JOB_ENABLED === 'false') return
  const r = await runRenewals(container, new Date())
  if (r.charged.length || r.failed.length || r.cancelled.length || r.reminded.length) console.log('[renewals]', JSON.stringify(r))
}
export const config = { name: 'dr-renew-subscriptions', schedule: '0 * * * *' }
