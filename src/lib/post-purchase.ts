import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import { formulaOfSku, packUnitsByProduct, type FormulaProduct, type OfferTier, type OfferVersion } from '../../contracts/offer'
import type { PostPurchaseAcceptRequest, PostPurchaseAcceptResponse, PostPurchaseStep } from '../../contracts/store-api'
import { chargeOffSession } from './charger'
import { emitLifecycle } from './events'
import { getOffer } from './checkout'
import { getFunnel } from './funnels'
import { DrError } from './offers'
import { createRenewalOrder } from './subscriptions'
import { safeEqual } from './safe-equal'
import { nameLocale, offerTitle, postPurchaseTitle, type NameLocale } from '../../contracts/naming'

const units = (items: { qty: number }[]) => items.reduce((n, i) => n + i.qty, 0)
const oneTimeTotal = (t: OfferTier) => t.one_time!.price_minor + t.one_time!.shipping_minor

/**
 * Which tier a post-purchase step sells (one-time only — an add-on never starts a subscription):
 *   step 0 (the upsell)       → the offer's default tier (falls back to the cheapest one-time tier);
 *   step 1+ (the downsell(s)) → the offer's cheapest one-time tier.
 * So a funnel list of plain offer ids ["ritora-metabolism", "ritora-relax"] reads "3 pouches of Metabolism, else 1 pouch of Relax".
 */
export function postPurchaseTier(offer: OfferVersion, index: number): OfferTier | null {
  const sellable = offer.tiers.filter(t => t.one_time)
  if (!sellable.length) return null
  const cheapest = [...sellable].sort((a, b) => oneTimeTotal(a) - oneTimeTotal(b))[0]
  if (index === 0) return sellable.find(t => t.is_default) ?? cheapest
  return cheapest
}

/** The exact terms a step is charged at (price + shipping of the tier's one-time block) — the ONLY source the storefront may display. */
export function postPurchaseStep(offer: OfferVersion, index: number, locale: NameLocale = 'en'): PostPurchaseStep | null {
  const tier = postPurchaseTier(offer, index)
  if (!tier?.one_time) return null
  const t = tier.one_time
  // Struck reference: the cheapest tier's one-time price per unit × this tier's units — a real, verifiable price, shown only when above the charge.
  const cheapest = postPurchaseTier(offer, 1)!.one_time!
  const ref = Math.round((cheapest.price_minor / Math.max(units(cheapest.items), 1)) * units(t.items))
  return {
    index, offer_id: offer.offer_id, offer_version: offer.version, tier_id: tier.tier_id, purchase: 'one_time', currency: 'EUR',
    items: t.items, units: units(t.items), price_minor: t.price_minor, shipping_minor: t.shipping_minor, total_minor: t.price_minor + t.shipping_minor,
    ...(ref > t.price_minor ? { compare_at_minor: ref } : {}),
    title: postPurchaseTitle(t.items, locale),
  }
}

/** The order's post-purchase list: the funnel's (when set) overrides the parent offer's. */
async function allowedIds(container: any, dr: any): Promise<string[]> {
  const fl = dr.funnel_id ? (await getFunnel(container, dr.funnel_id).catch(() => null))?.post_purchase_offer_ids ?? [] : []
  if (fl.length) return fl
  return (await getOffer(container, dr.offer.offer_id, dr.offer.version)).post_purchase_offer_ids ?? []
}

/** An order line as the post-purchase rules read it (Medusa order item: variant_sku + our line metadata). */
export interface PostPurchaseOrderItem { variant_sku?: string | null; metadata?: { sku?: string; kind?: string; addon_id?: string } | null }

/**
 * Products the order ALREADY carries as a complement (owner 2026-12-06), so no post-purchase step may sell them again:
 *   - a checkout add-on line of a product (the complement add-on, or a legacy order bump) — the buyer said yes at checkout;
 *   - a post-purchase step accepted on this order (`dr.post_purchase_products`) — no downsell of the same product after an
 *     accepted upsell.
 * Pack lines never count: a v7 pack that already holds a complement pouch keeps its post-purchase list (owner rule names the
 * add-on only). Shipping protection and other service lines never count.
 */
export function complementProductsInOrder(dr: any, items: PostPurchaseOrderItem[] = []): Set<FormulaProduct> {
  const out = new Set<FormulaProduct>()
  for (const i of items) {
    if (i.metadata?.kind !== 'addon') continue
    const f = formulaOfSku(i.variant_sku ?? i.metadata?.sku ?? '')
    if (f) out.add(f.product)
  }
  for (const p of dr?.post_purchase_products ?? []) if (p === 'relax' || p === 'metabolism') out.add(p)
  return out
}

