import { FULFILMENT_SCHEMA, type FulfilmentOrder } from '../../../contracts/fulfilment'
import { DEFAULT_BRAND, brandDisplayId, getBrand } from '../brand'
import { SERVICE_SKUS } from '../../../contracts/offer'
import { activeSku } from '../formula'

const minor = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : new Date(0).toISOString())

/** Medusa order (query.graph shape) → FulfilmentOrder. Pure. Only orders carrying `metadata.dr` (DR checkout) are fulfilment orders. */
export function buildFulfilmentOrder(o: any): FulfilmentOrder {
  const d = o.metadata?.dr ?? {}
  const brandKey: string = d.brand ?? DEFAULT_BRAND
  const brand = getBrand(brandKey)
  const a = o.shipping_address ?? {}
  // service lines (shipping protection) are paid on the order but are not goods: never sent to the warehouse
  const lines = (o.items ?? []).filter((i: any) => !SERVICE_SKUS.includes(i.variant_sku ?? i.metadata?.sku)).map((i: any) => ({
    external_line_id: String(i.id ?? `${i.variant_sku}:${i.unit_price}`),
    // only the active formula is produced: an F1 line ships as the product's active SKU (ordered_sku keeps what was sold)
    sku: activeSku(i.variant_sku), ...(activeSku(i.variant_sku) !== i.variant_sku ? { ordered_sku: i.variant_sku } : {}), title: i.title ?? i.product_title ?? undefined,
    qty: Number(i.quantity), unit_minor: minor(i.unit_price), is_gift: !!i.metadata?.is_gift || Number(i.unit_price) === 0,
  }))
  const sub = d.offer?.purchase === 'subscription' || d.is_renewal
  // one-click post-purchase add-on: same parcel as the parent order (no extra postage)
  const shipWith = d.post_purchase === true && d.parent_order_id ? `medusa:${d.parent_order_id}` : null
  return {
    schema: FULFILMENT_SCHEMA,
    external_id: `medusa:${o.id}`,
    brand: brandKey,
    channel_key: brand.fulfilment.supply_channel_key,
    store_domain: brand.fulfilment.supply_store_domain,
    display_id: d.display_id ?? brandDisplayId(o.display_id, brandKey),
    placed_at: iso(o.created_at),
    updated_at: iso(o.updated_at ?? o.created_at),
    cancelled_at: o.canceled_at ? iso(o.canceled_at) : null,
    is_renewal: !!d.is_renewal,
    renewal_index: d.renewal_index ?? 0,
    subscription_id: d.subscription_id ?? null,
    market: d.market ?? (a.country_code ?? '').toLowerCase(),
    currency: String(o.currency_code ?? 'eur').toUpperCase(),
    email: o.email,
    customer_id: o.customer_id ?? null,
    shipping_address: {
      first_name: a.first_name, last_name: a.last_name, address_1: a.address_1, ...(a.address_2 ? { address_2: a.address_2 } : {}),
      city: a.city, postal_code: a.postal_code, ...(a.province ? { province: a.province } : {}),
      country_code: (a.country_code ?? '').toLowerCase(), ...(a.phone ? { phone: a.phone } : {}),
    },
    lines,
    shipping_minor: minor(o.shipping_total),
    discount_minor: minor(o.discount_total),
    total_minor: d.total_minor ?? minor(o.total),
    tax_included_minor: d.tax_included_minor ?? 0,
    payment: {
      provider: d.payment_provider ?? 'unknown',
      reference: d.payment_reference ?? d.payment_method_ref ?? 'unknown',
      ...(d.seller_entity ? { seller_entity: d.seller_entity } : {}),
    },
    ...(shipWith ? { ship_with_external_id: shipWith } : {}),
    tags: ['dat-commerce', 'dr', ...(sub ? ['subscription'] : []), ...(d.is_renewal ? [`renewal-${d.renewal_index}`] : []),
      ...(shipWith ? ['post-purchase', `ship-with:${d.parent_display_id ?? d.parent_order_id}`] : [])],
  }
}

/** Refuses what Supply could not ship: Supply would reject it permanently anyway, so the outbox marks it dead at once. */
export function fulfilmentProblems(f: FulfilmentOrder): string[] {
  const p: string[] = []
  const a = f.shipping_address
  if (!a?.address_1 || !a.city || !a.country_code || !a.postal_code) p.push('no shippable address')
  if (!f.lines.length) p.push('no lines')
  if (f.lines.some(l => !l.sku)) p.push('a line has no SKU')
  if (f.lines.some(l => !(l.qty > 0))) p.push('a line has no quantity')
  if (!f.email) p.push('no email')
  return p
}
