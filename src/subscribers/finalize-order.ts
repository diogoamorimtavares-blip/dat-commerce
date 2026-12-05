import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import { finalizeOrder } from '../lib/checkout'
/** Safety net: finalizes DR orders completed outside the /complete route (e.g. webhook-driven). Idempotent. */
export default async function finalizeOrderHandler({ event, container }: SubscriberArgs<{ id: string }>) {
  await finalizeOrder(container, event.data.id).catch(e => console.error('[finalize-order]', e.message))
}
export const config: SubscriberConfig = { event: 'order.placed' }