/** A step is suppressed when every pouch product it sells is already in the order as a complement. */
export function isSuppressedStep(step: Pick<PostPurchaseStep, 'items'>, inOrder: Set<FormulaProduct>): boolean {
  const products = [...packUnitsByProduct(step.items).keys()]
  return products.length > 0 && products.every(p => inOrder.has(p))
}

/** Steps for an order, in funnel order (index = position in the list, so the storefront's `i` maps 1:1). Unknown/unsellable ids
 *  are skipped, and so are steps selling a product the order already carries as a complement (complementProductsInOrder). */
export async function stepsForOrderMeta(container: any, dr: any, items: PostPurchaseOrderItem[] = []): Promise<PostPurchaseStep[]> {
  const ids = await allowedIds(container, dr)
  const inOrder = complementProductsInOrder(dr, items)
  const out: PostPurchaseStep[] = []
  for (const [i, id] of ids.entries()) {
    const offer = await getOffer(container, id).catch(() => null)
    const s = offer && postPurchaseStep(offer, i, nameLocale(dr.locale, dr.market))
    if (s && !isSuppressedStep(s, inOrder)) out.push(s)
  }
  return out
}

async function loadParent(container: any, orderId: string) {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ['id', 'email', 'customer_id', 'created_at', 'metadata', 'shipping_address.*', 'items.variant_sku', 'items.metadata'], filters: { id: orderId } })
  const parent = data[0]
  if (!parent?.metadata?.dr) throw new DrError('order_not_found', 'order not found', 404)
  return parent
}

/** GET /store/dr/post-purchase/:order_id/offers — what the one-click page shows, priced exactly as accept charges. */
export async function postPurchaseOffers(container: any, orderId: string): Promise<{ order_id: string; steps: PostPurchaseStep[] }> {
  const parent = await loadParent(container, orderId)
  return { order_id: orderId, steps: await stepsForOrderMeta(container, parent.metadata.dr, parent.items ?? []) }
}

/** How long after the order the checkout session token may authorise a one-click charge. */
export const POST_PURCHASE_WINDOW_MS = 2 * 60 * 60 * 1000

/** Who is asking to charge the order's saved method. The route only builds this AFTER the BFF secret matched. */
export interface PostPurchaseAuth {
  /** The checkout session token (cart_…) the order was completed from — only the buyer's browser received it. */
  session_token?: string
  /** A BFF-verified signed-in customer (account flow). */
  customer?: { id?: string; email?: string }
}

/** The cart (= checkout session token) an order was completed from. */
async function orderCartId(container: any, orderId: string): Promise<string | undefined> {
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order_cart', fields: ['cart_id'], filters: { order_id: orderId } }).catch(() => ({ data: [] as any[] }))
  return data[0]?.cart_id ?? undefined
}

/**
 * Binds a one-click charge to the buyer. Accepts EITHER the order's own checkout session token within
 * POST_PURCHASE_WINDOW_MS of the order, OR a BFF-verified customer whose id / email matches the order.
 * Knowing the order id alone is never enough.
 */
export function assertPostPurchaseBinding(parent: { customer_id?: string | null; email?: string | null; created_at?: string | Date | null }, cartId: string | undefined, auth: PostPurchaseAuth | undefined, now = Date.now()): void {
  const token = typeof auth?.session_token === 'string' ? auth.session_token : ''
  if (token && cartId && safeEqual(token, cartId)) {
    const at = parent.created_at ? new Date(parent.created_at).getTime() : NaN
    if (Number.isFinite(at) && now - at <= POST_PURCHASE_WINDOW_MS) return
    throw new DrError('post_purchase_window_closed', 'the one-click window for this order has closed', 403)
  }
  const c = auth?.customer
  if (c?.id && parent.customer_id && safeEqual(c.id, parent.customer_id)) return
  if (c?.email && parent.email && safeEqual(c.email.toLowerCase(), parent.email.toLowerCase())) return
  throw new DrError('post_purchase_forbidden', 'not authorised to charge this order', 403)
}

