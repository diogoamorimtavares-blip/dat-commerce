import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { RESERVATION_MINUTES } from '../../contracts/store-api'
import { DrError } from './offers'

/**
 * Real cart hold (owner 2026-12-06): while a buyer is on the checkout, every stocked line is held with a Medusa inventory
 * RESERVATION (reserved_quantity on the warehouse level, so the stock cannot be sold twice), and the session keeps its
 * quoted offer version (price lock). Ten minutes, sliding on each update. Our holds carry `created_by = HOLD_CREATED_BY`
 * and `metadata.expires_at`; the `release-cart-holds` job deletes lapsed ones, and the session releases its own on the next
 * quote (then re-prices from the current offer version) and right before the cart is completed (Medusa then reserves for
 * the ORDER line items itself — never a double reservation).
 */
export const HOLD_CREATED_BY = 'dr_checkout_hold'
export const holdMs = () => Number(process.env.DR_RESERVATION_MINUTES ?? RESERVATION_MINUTES) * 60_000
export const holdExpiry = (now = new Date()) => new Date(now.getTime() + holdMs())

export interface CartHold { ids: string[]; expires_at: string }
export const isLapsed = (h: CartHold | null | undefined, now = new Date()) => !!h && new Date(h.expires_at).getTime() <= now.getTime()

const inv = (c: any) => c.resolve(Modules.INVENTORY)

/** Inventory items (× required_quantity) behind the lines; variants without inventory management (service SKUs) are skipped. */
async function stockNeeds(container: any, lines: { sku: string; qty: number }[]): Promise<Map<string, number>> {
  const skus = [...new Set(lines.map(l => l.sku))]
  if (!skus.length) return new Map()
  const { data } = await container.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: 'variant', fields: ['id', 'sku', 'manage_inventory', 'inventory_items.inventory_item_id', 'inventory_items.required_quantity'], filters: { sku: skus },
  })
  const bySku = new Map<string, any>(data.map((v: any) => [v.sku, v]))
  const need = new Map<string, number>()
  for (const l of lines) {
    const v = bySku.get(l.sku)
    if (!v?.manage_inventory) continue
    for (const ii of v.inventory_items ?? []) {
      if (!ii?.inventory_item_id) continue
      need.set(ii.inventory_item_id, (need.get(ii.inventory_item_id) ?? 0) + l.qty * Number(ii.required_quantity ?? 1))
    }
  }
  return need
}

/** Hold every stocked line until `expires_at`. Out of stock → 409 `out_of_stock` (nothing is held). */
export async function placeHold(container: any, cartId: string, lines: { sku: string; qty: number }[], expires_at: Date): Promise<CartHold> {
  const svc = inv(container)
  const rows: any[] = []
  for (const [itemId, qty] of await stockNeeds(container, lines)) {
    const levels: any[] = await svc.listInventoryLevels({ inventory_item_id: itemId })
    let chosen: string | null = null
    for (const lvl of levels) if (await svc.confirmInventory(itemId, [lvl.location_id], qty)) { chosen = lvl.location_id; break }
    if (!chosen) throw new DrError('out_of_stock', 'not enough stock to hold this order', 409)
    rows.push({ inventory_item_id: itemId, location_id: chosen, quantity: qty, created_by: HOLD_CREATED_BY, external_id: `drhold:${cartId}`, description: `checkout hold ${cartId}`, metadata: { cart_id: cartId, expires_at: expires_at.toISOString() } })
  }
  const created = rows.length ? await svc.createReservationItems(rows) : []
  return { ids: created.map((r: any) => r.id), expires_at: expires_at.toISOString() }
}

/** Slide an active hold. Returns null when a reservation is gone (the release job already lapsed it). */
export async function extendHold(container: any, hold: CartHold, expires_at: Date): Promise<CartHold | null> {
  if (!hold.ids.length) return { ids: [], expires_at: expires_at.toISOString() }
  const svc = inv(container)
  const live: any[] = await svc.listReservationItems({ id: hold.ids })
  if (live.length !== hold.ids.length) return null
  await svc.updateReservationItems(live.map(r => ({ id: r.id, metadata: { ...(r.metadata ?? {}), expires_at: expires_at.toISOString() } })))
  return { ids: hold.ids, expires_at: expires_at.toISOString() }
}

/** Release (idempotent: ids already released are ignored). */
export async function releaseHold(container: any, hold: CartHold | null | undefined): Promise<void> {
  if (!hold?.ids?.length) return
  const svc = inv(container)
  const live: any[] = await svc.listReservationItems({ id: hold.ids, created_by: HOLD_CREATED_BY })
  if (live.length) await svc.deleteReservationItems(live.map(r => r.id))
}

/** Job: release every lapsed checkout hold (abandoned sessions). Returns the released reservation ids. */
export async function releaseLapsedHolds(container: any, now = new Date()): Promise<string[]> {
  const svc = inv(container)
  const all: any[] = await svc.listReservationItems({ created_by: HOLD_CREATED_BY }, { take: 5000 })
  const lapsed = all.filter(r => { const at = r.metadata?.expires_at; return !at || new Date(at).getTime() <= now.getTime() }).map(r => r.id)
  if (lapsed.length) await svc.deleteReservationItems(lapsed)
  return lapsed
}
