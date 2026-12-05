import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import type { LifecycleEvent } from '../../contracts/events'
import { LIFECYCLE_EVENT } from '../lib/events'
import { bridgeOrder } from '../lib/shopify-bridge'
/** Paid orders only: first order, renewals, post-purchase add-ons. */
export default async function shopifyBridgeHandler({ event, container }: SubscriberArgs<LifecycleEvent>) {
  const e = event.data
  if (!e.order_id || !['Order Placed', 'Renewal Succeeded', 'Post Purchase Accepted'].includes(e.name)) return
  await bridgeOrder(container, e.order_id)
}
export const config: SubscriberConfig = { event: LIFECYCLE_EVENT }
