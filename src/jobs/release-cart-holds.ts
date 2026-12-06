import type { MedusaContainer } from '@medusajs/framework/types'
import { releaseLapsedHolds } from '../lib/reservation'

/** Checkout holds (10-minute inventory reservations) of abandoned sessions: release them once lapsed (worker mode, every minute). */
export default async function releaseCartHolds(container: MedusaContainer) {
  if (process.env.DR_RELEASE_HOLDS_JOB_ENABLED === 'false') return
  const released = await releaseLapsedHolds(container)
  if (released.length) console.log('[cart-holds] released', released.length)
}
export const config = { name: 'dr-release-cart-holds', schedule: '* * * * *' }
