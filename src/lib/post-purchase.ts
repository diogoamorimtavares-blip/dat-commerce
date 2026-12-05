import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import type { PostPurchaseAcceptRequest } from '../../contracts/store-api'
import { chargeOffSession } from './charger'
import { emitLifecycle } from './events'
import { getOffer } from './checkout'
import { getFunnel } from './funnels'
import { DrError, resolveTerms } from './offers'
import { createRenewalOrder } from './subscriptions'
import { stripeClient } from './payments/gateway'

/** One-click post-purchase: charge the saved method off-session and create an add-on order linked to the parent. Idempotent on idempotency_key. */
export async function acceptPostPurchase(container: any, orderId: string, req: PostPurchaseAcceptRequest) {
  if (!req?.idempotency_key) throw new DrError('idempotency_key_required', 'idempotency_key required')
  const q = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ['id', 'email', 'customer_id', 'metadata', 'shipping_address.*'], filters: { id: orderId } })
  const parent = data[0]
  const dr = parent?.metadata?.dr
  if (!dr?.payment_method_ref) throw new DrError('no_saved_payment_method', 'order has no saved payment method', 409)
  const done = dr.post_purchase?.[req.idempotency_key]
  if (done) return { status: 'completed', order_id: done }
  const parentOffer = await getOffer(container, dr.offer.offer_id, dr.offer.version)
  const fl = dr.funnel_id ? (await getFunnel(container, dr.funnel_id)).post_purchase_offer_ids : []
  const allowed = fl.length ? fl : parentOffer.post_purchase_offer_ids // funnel list (when set) overrides the offer's
  if (allowed.length && !allowed.includes(req.offer_id)) throw new DrError('offer_not_allowed', 'offer is not a post-purchase offer for this order')
  const offer = await getOffer(container, req.offer_id)
  const t = resolveTerms(offer, req.tier_id, 'one_time').acquisition
  const total = t.price_minor + t.shipping_minor
  const a = parent.shipping_address
  const r = await chargeOffSession({ provider: dr.payment_provider, payment_method_ref: dr.payment_method_ref, amount_minor: total, currency: 'EUR', email: parent.email, idempotency_key: `pp:${orderId}:${req.idempotency_key}`, description: `Ritora post-purchase ${req.offer_id}`,
    metadata: { dr_kind: 'post_purchase', parent_order_id: orderId, offer_id: req.offer_id, ...(dr.test ? { test: 'true' } : {}), ...(dr.controlled_test ? { controlled_test: 'true' } : {}) } })
  if (!r.ok) {
    // A one-click add-on is never left half-authorised: an intent that wants SCA is voided (the buyer keeps the main order).
    if (r.requires_action && r.intent_id && dr.payment_provider === 'stripe') await (await stripeClient()).paymentIntents.cancel(r.intent_id).catch(() => {})
    return { status: r.requires_action ? 'requires_action' : 'failed', error_code: r.error_code }
  }
  const pseudo = { market: dr.market, locale: dr.locale, email: parent.email, customer_id: parent.customer_id, shipping_address: { ...a, country_code: a.country_code }, items: t.items, shipping_minor: t.shipping_minor,
    offer_id: offer.offer_id, offer_version: offer.version, tier_id: req.tier_id, attribution_id: dr.attribution_id, attribution: dr.attribution, experiment: dr.experiment, payment_provider: dr.payment_provider, seller_entity: dr.seller_entity, test: !!dr.test, controlled_test: !!dr.controlled_test, id: '' }
  const order = await createRenewalOrder(container, pseudo, 0, t.price_minor, r.reference!, new Date(), { is_renewal: false, renewal_index: 0, subscription_id: undefined, parent_order_id: orderId, post_purchase: true, one_off: true, payment_method_ref: dr.payment_method_ref }, r)
  const mod = container.resolve('order')
  await mod.updateOrders(orderId, { metadata: { ...parent.metadata, dr: { ...dr, post_purchase: { ...(dr.post_purchase ?? {}), [req.idempotency_key]: order.id } } } })
  await emitLifecycle(container, { name: 'Post Purchase Accepted', market: dr.market, locale: dr.locale, customer: { id: parent.customer_id ?? '', email: parent.email, marketing_consent: !!dr.marketing_consent }, order_id: order.id, ...(dr.test ? { test: true } : {}), ...(dr.controlled_test ? { controlled_test: true } : {}), value_minor: total, currency: 'EUR', attribution_id: dr.attribution_id, event_id: `pp:${orderId}:${req.idempotency_key}` })
  return { status: 'completed', order_id: order.id, order_display_id: (order as any).metadata?.dr?.display_id }
}
