import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import type { OrderSummary, OrderSummaryLine } from '../../contracts/store-api'
import { DrError, vatIncluded } from './offers'
import { vatRate } from './brand'
import { stepsForOrderMeta } from './post-purchase'
import { linesTotal, subscriptionLines } from './addons'
import { titledLines } from './subscriptions'
import { lineFormula } from './formula'
import { lineTitle, nameLocale, offerTitle, type NameLocale } from '../../contracts/naming'

const minor = (v: unknown) => Math.round(Number(v ?? 0) * 100)

/** "diogo@example.com" → "d***@example.com" (the page confirms the inbox without echoing the full address). */
export function maskEmail(e: string | null | undefined): string {
  const [u, d] = String(e ?? '').split('@')
  return u && d ? `${u[0]}***@${d}` : ''
}

/** Confirmation pages are short-lived: past this age the summary is refused (the order lives in the account / email). */
export const summaryMaxAgeMs = () => Number(process.env.DR_ORDER_SUMMARY_MAX_AGE_HOURS ?? 72) * 3_600_000

/** Order lines with their customer-facing names in the order's locale (orders placed before the 2026-12 rename read the new names too). */
function linesOf(order: any, locale: NameLocale): OrderSummaryLine[] {
  return (order.items ?? []).map((i: any) => {
    const unit = minor(i.unit_price)
    const qty = Number(i.quantity)
    const sku = i.variant_sku ?? i.metadata?.sku ?? ''
    return { sku, title: lineTitle({ sku, qty, kind: i.metadata?.kind, addon_id: i.metadata?.addon_id }, locale, i.title ?? i.product_title ?? ''), ...lineFormula(sku), qty, unit_minor: unit, total_minor: unit * qty,
      ...(i.metadata?.kind ? { kind: i.metadata.kind } : {}), ...(i.metadata?.addon_id ? { addon_id: i.metadata.addon_id } : {}), ...(i.metadata?.recurring !== undefined ? { recurring: !!i.metadata.recurring } : {}),
      // mixed-cart orders: the cart line a pack line belongs to
      ...(i.metadata?.line_index !== undefined ? { line_index: Number(i.metadata.line_index) } : {}), ...(i.metadata?.line_index !== undefined && i.metadata?.offer_id ? { offer_id: i.metadata.offer_id } : {}),
      ...(i.metadata?.line_index !== undefined && i.metadata?.tier_id ? { tier_id: i.metadata.tier_id } : {}), ...(i.metadata?.line_index !== undefined && i.metadata?.purchase ? { purchase: i.metadata.purchase } : {}) }
  })
}

/**
 * GET /store/dr/orders/:ref/summary — the REAL order behind a confirmation page. `ref` is the Medusa order id (order_…) or the
 * checkout session token (cart_…, the `session_token` of success_url). Amounts are the order's own; the subscription block is the
 * live subscription record; `post_purchase` is the funnel's one-click list priced exactly as accept charges.
 */
export async function orderSummary(container: any, ref: string, now = new Date()): Promise<OrderSummary> {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  let orderId = ref
  if (ref.startsWith('cart_')) {
    const [cart] = await container.resolve(Modules.CART).listCarts({ id: ref }, { select: ['id', 'metadata'] })
    orderId = cart?.metadata?.dr?.order_id
    if (!orderId) throw new DrError(cart ? 'order_pending' : 'order_not_found', cart ? 'the order is not completed yet' : 'order not found', 404)
  }
  if (!orderId.startsWith('order_')) throw new DrError('order_not_found', 'order not found', 404)
  const fields = ['id', 'email', 'created_at', 'currency_code', 'total', 'shipping_total', 'discount_total', 'items.*', 'shipping_address.*', 'metadata']
  const { data } = await q.graph({ entity: 'order', fields, filters: { id: orderId } })
  const o = data[0]
  const dr = o?.metadata?.dr
  if (!o || !dr) throw new DrError('order_not_found', 'order not found', 404)
  if (now.getTime() - new Date(o.created_at).getTime() > summaryMaxAgeMs()) throw new DrError('order_summary_expired', 'this confirmation link has expired', 410)

  const loc = nameLocale(dr.locale, dr.market)
  const lines = linesOf(o, loc)
  const total = dr.total_minor ?? minor(o.total)
  let subscription: OrderSummary['subscription'] = null
  if (dr.subscription_id) {
    const [s] = await container.resolve('dr_subscription').listDrSubscriptions({ id: dr.subscription_id })
    if (s) {
      const sl = titledLines(s, subscriptionLines(s))
      subscription = {
        id: s.id, status: s.status, next_charge_at: s.next_charge_at ? new Date(s.next_charge_at).toISOString() : null,
        amount_minor: linesTotal(sl) + s.shipping_minor, cadence_days: s.cadence_days, items: s.items,
        units: (s.items ?? []).reduce((n: number, i: any) => n + i.qty, 0), lines: sl,
      }
    }
  }
  const children: OrderSummary['post_purchase_orders'] = []
  for (const id of Object.values<string>(dr.post_purchase ?? {})) {
    const { data: c } = await q.graph({ entity: 'order', fields: ['id', 'items.*', 'total', 'metadata'], filters: { id } })
    if (c[0]) children.push({ order_id: c[0].id, order_display_id: c[0].metadata?.dr?.display_id, total_minor: c[0].metadata?.dr?.total_minor ?? minor(c[0].total), lines: linesOf(c[0], loc) })
  }
  const a = o.shipping_address ?? {}
  return {
    order_id: o.id, order_display_id: dr.display_id, created_at: new Date(o.created_at).toISOString(), currency: 'EUR', market: dr.market,
    email_masked: maskEmail(o.email), lines,
    subtotal_minor: lines.reduce((n, l) => n + l.total_minor, 0), shipping_minor: minor(o.shipping_total), discount_minor: minor(o.discount_total),
    total_minor: total, tax_included_minor: vatIncluded(total, vatRate(dr.market)),
    offer: { offer_id: dr.offer?.offer_id, version: dr.offer?.version, tier_id: dr.offer?.tier_id, purchase: dr.offer?.purchase, formula_generation: dr.formula_generation ?? dr.offer?.snapshot?.formula_generation ?? 1, ...(offerTitle(dr.offer?.offer_id, loc) ? { title: offerTitle(dr.offer?.offer_id, loc)! } : {}) },
    ...(Array.isArray(dr.cart_lines) && dr.cart_lines.length ? { cart_lines: dr.cart_lines } : {}),
    ...(dr.funnel_id ? { funnel_id: dr.funnel_id } : {}),
    shipping_address: { first_name: a.first_name ?? '', last_name: a.last_name ?? '', address_1: a.address_1 ?? '', ...(a.address_2 ? { address_2: a.address_2 } : {}), postal_code: a.postal_code ?? '', city: a.city ?? '', ...(a.province ? { province: a.province } : {}), country_code: String(a.country_code ?? '').toLowerCase() },
    subscription, post_purchase_orders: children, ...(dr.bonuses?.length ? { bonuses: dr.bonuses } : {}),
    purchase_event_id: dr.purchase_event_id ?? `purchase:${o.id}`, ...(dr.subscription_id ? { subscribe_event_id: `subscribe:${o.id}` } : {}),
    post_purchase: await stepsForOrderMeta(container, dr, o.items ?? []).catch(() => []),
    ...(dr.test ? { test: true } : {}), ...(dr.controlled_test ? { controlled_test: true } : {}),
  }
}
