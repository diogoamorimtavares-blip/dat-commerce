import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import type { LifecycleEvent } from '../../contracts/events'
import { LIFECYCLE_EVENT } from '../lib/events'
import { fulfilOrder } from '../lib/fulfilment'
import { isTestRecord } from '../lib/test-mode'
/** Paid orders only (first order, renewals, post-purchase add-ons) → fulfilment outbox → DAT Supply. */
export const FULFIL_ON = ['Order Placed', 'Renewal Succeeded', 'Post Purchase Accepted']
export default async function fulfilmentHandler({ event, container }: SubscriberArgs<LifecycleEvent>) {
  const e = event.data
  if (!e.order_id || !FULFIL_ON.includes(e.name)) return
  if (isTestRecord(e)) { console.log(`[fulfilment] skip ${e.order_id}: test order`); return } // test / controlled_test never reach fulfilment on the event; release goes through releaseControlledOrder
  await fulfilOrder(container, e.order_id)
}
export const config: SubscriberConfig = { event: LIFECYCLE_EVENT }
