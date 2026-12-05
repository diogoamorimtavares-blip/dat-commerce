import type { ShipmentNotice } from '../../../contracts/fulfilment'

export interface ShipmentRecord extends ShipmentNotice { received_at: string }

/** Validates a Supply shipment notice. Returns problems (empty = ok). */
export function shipmentProblems(n: any): string[] {
  const p: string[] = []
  if (!n || typeof n !== 'object') return ['body must be an object']
  if (typeof n.external_id !== 'string' || !n.external_id.startsWith('medusa:')) p.push('external_id must be medusa:<order_id>')
  if (typeof n.shipment_id !== 'string' || !n.shipment_id) p.push('shipment_id required')
  if (!['shipped', 'delivered', 'cancelled'].includes(n.status)) p.push('status must be shipped|delivered|cancelled')
  if (!Array.isArray(n.tracking_numbers) || n.tracking_numbers.some((t: unknown) => typeof t !== 'string')) p.push('tracking_numbers must be string[]')
  return p
}

/**
 * Merges a notice into order.metadata.fulfilment (idempotent per shipment_id; a later status replaces an earlier one,
 * never the reverse). `changed` false = replay. `newlyShipped` true only the first time a shipment becomes shipped/delivered
 * (that is when 'Order Fulfilled' is emitted, once).
 */
export function applyShipmentNotice(metadata: Record<string, any> | null | undefined, n: ShipmentNotice, now = new Date()) {
  const rank = { cancelled: 0, shipped: 1, delivered: 2 } as const
  const ful = { ...(metadata?.fulfilment ?? {}) }
  const shipments: ShipmentRecord[] = [...(ful.shipments ?? [])]
  const i = shipments.findIndex(s => s.shipment_id === n.shipment_id)
  const prev = i >= 0 ? shipments[i] : null
  const same = prev && prev.status === n.status && JSON.stringify(prev.tracking_numbers) === JSON.stringify(n.tracking_numbers)
  if (same) return { metadata: metadata ?? {}, changed: false, newlyShipped: false }
  if (prev && prev.status !== 'cancelled' && n.status !== 'cancelled' && rank[n.status] < rank[prev.status]) return { metadata: metadata ?? {}, changed: false, newlyShipped: false }
  const rec: ShipmentRecord = { ...n, received_at: now.toISOString() }
  if (i >= 0) shipments[i] = rec; else shipments.push(rec)
  const live = shipments.filter(s => s.status !== 'cancelled')
  ful.shipments = shipments
  ful.status = !live.length ? 'unfulfilled' : live.every(s => s.status === 'delivered') ? 'delivered' : 'shipped'
  const newlyShipped = n.status !== 'cancelled' && (!prev || prev.status === 'cancelled')
  return { metadata: { ...(metadata ?? {}), fulfilment: ful }, changed: true, newlyShipped }
}

/** 'Order Fulfilled' tracking fields from a shipment notice — only what Supply actually sent (first tracking number). */
export function trackingOf(n: Pick<ShipmentNotice, 'tracking_url' | 'tracking_numbers' | 'carrier'>): { url?: string; number?: string; carrier?: string } | undefined {
  const t = {
    ...(n.tracking_url ? { url: n.tracking_url } : {}),
    ...(n.tracking_numbers?.find(Boolean) ? { number: n.tracking_numbers.find(Boolean) } : {}),
    ...(n.carrier ? { carrier: n.carrier } : {}),
  }
  return Object.keys(t).length ? t : undefined
}
