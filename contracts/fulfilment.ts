/**
 * Paid order → fulfilment. Medusa (owner: Commerce) pushes ONLY paid orders, directly to DAT Supply
 * (owner of fulfilment, stock, reservations, warehouse, carrier and tracking — datgummyos doctrine 7).
 * There is no Shopify in this path for any DAT Commerce brand.
 *
 * Transport: `POST {SUPPLY_INGEST_URL}` (Supply route `POST /api/channel/ingest/dat-commerce`), body = FulfilmentOrder,
 * headers `X-DAT-Timestamp` (unix seconds), `X-DAT-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>`,
 * `Idempotency-Key: <external_id>`. Supply stores it in `channel_orders` (channel 'dat_commerce',
 * store_domain = `store_domain` below = `sales_channels.external_ref`) idempotently on (store_domain, external_id).
 * Answers: 200/201 { channel_order_id, created } · 409 already stored (treated as success) · 400/422 permanent ·
 * 401/403 auth (retried: usually a rotated secret) · 408/429/5xx retried.
 *
 * Supply → Medusa (tracking): `POST {MEDUSA}/hooks/supply/shipments`, body = ShipmentNotice, same signature scheme.
 */
export const FULFILMENT_SCHEMA = 'dat.fulfilment_order.v1' as const

export interface FulfilmentAddress {
  first_name: string; last_name: string; address_1: string; address_2?: string
  city: string; postal_code: string; province?: string
  country_code: string             // ISO-3166 alpha-2, lower-case
  phone?: string
}

export interface FulfilmentLine {
  external_line_id: string         // Medusa line item id (stable across re-sends)
  sku: string                      // = Supply channel_sku_map.external_sku → warehouse_skus.sku — the pouch that SHIPS: the product's active formula SKU
  /** Set when the order line was sold under another formula SKU (e.g. an F1 subscription renewing after Formula 2 went live). */
  ordered_sku?: string
  title?: string
  qty: number
  unit_minor: number
  is_gift: boolean
}

export interface FulfilmentOrder {
  schema: typeof FULFILMENT_SCHEMA
  external_id: string              // `medusa:${order_id}` — idempotency key in Supply
  brand: string                    // group_brands.key (e.g. 'ritora')
  channel_key: string              // sales_channels.key (e.g. 'ritora_dat_commerce')
  store_domain: string             // sales_channels.external_ref (e.g. 'dat-commerce:ritora')
  display_id: string               // RIT-xxxxx
  placed_at: string
  updated_at: string               // ordering key: an older state never overwrites a newer one
  cancelled_at?: string | null
  is_renewal: boolean
  renewal_index: number
  subscription_id?: string | null
  market: string
  currency: string                 // ISO-4217 upper-case, e.g. 'EUR'
  email: string
  customer_id?: string | null
  shipping_address: FulfilmentAddress
  lines: FulfilmentLine[]
  shipping_minor: number
  discount_minor: number
  total_minor: number
  tax_included_minor: number
  payment: { provider: string; reference: string; seller_entity?: string }
  /** One-click post-purchase add-on order (2026-12-06): pack it in the SAME parcel as this parent order (`medusa:<parent order id>`),
   *  no extra postage (the add-on order's shipping_minor is 0). Also tagged `post-purchase` + `ship-with:<parent display id>`. */
  ship_with_external_id?: string
  tags: string[]                   // e.g. ["dat-commerce", "dr", "subscription", "renewal-2"]
}

/** Supply → Medusa when a parcel leaves (or is cancelled). Idempotent on (external_id, shipment_id). */
export interface ShipmentNotice {
  external_id: string              // the FulfilmentOrder.external_id
  shipment_id: string              // Supply shipments.id
  status: 'shipped' | 'delivered' | 'cancelled'
  carrier?: string
  tracking_numbers: string[]
  tracking_url?: string
  shipped_at?: string
  lines?: { sku: string; qty: number }[]
}
