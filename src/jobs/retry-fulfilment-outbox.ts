import type { MedusaContainer } from '@medusajs/framework/types'
import { drainFulfilmentOutbox } from '../lib/fulfilment'

/** Fulfilment outbox retry tick (worker mode): pending rows due + held rows (picked up when a brand flips to supply). */
export default async function retryFulfilmentOutbox(container: MedusaContainer) {
  if (process.env.FULFILMENT_OUTBOX_JOB_ENABLED === 'false') return
  const r = await drainFulfilmentOutbox(container)
  if (r.sent || r.dead || r.pending) console.log('[fulfilment-outbox]', JSON.stringify(r))
}
export const config = { name: 'dr-retry-fulfilment-outbox', schedule: '* * * * *' }
