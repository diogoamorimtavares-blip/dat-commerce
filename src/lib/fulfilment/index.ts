import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import { getBrand } from '../brand'
import { isFulfilmentExcluded } from '../test-mode'
import { adapterFor } from './adapters'
import { medusaOutboxStore } from './medusa-store'
import { dispatch, drain, enqueue } from './outbox'
import { buildFulfilmentOrder } from './order'

export * from './adapters'
export * from './order'
export * from './outbox'

const ORDER_FIELDS = ['id', 'display_id', 'email', 'customer_id', 'currency_code', 'created_at', 'updated_at', 'canceled_at', 'total', 'shipping_total', 'discount_total', 'metadata', 'shipping_address.*', 'items.*']

/** Paid order → outbox → (brand target) Supply. Returns the outbox row; null for non-DR and excluded test orders. Never throws on transport errors. */
export async function fulfilOrder(container: any, orderId: string) {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ORDER_FIELDS, filters: { id: orderId } })
  const o = data[0]
  if (!o?.metadata?.dr) return null
  // test orders never; controlled_test only once released (metadata.fulfilment_release) — commerce stream's single guard
  if (isFulfilmentExcluded(o)) { console.log(`[fulfilment] skip ${o.id}: test / unreleased controlled_test order`); return null }
  const f = buildFulfilmentOrder(o)
  const store = medusaOutboxStore(container)
  const row = await enqueue(store, f, o.id, getBrand(f.brand).fulfilment.target)
  const out = await dispatch(store, row, adapterFor(f.brand))
  console.log(`[fulfilment] ${f.external_id} ${f.display_id} → ${out.target}: ${out.status}${out.last_error ? ` (${out.last_error})` : ''}`)
  return out
}

export async function drainFulfilmentOutbox(container: any, now = new Date()) {
  return drain(medusaOutboxStore(container), b => adapterFor(b), now)
}
