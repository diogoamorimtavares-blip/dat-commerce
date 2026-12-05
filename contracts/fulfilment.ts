/**
 * Paid order → fulfilment. Medusa (owner: Commerce) pushes ONLY paid orders.
 * Phase 1: Shopify Admin `orderCreate` (financial_status paid, no customer
 * notification) on the Ritora store as the temporary OMS/fulfilment bridge,
 * so DAT Supply's existing Shopify webhook+poll mirror (`channel_orders`) and
 * the Portugal warehouse keep working unchanged.
 * Phase 2: direct insert into Supply `channel_orders` once `ritora` is a
 * `group_brands` row (datgummyos ADR).
 */
export interface FulfilmentOrder {
  external_id: string              // `medusa:${order_id}` — idempotency key on the bridge
  brand: 'ritora'
  display_id: string               // RIT-xxxxx
  placed_at: string
  is_renewal: boolean
  renewal_index: number
  currency: 'EUR'
  email: string
  shipping_address: import('./store-api').Address
  lines: { sku: string; qty: number; unit_minor: number; is_gift: boolean }[]
  shipping_minor: number
  total_minor: number
  tax_included_minor: number
  payment: { provider: string; reference: string; seller_entity?: string }
  tags: string[]                   // e.g. ["medusa", "dr", "subscription", "renewal-2"]
}
