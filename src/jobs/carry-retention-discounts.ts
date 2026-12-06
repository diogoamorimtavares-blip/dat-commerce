import type { MedusaContainer } from '@medusajs/framework/types'
import { carryRetentionDiscounts } from '../lib/subscription-requests'

/** Re-arms a multi-cycle retention discount after each renewal (the subscription carries one next_discount_percent). */
export default async function carryRetentionDiscountsJob(container: MedusaContainer) {
  if (process.env.RENEWAL_JOB_ENABLED === 'false') return
  const touched = await carryRetentionDiscounts(container)
  if (touched.length) console.log('[retention-discounts]', JSON.stringify(touched))
}
export const config = { name: 'dr-carry-retention-discounts', schedule: '30 * * * *' }
