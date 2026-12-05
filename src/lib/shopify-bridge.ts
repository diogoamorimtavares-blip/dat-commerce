import { createHash } from 'node:crypto'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import type { FulfilmentOrder } from '../../contracts/fulfilment'
import { brandDisplayId } from './brand'

/**
 * Paid order → Shopify Admin `orderCreate` (externally paid, no receipt, no customer notification). Ported from
 * datsites src/direct-response/shopify/{order-input,order-adapter}.ts. Mode via SHOPIFY_BRIDGE_MODE=dry_run|live (default dry_run).
 * The store is configuration only (SHOPIFY_STORE_DOMAIN) — this code NEVER chooses a store.
 */
/** Ritora's Shopify store (owner-confirmed 2026-12-05). TuttiBear's store is refused outright. */
export const DEFAULT_BRIDGE_SHOP = 'bjfgfa-xk.myshopify.com'
const FORBIDDEN_SHOPS = ['dv1bk5-h9']
export function bridgeShop(): string {
  const shop = (process.env.SHOPIFY_BRIDGE_SHOP || process.env.SHOPIFY_STORE_DOMAIN || DEFAULT_BRIDGE_SHOP).trim().toLowerCase()
  if (FORBIDDEN_SHOPS.some(f => shop.includes(f))) throw new Error(`refusing Shopify store ${shop}: it belongs to TuttiBear, not Ritora`)
  return shop
}
export const bridgeMode = () => (process.env.SHOPIFY_BRIDGE_MODE === 'live' ? 'live' : 'dry_run')
const money = (minor: number) => ({ shopMoney: { amount: (minor / 100).toFixed(2), currencyCode: 'EUR' } })
/** Deterministic, collision-safe (hash, not truncation) lookup tag, <= 40 chars. */
const tag = (id: string) => `medusa-${createHash('sha1').update(id).digest('hex').slice(0, 20)}`

export function buildFulfilmentOrder(o: any): FulfilmentOrder {
  const d = o.metadata?.dr ?? {}
  const a = o.shipping_address ?? {}
  const lines = (o.items ?? []).map((i: any) => ({ sku: i.variant_sku, qty: Number(i.quantity), unit_minor: Math.round(Number(i.unit_price) * 100), is_gift: false }))
  const shipping = Math.round(Number(o.shipping_total ?? 0) * 100)
  const total = Math.round(Number(o.total) * 100)
  const tags = ['medusa', 'dr', ...(d.offer?.purchase === 'subscription' || d.is_renewal ? ['subscription'] : []), ...(d.is_renewal ? [`renewal-${d.renewal_index}`] : [])]
  return {
    external_id: `medusa:${o.id}`, brand: 'ritora', display_id: d.display_id ?? brandDisplayId(o.display_id), placed_at: new Date(o.created_at).toISOString(),
    is_renewal: !!d.is_renewal, renewal_index: d.renewal_index ?? 0, currency: 'EUR', email: o.email,
    shipping_address: { first_name: a.first_name, last_name: a.last_name, address_1: a.address_1, address_2: a.address_2 ?? undefined, city: a.city, postal_code: a.postal_code, province: a.province ?? undefined, country_code: (a.country_code ?? '').toLowerCase(), phone: a.phone ?? undefined },
    lines, shipping_minor: shipping, total_minor: total, tax_included_minor: d.tax_included_minor ?? 0,
    payment: { provider: d.payment_provider ?? 'unknown', seller_entity: d.seller_entity ?? undefined, reference: d.payment_reference ?? d.payment_method_ref ? 'captured' : 'unknown' }, tags,
  }
}

