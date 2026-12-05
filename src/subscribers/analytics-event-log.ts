import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import type { LifecycleEvent } from '../../contracts/events'
import { LIFECYCLE_EVENT } from '../lib/events'
/** Warehouse source: every lifecycle event once, into dr_event_log (event_id+name unique). */
export default async function analyticsEventLogHandler({ event, container }: SubscriberArgs<LifecycleEvent>) {
  const e = event.data
  const svc: any = container.resolve('dr_event')
  const [dup] = await svc.listDrEventLogs({ event_id: e.event_id, name: e.name })
  if (dup) return
  await svc.createDrEventLogs({
    event_id: e.event_id, name: e.name, brand: e.brand, market: e.market, order_id: e.order_id ?? null, subscription_id: e.subscription_id ?? null,
    attribution_id: e.attribution_id ?? null, value_minor: e.value_minor ?? null, occurred_at: new Date(e.occurred_at), payload: e as any,
  }).catch((err: any) => { if (!/unique|duplicate/i.test(err.message)) throw err })
}
export const config: SubscriberConfig = { event: LIFECYCLE_EVENT }