/** One-click post-purchase: charge the saved method off-session and create an add-on order linked to the parent. Idempotent on idempotency_key. */
export async function acceptPostPurchase(container: any, orderId: string, req: PostPurchaseAcceptRequest, auth: PostPurchaseAuth): Promise<PostPurchaseAcceptResponse> {
  if (!req?.idempotency_key) throw new DrError('idempotency_key_required', 'idempotency_key required')
  const parent = await loadParent(container, orderId)
  assertPostPurchaseBinding(parent, auth?.session_token ? await orderCartId(container, orderId) : undefined, auth)
  const dr = parent.metadata.dr
  if (!dr?.payment_method_ref) throw new DrError('no_saved_payment_method', 'order has no saved payment method', 409)
  const done = dr.post_purchase?.[req.idempotency_key]
  if (done) return { status: 'completed', order_id: done, charged_minor: dr.post_purchase_charged?.[req.idempotency_key] ?? 0, currency: 'EUR' }
  const allowed = await allowedIds(container, dr)
  let offer: OfferVersion
  let charge: { items: { sku: string; qty: number }[]; price_minor: number; shipping_minor: number }
  if (allowed.length) {
    // The order's list decides offer AND tier: only a step the storefront could have shown (priced by the same function) is chargeable.
    const step = (await stepsForOrderMeta(container, dr, parent.items ?? [])).find(s => s.offer_id === req.offer_id && s.tier_id === req.tier_id)
    if (!step) {
      // a step of the list that is suppressed because the order already carries that product as a complement
      const listed = (await stepsForOrderMeta(container, { ...dr, post_purchase_products: [] }, [])).some(s => s.offer_id === req.offer_id && s.tier_id === req.tier_id)
      if (listed) throw new DrError('complement_already_in_order', 'the order already includes this product as a complement', 409)
      throw new DrError('offer_not_allowed', 'offer is not a post-purchase offer for this order')
    }
    offer = await getOffer(container, req.offer_id, step.offer_version)
    charge = step
  } else {
    // No list on the funnel or the offer (legacy account flow): any current offer's one-time terms for the requested tier.
    offer = await getOffer(container, req.offer_id)
    const tier = offer.tiers.find(t => t.tier_id === req.tier_id)
    if (!tier) throw new DrError('tier_not_found', `tier ${req.tier_id} not in ${offer.offer_id}`, 404)
    if (!tier.one_time) throw new DrError('purchase_unavailable', `tier ${req.tier_id} has no one-time option`)
    charge = tier.one_time
  }
  const total = charge.price_minor + charge.shipping_minor
  const a = parent.shipping_address
  const r = await chargeOffSession({ provider: dr.payment_provider, payment_method_ref: dr.payment_method_ref, amount_minor: total, currency: 'EUR', email: parent.email, idempotency_key: `pp:${orderId}:${req.idempotency_key}`, description: `Ritora post-purchase ${req.offer_id}` })
  if (!r.ok) return { status: r.requires_action ? 'requires_action' : 'failed', error_code: r.error_code }
  const pseudo = { market: dr.market, locale: dr.locale, email: parent.email, customer_id: parent.customer_id, shipping_address: { ...a, country_code: a.country_code }, items: charge.items, shipping_minor: charge.shipping_minor,
    offer_id: offer.offer_id, offer_version: offer.version, tier_id: req.tier_id, attribution_id: dr.attribution_id, attribution: dr.attribution, experiment: dr.experiment, payment_provider: dr.payment_provider, seller_entity: dr.seller_entity, test: !!dr.test, controlled_test: !!dr.controlled_test, id: '' }
  const order = await createRenewalOrder(container, pseudo, 0, charge.price_minor, r.reference!, new Date(), { is_renewal: false, renewal_index: 0, subscription_id: undefined, parent_order_id: orderId, parent_display_id: dr.display_id, post_purchase: true, one_off: true, payment_method_ref: dr.payment_method_ref })
  const mod = container.resolve('order')
  await mod.updateOrders(orderId, { metadata: { ...parent.metadata, dr: { ...dr,
    post_purchase: { ...(dr.post_purchase ?? {}), [req.idempotency_key]: order.id },
    post_purchase_charged: { ...(dr.post_purchase_charged ?? {}), [req.idempotency_key]: total },
    // the products this step sold: never offered again on this order (no downsell of an accepted complement)
    post_purchase_products: [...new Set([...(dr.post_purchase_products ?? []), ...packUnitsByProduct(charge.items).keys()])] } } })
  await emitLifecycle(container, { name: 'Post Purchase Accepted', market: dr.market, locale: dr.locale, customer: { id: parent.customer_id ?? '', email: parent.email, marketing_consent: !!dr.marketing_consent }, order_id: order.id, ...(dr.test ? { test: true } : {}), ...(dr.controlled_test ? { controlled_test: true } : {}), value_minor: total, currency: 'EUR', attribution_id: dr.attribution_id, event_id: `pp:${orderId}:${req.idempotency_key}`,
    offer: { offer_id: offer.offer_id, version: offer.version, tier_id: req.tier_id, purchase: 'one_time', ...(offerTitle(offer.offer_id, nameLocale(dr.locale, dr.market)) ? { title: offerTitle(offer.offer_id, nameLocale(dr.locale, dr.market))! } : {}) },
    ...((order as any).event_items ? { items: (order as any).event_items } : {}) })
  return { status: 'completed', order_id: order.id, order_display_id: (order as any).metadata?.dr?.display_id, charged_minor: total, currency: 'EUR' }
}
