import { Modules } from '@medusajs/framework/utils'
import { isTestRecord } from './test-mode'
import { bridgeOrder } from './shopify-bridge'

/** Operator tooling for isolated test-order mode: list / purge / release records flagged test=true or controlled_test=true. */
export interface TestRecords { orders: any[]; subscriptions: any[]; events: any[]; carts: any[] }

export async function listTestRecords(container: any, { includeControlled = true } = {}): Promise<TestRecords> {
  const want = (x: any) => !!(x?.test || (includeControlled && x?.controlled_test))
  const orders = (await container.resolve(Modules.ORDER).listOrders({}, { select: ['id', 'display_id', 'email', 'metadata', 'created_at'], take: 5000 })).filter((o: any) => want(o.metadata) || want(o.metadata?.dr))
  const subscriptions = (await container.resolve('dr_subscription').listDrSubscriptions({}, { take: 5000 })).filter(want)
  const events = (await container.resolve('dr_event').listDrEventLogs({}, { take: 20000 })).filter((e: any) => want(e.payload))
  const carts = (await container.resolve(Modules.CART).listCarts({}, { select: ['id', 'email', 'metadata', 'completed_at'], take: 5000 })).filter((c: any) => want(c.metadata?.dr))
  return { orders, subscriptions, events, carts }
}
export const summarize = (r: TestRecords) => ({
  orders: r.orders.map((o: any) => ({ id: o.id, display_id: o.metadata?.dr?.display_id ?? o.display_id, email: o.email, kind: o.metadata?.test || o.metadata?.dr?.test ? 'test' : 'controlled_test', released: !!o.metadata?.fulfilment_release })),
  subscriptions: r.subscriptions.map((s: any) => ({ id: s.id, email: s.email, status: s.status, kind: s.test ? 'test' : 'controlled_test' })),
  events: r.events.length, carts: r.carts.length,
})

/** Deletes records. controlled_test (real money) is kept unless includeControlled — refund first. */
export async function purgeTestRecords(container: any, { includeControlled = false } = {}) {
  const r = await listTestRecords(container, { includeControlled })
  const del = { orders: 0, subscriptions: 0, events: 0, carts: 0 }
  const subs = container.resolve('dr_subscription')
  if (r.subscriptions.length) { await subs.deleteDrSubscriptions(r.subscriptions.map((s: any) => s.id)); del.subscriptions = r.subscriptions.length }
  if (r.events.length) { await container.resolve('dr_event').deleteDrEventLogs(r.events.map((e: any) => e.id)); del.events = r.events.length }
  if (r.orders.length) { await container.resolve(Modules.ORDER).deleteOrders(r.orders.map((o: any) => o.id)); del.orders = r.orders.length }
  if (r.carts.length) { await container.resolve(Modules.CART).deleteCarts(r.carts.map((c: any) => c.id)); del.carts = r.carts.length }
  return del
}

/** Explicitly release a controlled_test order to fulfilment (after you decided to ship it). test=true can never be released. */
export async function releaseControlledOrder(container: any, orderId: string) {
  const ord = container.resolve(Modules.ORDER)
  const [o] = await ord.listOrders({ id: orderId }, { select: ['id', 'metadata'] })
  if (!o) throw new Error(`order ${orderId} not found`)
  if (o.metadata?.test || o.metadata?.dr?.test) throw new Error('test=true orders can never be released to fulfilment')
  if (!o.metadata?.controlled_test && !o.metadata?.dr?.controlled_test) throw new Error('not a controlled_test order')
  await ord.updateOrders(orderId, { metadata: { ...o.metadata, fulfilment_release: new Date().toISOString() } })
  return bridgeOrder(container, orderId, true)
}
export { isTestRecord }