/** Pure payload builder. Shopify total must equal what was charged: shipping line absorbs rounding. */
export function buildOrderCreateVariables(f: FulfilmentOrder, variantGids: Record<string, string> = {}) {
  const a = f.shipping_address
  if (!a.address_1 || !a.city || !a.country_code) throw new Error(`order ${f.external_id} has no shippable address`)
  if (!f.lines.length) throw new Error(`order ${f.external_id} has no lines`)
  const goods = f.lines.reduce((n, l) => n + l.qty * l.unit_minor, 0)
  const shippingLine = Math.max(0, f.total_minor - goods)
  const addr = { firstName: a.first_name, lastName: a.last_name, address1: a.address_1, ...(a.address_2 ? { address2: a.address_2 } : {}), city: a.city, countryCode: a.country_code.toUpperCase(), zip: a.postal_code, ...(a.province ? { province: a.province } : {}), ...(a.phone ? { phone: a.phone } : {}) }
  return {
    order: {
      email: f.email, currency: 'EUR', financialStatus: 'PAID', processedAt: f.placed_at,
      note: `Medusa order ${f.display_id} (${f.external_id}) — paid outside Shopify via ${f.payment.provider}. Do not re-charge.`,
      tags: [tag(f.external_id), 'medusa', ...f.tags.filter(t => t !== 'medusa')], sourceIdentifier: f.external_id,
      lineItems: f.lines.map(l => variantGids[l.sku]
        ? { variantId: variantGids[l.sku], quantity: l.qty, priceSet: money(l.unit_minor) }
        : { title: l.sku, sku: l.sku, quantity: l.qty, priceSet: money(l.unit_minor), requiresShipping: true }),
      shippingAddress: addr, billingAddress: addr,
      ...(shippingLine > 0 ? { shippingLines: [{ title: 'Shipping', priceSet: money(shippingLine) }] } : {}),
      ...(f.total_minor > 0 ? { transactions: [{ kind: 'SALE', status: 'SUCCESS', gateway: f.payment.provider, amountSet: money(f.total_minor) }] } : {}),
      metafields: [
        { namespace: 'dat_commerce', key: 'external_id', type: 'single_line_text_field', value: f.external_id },
        { namespace: 'dat_commerce', key: 'display_id', type: 'single_line_text_field', value: f.display_id },
        ...(f.payment.seller_entity ? [{ namespace: 'dat_commerce', key: 'seller_entity', type: 'single_line_text_field', value: f.payment.seller_entity }] : []),
        { namespace: 'dat_commerce', key: 'total_minor', type: 'single_line_text_field', value: String(f.total_minor) },
      ],
    },
    options: { inventoryBehaviour: 'DECREMENT_OBLIGATORY', sendReceipt: false, sendFulfillmentReceipt: false },
  }
}

async function gql(query: string, variables: any) {
  const domain = bridgeShop(), token = process.env.SHOPIFY_ADMIN_TOKEN
  if (!token) throw new Error('SHOPIFY_ADMIN_TOKEN required for live bridge')
  const r = await fetch(`https://${domain}/admin/api/${process.env.SHOPIFY_API_VERSION ?? '2025-10'}/graphql.json`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }) })
  const j: any = await r.json()
  if (!r.ok || j.errors) throw new Error(`shopify ${r.status}: ${JSON.stringify(j.errors ?? j).slice(0, 300)}`)
  return j.data
}

/** Sends (or dry-runs) one order. Idempotent: skips when the order already carries bridge.status = sent|dry_run; live also looks up the tag first. */
export async function bridgeOrder(container: any, orderId: string, force = false) {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ['id', 'display_id', 'email', 'created_at', 'total', 'shipping_total', 'metadata', 'shipping_address.*', 'items.*'], filters: { id: orderId } })
  const o = data[0]
  if (!o?.metadata?.dr) return null
  const prev = o.metadata.bridge
  if (!force && prev && (prev.status === 'sent' || prev.status === 'dry_run')) return prev
  const f = buildFulfilmentOrder(o)
  let bridge: any
  try {
    const shop = bridgeShop() // guard runs in dry_run too
    if (bridgeMode() === 'dry_run') {
      bridge = { status: 'dry_run', mode: 'dry_run', shop, external_id: f.external_id, at: new Date().toISOString(), payload: buildOrderCreateVariables(f) }
      console.log(`[shopify-bridge:dry_run] ${f.external_id} ${f.display_id} total=${f.total_minor}`)
    } else {
      const found = await gql(`query($q:String!){orders(first:1,query:$q){edges{node{id name}}}}`, { q: `tag:${tag(f.external_id)}` })
      const hit = found.orders.edges[0]?.node
      if (hit) bridge = { status: 'sent', mode: 'live', external_id: f.external_id, shopify_order_id: hit.id, shopify_name: hit.name, adopted: true, at: new Date().toISOString() }
      else {
        const gids: Record<string, string> = {}
        for (const l of f.lines) {
          const v = await gql(`query($q:String!){productVariants(first:1,query:$q){edges{node{id}}}}`, { q: `sku:${l.sku}` })
          if (v.productVariants.edges[0]) gids[l.sku] = v.productVariants.edges[0].node.id
        }
        const d = await gql(`mutation($order:OrderCreateOrderInput!,$options:OrderCreateOptionsInput){orderCreate(order:$order,options:$options){order{id name}userErrors{field message}}}`, buildOrderCreateVariables(f, gids))
        if (d.orderCreate.userErrors?.length) throw new Error(JSON.stringify(d.orderCreate.userErrors))
        bridge = { status: 'sent', mode: 'live', external_id: f.external_id, shopify_order_id: d.orderCreate.order.id, shopify_name: d.orderCreate.order.name, at: new Date().toISOString() }
      }
    }
  } catch (e: any) {
    bridge = { status: 'failed', mode: bridgeMode(), external_id: f.external_id, error: String(e.message).slice(0, 400), at: new Date().toISOString() }
    console.error('[shopify-bridge]', bridge.error)
  }
  await container.resolve(Modules.ORDER).updateOrders(orderId, { metadata: { ...o.metadata, bridge } })
  return bridge
}
