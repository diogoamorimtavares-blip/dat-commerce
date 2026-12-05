import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import type { LifecycleEvent } from '../../contracts/events'
import { LIFECYCLE_EVENT } from '../lib/events'
import { fulfilOrder } from '../lib/fulfilment'
/** Paid orders only (first order, renewals, post-purchase add-ons) → fulfilment outbox → DAT Supply. */
export const FULFIL_ON = ['Order Placed', 'Renewal Succeeded', 'Post Purchase Accepted']
export default async function fulfilmentHandler({ event, container }: SubscriberArgs<LifecycleEvent>) {
  const e = event.data
  if (!e.order_id || !FULFIL_ON.includes(e.name)) return
  await fulfilOrder(container, e.order_id)
}
export const config: SubscriberConfig = { event: LIFECYCLE_EVENT }
