import { randomUUID } from 'node:crypto'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import {
  addShippingMethodToCartWorkflow, addToCartWorkflow, completeCartWorkflow, createCartWorkflow,
  createCustomersWorkflow, createPaymentCollectionForCartWorkflow, createPaymentSessionsWorkflow,
  deleteLineItemsWorkflow, updateCartWorkflow, updateOrderWorkflow,
} from '@medusajs/medusa/core-flows'
import type { OfferVersion } from '../../contracts/offer'
import type {
  Address, CompleteResponse, CreateSessionRequest, CreateSessionResponse, InitPaymentRequest, InitPaymentResponse, Quote, QuoteLine, UpdateSessionRequest, UpdateSessionResponse,
} from '../../contracts/store-api'
import { DEFAULT_BRAND, brandDisplayId, vatRate } from './brand'
import { DrError, addDays, allocateLines, pickOfferVersion, resolveTerms, vatIncluded, findTier } from './offers'
import { checkoutStartedWithEmail, emitLifecycle } from './events'
import { recordFunnelStep } from './funnel-events'
import { sellerEntity, successUrl } from './entities'
import { createSubscriptionFromOrder, vaultRef } from './subscriptions'
import { getFunnel, routingOf } from './funnels'
import { ensureTaxInclusivePrices } from './seed-ritora'
import { flagsOf, manualTestAllowed, resolveTestMode, type TestKind } from './test-mode'
import { paymentRefsFromSessionData, orderPayment, recordOrderCharge } from './payments/record'
import { stripeClient } from './payments/gateway'
import { PROMO_CART_FIELDS, applyPromoCode, cartPromotions } from './checkout-promotions'
import { PromoError, normalizePromoInput, renewalCharge, type RenewalPromotion } from './promotions'

const PROVIDER_IDS: Record<string, string> = { stripe: 'pp_stripe_stripe', paypal: 'pp_paypal_paypal', airwallex: 'pp_airwallex_airwallex', manual_test: 'pp_system_default' }

export interface DrCartMeta {
  offer_id: string; offer_version: number; tier_id: string; purchase: 'subscription' | 'one_time'
  market: 'es' | 'fr'; locale: string; bumps: string[]
  attribution: any; experiment: any; purchase_event_id: string
  marketing_consent?: boolean
  subscription_consent?: any
  payment_provider?: string; test_vault?: string
  funnel_id?: string; funnel_version?: number; seller_entity?: string | null
  client_ip?: string; client_ua?: string; checkout_url?: string
  test?: boolean; controlled_test?: boolean
  order_id?: string; complete_key?: string
  /** true when payment was initialised from an express wallet button (InitPaymentRequest.express) — reporting only. */
  express?: boolean
  /** The customer-entered discount code applied to this cart (stored spelling); Medusa holds the adjustments. */
  promo_code?: string | null
  checkout_started_identified?: boolean
}

/** Deterministic from the order id: returned by Complete so the browser Purchase / Subscribe pixels reuse the server CAPI event_ids (dedup). */
export const purchaseEventId = (orderId: string) => `purchase:${orderId}`
export const subscribeEventId = (orderId: string) => `subscribe:${orderId}`
export interface ClientCtx { ip?: string; ua?: string; url?: string }

const q = (c: any) => c.resolve(ContainerRegistrationKeys.QUERY)

export async function getOffer(container: any, offer_id: string, version?: number): Promise<OfferVersion> {
  const svc: any = container.resolve('dr_offer')
  const recs = await svc.listOfferVersionRecords({ offer_id })
  return pickOfferVersion(recs, offer_id, version)
}

export async function listOffers(container: any, market?: string): Promise<OfferVersion[]> {
  const svc: any = container.resolve('dr_offer')
  const recs = await svc.listOfferVersionRecords({ brand: DEFAULT_BRAND })
  const ids = [...new Set<string>(recs.map((r: any) => r.offer_id))]
  return ids.map(id => pickOfferVersion(recs, id)).filter(o => !market || o.markets.includes(market as any))
}

async function variantIdsBySku(container: any, skus: string[]): Promise<Record<string, string>> {
  const { data } = await q(container).graph({ entity: 'variant', fields: ['id', 'sku'], filters: { sku: skus } })
  const map: Record<string, string> = Object.fromEntries(data.map((v: any) => [v.sku, v.id]))
  for (const s of skus) if (!map[s]) throw new DrError('sku_unknown', `variant ${s} not in catalogue`, 500)
  return map
}

/** Lines for the main offer + order bumps (bump = the bumped offer's smallest tier, one-time price). */
async function buildLines(container: any, offer: OfferVersion, tier_id: string, purchase: 'subscription' | 'one_time', bumps: string[], funnel_id?: string) {
  const terms = resolveTerms(offer, tier_id, purchase)
  const main = allocateLines(terms.acquisition.items, terms.acquisition.price_minor).map(l => ({ ...l, bump: null as string | null }))
  const bumpLines: typeof main = []
  let shipping = terms.acquisition.shipping_minor
  // a funnel's bump list (when non-empty) overrides the offer's own
  const fb = funnel_id ? (await getFunnel(container, funnel_id)).order_bump_offer_ids : []
  const allowedBumps = fb.length ? fb : offer.order_bump_offer_ids
  for (const bid of bumps) {
    if (!allowedBumps.includes(bid)) throw new DrError('bump_not_allowed', `${bid} is not a bump of ${offer.offer_id}`)
    const bo = await getOffer(container, bid)
    const t = bo.tiers[0]
    if (!t.one_time) continue
    bumpLines.push(...allocateLines(t.one_time.items, t.one_time.price_minor).map(l => ({ ...l, bump: bid })))
  }
  return { terms, lines: [...main, ...bumpLines], shipping_minor: shipping }
}

export async function buildQuote(container: any, cartId: string): Promise<Quote> {
  const cart = await retrieveCart(container, cartId)
  const dr: DrCartMeta = cart.metadata?.dr
  if (!dr) throw new DrError('not_a_dr_session', 'cart is not a DR session', 404)
  const offer = await getOffer(container, dr.offer_id, dr.offer_version)
  const { terms, lines, shipping_minor } = await buildLines(container, offer, dr.tier_id, dr.purchase, dr.bumps, dr.funnel_id)
  const titles: Record<string, string> = {}
  for (const it of cart.items ?? []) titles[it.variant_sku ?? it.metadata?.sku] = it.product_title ?? it.title
  const qlines: QuoteLine[] = lines.map(l => ({ sku: l.sku, title: titles[l.sku] ?? l.sku, qty: l.qty, unit_minor: l.unit_minor, total_minor: l.qty * l.unit_minor, is_gift: false }))
  const subtotal = qlines.reduce((n, l) => n + l.total_minor, 0)
  const promos = await cartPromotions(container, cart)
  const total = Math.max(0, subtotal + shipping_minor - promos.discount_minor)
  let next_payment: Quote['next_payment'] = null
  if (terms.renewal) {
    const rc = renewalCharge({ renewal_price_minor: terms.renewal.price_minor, shipping_minor: terms.renewal.shipping_minor, items: terms.renewal.items, renewal_promotions: renewalPromotionsOf(promos.applied) }, 1)
    next_payment = {
      amount_minor: rc.amount_minor,
      ...(rc.promo_minor ? { discount_minor: rc.promo_minor } : {}),
      date: addDays(new Date(cart.created_at ?? Date.now()), terms.renewal.cadence_days).toISOString().slice(0, 10),
      cadence_days: terms.renewal.cadence_days,
      units: terms.renewal.items.reduce((n, i) => n + i.qty, 0),
      items: terms.renewal.items.map(i => ({ sku: i.sku, qty: i.qty })),
    }
  }
  return {
    currency: 'EUR', lines: qlines, subtotal_minor: subtotal, discount_minor: promos.discount_minor, shipping_minor,
    promo_code: dr.promo_code ?? null, promotions: promos.quote,
    tax_included_minor: vatIncluded(total, vatRate(dr.market)), total_now_minor: total,
    offer: { offer_id: dr.offer_id, version: dr.offer_version, tier_id: dr.tier_id, purchase: dr.purchase },
    next_payment, consent_text_key: dr.purchase === 'subscription' ? `consent.subscription.${dr.market}` : '',
    shipping_options: await shippingChoices(container, cartId, shipping_minor),
  }
}

const CART_FIELDS = ['id', 'email', 'created_at', 'region_id', 'sales_channel_id', 'customer_id', 'completed_at', 'currency_code', 'metadata',
  'total', 'tax_total', 'subtotal', 'shipping_total', 'items.*', 'shipping_methods.*', 'shipping_address.*', 'payment_collection.*', 'payment_collection.payment_sessions.*', ...PROMO_CART_FIELDS]

/** Renewal-flagged promotions (ritora_apply_to_renewals) among those applied; default = none → renewals at full price. */
export const renewalPromotionsOf = (applied: { renewal: RenewalPromotion | null }[]): RenewalPromotion[] => applied.map(a => a.renewal).filter((r): r is RenewalPromotion => !!r)

/**
 * Apply / remove the customer's code and record it on the session. Any applied/removed promotion refreshes the payment
 * collection (Medusa deletes its sessions), so payment must be re-initialised — same rule as a reprice.
 */
async function setPromoCode(container: any, cartId: string, code: string | null): Promise<void> {
  const cart = await retrieveCart(container, cartId)
  const applied = await applyPromoCode(container, cart, code)
  const fresh = await retrieveCart(container, cartId)
  const dr: DrCartMeta = { ...fresh.metadata.dr, promo_code: applied }
  if (cart.payment_collection) dr.payment_provider = undefined
  await updateCartWorkflow(container).run({ input: { id: cartId, metadata: { ...fresh.metadata, dr } } })
}

export async function retrieveCart(container: any, id: string): Promise<any> {
  const { data } = await q(container).graph({ entity: 'cart', fields: CART_FIELDS, filters: { id } })
  if (!data[0]) throw new DrError('session_not_found', 'checkout session not found', 404)
  return data[0]
}

async function shippingChoices(container: any, cartId: string, wantedMinor: number) {
  const { data } = await q(container).graph({ entity: 'shipping_option', fields: ['id', 'name', 'prices.amount', 'prices.currency_code'] })
  return data.map((o: any) => ({ id: o.id, label: o.name, amount_minor: Math.round(Number(o.prices?.[0]?.amount ?? 0) * 100) }))
    .filter((o: any) => o.amount_minor === wantedMinor)
}

async function regionIdFor(container: any, market: string): Promise<string> {
  const regions = await container.resolve(Modules.REGION).listRegions({})
  const r = regions.find((x: any) => x.metadata?.market === market)
  if (!r) throw new DrError('market_unavailable', `no region for market ${market}`, 400)
  return r.id
}

async function salesChannelId(container: any, hint?: string): Promise<string> {
  if (hint) return hint
  const [sc] = await container.resolve(Modules.SALES_CHANNEL).listSalesChannels({ name: 'Ritora' })
  return sc.id
}

const toMajor = (minor: number) => minor / 100

async function applyShipping(container: any, cartId: string, shipping_minor: number) {
  const cart = await retrieveCart(container, cartId)
  const opts = await shippingChoices(container, cartId, shipping_minor)
  if (!opts.length) throw new DrError('shipping_unavailable', `no shipping option for ${shipping_minor}`, 500)
  if (cart.shipping_methods?.length && Math.round(Number(cart.shipping_methods[0].amount) * 100) === shipping_minor) return
  await addShippingMethodToCartWorkflow(container).run({ input: { cart_id: cartId, options: [{ id: opts[0].id }] } })
}

export async function createSession(container: any, req: CreateSessionRequest, scId?: string, testKind: TestKind | null = null, client: ClientCtx = {}): Promise<CreateSessionResponse> {
  await ensureTaxInclusivePrices(container)
  const offer = await getOffer(container, req.offer_id, req.offer_version)
  if (!offer.markets.includes(req.market)) throw new DrError('market_unavailable', `${req.offer_id} not sold in ${req.market}`)
  let funnel: any = null
  if (req.funnel_id) {
    funnel = await getFunnel(container, req.funnel_id)
    if (!funnel.offer_ids.includes(offer.offer_id)) throw new DrError('offer_not_in_funnel', `${offer.offer_id} is not sold by funnel ${req.funnel_id}`, 422)
  }
  const { lines, shipping_minor } = await buildLines(container, offer, req.tier_id, req.purchase, req.order_bump_offer_ids ?? [], req.funnel_id)
  const skus = [...new Set(lines.map(l => l.sku))]
  const vmap = await variantIdsBySku(container, skus)
  const meta: DrCartMeta = {
    offer_id: offer.offer_id, offer_version: offer.version, tier_id: req.tier_id, purchase: req.purchase, market: req.market,
    locale: req.locale, bumps: req.order_bump_offer_ids ?? [], ...(funnel ? { funnel_id: funnel.funnel_id, funnel_version: funnel.version } : {}), attribution: req.attribution, experiment: req.experiment, purchase_event_id: randomUUID(), ...(client.ip ? { client_ip: client.ip } : {}), ...(client.ua ? { client_ua: client.ua } : {}), ...(client.url ? { checkout_url: client.url } : {}), ...flagsOf(testKind),
  }
  const { result: cart } = await createCartWorkflow(container).run({
    input: {
      region_id: await regionIdFor(container, req.market), sales_channel_id: await salesChannelId(container, scId), currency_code: 'eur',
      items: lines.map(l => ({ variant_id: vmap[l.sku], quantity: l.qty, unit_price: toMajor(l.unit_minor), is_tax_inclusive: true, metadata: { sku: l.sku, bump: l.bump } })),
      metadata: { dr: meta },
    } as any,
  })
  await applyShipping(container, cart.id, shipping_minor)
  let promotion_error: CreateSessionResponse['promotion_error']
  const code = normalizePromoInputSafe(req.promo_code)
  // per-customer codes (WELCOME: once per email) need the email on the cart before Medusa evaluates them
  if (req.email && code.value) await updateSession(container, cart.id, { email: req.email })
  if (code.error) promotion_error = code.error
  else if (code.value) {
    try { await setPromoCode(container, cart.id, code.value) } catch (e) {
      if (!(e instanceof PromoError)) throw e
      promotion_error = { code: e.promoCode, promo_code: code.value }
    }
  }
  await emitLifecycle(container, {
    name: 'Checkout Started', event_id: meta.purchase_event_id + ':cs', market: req.market, locale: req.locale,
    customer: { id: '', email: '', marketing_consent: false }, offer: { offer_id: offer.offer_id, version: offer.version, tier_id: req.tier_id, purchase: req.purchase },
    attribution_id: req.attribution?.attribution_id, attribution: req.attribution, experiment: req.experiment, ...flagsOf(testKind),
  } as any).catch(() => {})
  return { session_id: cart.id, quote: await buildQuote(container, cart.id), purchase_event_id: meta.purchase_event_id, ...(promotion_error ? { promotion_error } : {}) }
}

function normalizePromoInputSafe(raw: unknown): { value: string | null; error?: CreateSessionResponse['promotion_error'] } {
  try { return { value: normalizePromoInput(raw) } } catch (e) {
    if (e instanceof PromoError) return { value: null, error: { code: e.promoCode, promo_code: String(raw ?? '').slice(0, 64) } }
    throw e
  }
}

export async function updateSession(container: any, id: string, req: UpdateSessionRequest): Promise<UpdateSessionResponse> {
  const cart = await retrieveCart(container, id)
  if (cart.completed_at) throw new DrError('session_completed', 'session already completed', 409)
  const promoChange = req.promo_code !== undefined
  const promoCode = promoChange ? normalizePromoInput(req.promo_code) : undefined // malformed → 422 before anything is saved
  const dr: DrCartMeta = { ...cart.metadata.dr }
  const repriced = req.tier_id !== undefined || req.purchase !== undefined || req.order_bump_offer_ids !== undefined
  if (req.tier_id) dr.tier_id = req.tier_id
  if (req.purchase) dr.purchase = req.purchase
  if (req.order_bump_offer_ids) dr.bumps = req.order_bump_offer_ids
  if (req.marketing_consent !== undefined) dr.marketing_consent = req.marketing_consent
  if (repriced) {
    const offer = await getOffer(container, dr.offer_id, dr.offer_version)
    const { lines, shipping_minor } = await buildLines(container, offer, dr.tier_id, dr.purchase, dr.bumps, dr.funnel_id)
    const vmap = await variantIdsBySku(container, [...new Set(lines.map(l => l.sku))])
    if (cart.items?.length) await deleteLineItemsWorkflow(container).run({ input: { cart_id: id, ids: cart.items.map((i: any) => i.id) } })
    await addToCartWorkflow(container).run({
      input: { cart_id: id, items: lines.map(l => ({ variant_id: vmap[l.sku], quantity: l.qty, unit_price: toMajor(l.unit_minor), is_tax_inclusive: true, metadata: { sku: l.sku, bump: l.bump } })) } as any,
    })
    if (cart.payment_collection) dr.payment_provider = undefined // payment must be re-initialised after a reprice
    await applyShipping(container, id, shipping_minor)
  }
  const data: any = { metadata: { ...cart.metadata, dr } }
  if (req.email) {
    data.email = req.email
    const customers = container.resolve(Modules.CUSTOMER)
    let [cust] = await customers.listCustomers({ email: req.email, has_account: false })
    if (!cust) [cust] = await customers.listCustomers({ email: req.email })
    if (!cust) cust = (await createCustomersWorkflow(container).run({ input: { customersData: [{ email: req.email, has_account: false }] } })).result[0]
    data.customer_id = cust.id
  }
  if (req.shipping_address) {
    const a = req.shipping_address
    data.shipping_address = { first_name: a.first_name, last_name: a.last_name, address_1: a.address_1, address_2: a.address_2, city: a.city, postal_code: a.postal_code, province: a.province, country_code: a.country_code, phone: a.phone }
  }
  // once per session: re-emit 'Checkout Started' with the email so Klaviyo can attach it to a profile (abandonment flow)
  const started = checkoutStartedWithEmail(dr, req.email, data.customer_id)
  if (started) dr.checkout_started_identified = true
  await updateCartWorkflow(container).run({ input: { id, ...data } })
  if (started) await emitLifecycle(container, started as any).catch(() => {})
  let promotion_error: UpdateSessionResponse['promotion_error']
  if (promoChange) {
    await setPromoCode(container, id, promoCode ?? null) // PromoError → 422; the previous code stays applied
  } else if (repriced && dr.promo_code) {
    // re-validate the code against the new cart (a minimum / product rule may no longer match)
    try { await setPromoCode(container, id, dr.promo_code) } catch (e) {
      if (!(e instanceof PromoError)) throw e
      await setPromoCode(container, id, null)
      promotion_error = { code: e.promoCode, promo_code: dr.promo_code }
    }
  }
  if (req.shipping_address?.address_1) await recordFunnelStep(container, 'Checkout Shipping Submitted', id, dr, 'ship', { country_code: req.shipping_address.country_code ?? null })
  return { session_id: id, quote: await buildQuote(container, id), ...(promotion_error ? { promotion_error } : {}) }
}

export async function initPayment(container: any, id: string, req: InitPaymentRequest): Promise<InitPaymentResponse> {
  const cart = await retrieveCart(container, id)
  const dr: DrCartMeta = { ...cart.metadata.dr }
  if (dr.purchase === 'subscription') {
    if (!req.subscription_consent?.accepted) throw new DrError('subscription_consent_required', 'affirmative subscription consent is required', 422)
    dr.subscription_consent = { ...req.subscription_consent, recorded_at: new Date().toISOString(), cart_id: id }
  }
  if (!PROVIDER_IDS[req.provider]) throw new DrError('provider_unknown', `unknown provider ${req.provider}`)
  const kind: TestKind | null = dr.test ? 'test' : dr.controlled_test ? 'controlled' : null
  if ((req as any).test) resolveTestMode({ flag: (req as any).test }) // a wrong token is a hard 403; the session's own flag decides the mode
  if (req.provider === 'manual_test' && !manualTestAllowed(kind)) throw new DrError('provider_unavailable', 'manual_test is not available', 403)
  if (kind === 'test' && req.provider !== 'manual_test') throw new DrError('test_mode_requires_manual_test', 'test orders must use manual_test (use real=1 for a controlled real payment)', 422)
  const quote = await buildQuote(container, id)
  let pc = cart.payment_collection
  if (!pc) {
    await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: id } })
    pc = (await retrieveCart(container, id)).payment_collection
  }
  const providerId = PROVIDER_IDS[req.provider]
  const existing = pc.payment_sessions?.find((s: any) => s.provider_id === providerId && s.status === 'pending')
  const data: Record<string, unknown> = {}
  const funnel = dr.funnel_id ? await getFunnel(container, dr.funnel_id) : null
  // Save the method when it will be charged again off-session: renewals, and one-click post-purchase upsells.
  const saveMethod = dr.purchase === 'subscription' || (funnel?.post_purchase_offer_ids?.length ? true : (await getOffer(container, dr.offer_id, dr.offer_version)).post_purchase_offer_ids.length > 0)
  if (req.provider === 'stripe') {
    // ALWAYS off_session: the Payment Element is mounted with setupFutureUsage:'off_session' (deferred intent) and Stripe
    // rejects a confirm whose intent does not match. Card / Apple Pay / Google Pay via automatic payment methods.
    if (!cart.customer_id) throw new DrError('email_required', 'set the email before initialising a card payment (the card is saved to the customer)', 422)
    data.setup_future_usage = 'off_session'
    data.metadata = { brand: DEFAULT_BRAND, cart_id: id, dr_kind: 'checkout', market: dr.market, offer_id: dr.offer_id, purchase: dr.purchase, ...(dr.funnel_id ? { funnel_id: dr.funnel_id } : {}), ...(kind === 'controlled' ? { controlled_test: 'true' } : {}) }
  }
  if (saveMethod && (req.provider === 'paypal' || req.provider === 'airwallex')) data.vault = true
  if (req.provider === 'airwallex') { data.cart_id = id; data.email = cart.email }
  if (req.provider === 'airwallex' || req.provider === 'paypal') data.return_url = successUrl(id)
  let session = existing
  if (!session) {
    await createPaymentSessionsWorkflow(container).run({
      input: { payment_collection_id: pc.id, provider_id: providerId, customer_id: cart.customer_id ?? undefined, data, context: { idempotency_key: req.idempotency_key } } as any,
    })
    const again = await retrieveCart(container, id)
    session = again.payment_collection.payment_sessions.find((s: any) => s.provider_id === providerId)
  }
  dr.payment_provider = req.provider
  dr.seller_entity = sellerEntity(req.provider, routingOf(funnel, dr.market)) // funnel/market routing wins over env
  if ((req as any).test_vault) dr.test_vault = (req as any).test_vault
  if (req.express === true) dr.express = true
  await updateCartWorkflow(container).run({ input: { id, metadata: { ...cart.metadata, dr } } })
  await recordFunnelStep(container, 'Checkout Payment Info', id, dr, `pay:${req.provider}`, { payment_provider: req.provider })
  const sd = session?.data ?? {}
  return {
    provider: req.provider, quote,
    client_secret: sd.client_secret as string | undefined,
    paypal_order_id: sd.paypal_order_id as string | undefined,
    intent_id: sd.intent_id as string | undefined,
    seller_entity: dr.seller_entity ?? undefined,
    publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || undefined,
  }
}

export async function completeSession(container: any, id: string, idempotency_key: string): Promise<CompleteResponse> {
  const locking = container.resolve(Modules.LOCKING)
  return locking.execute(`dr:complete:${id}`, async () => {
    const cart = await retrieveCart(container, id)
    const dr: DrCartMeta = cart.metadata?.dr
    if (!dr) throw new DrError('not_a_dr_session', 'cart is not a DR session', 404)
    if (dr.order_id) return responseFor(container, dr.order_id, id) // idempotent replay
    if (!cart.email || !cart.shipping_address?.address_1) throw new DrError('session_incomplete', 'email and shipping address are required', 422)
    if (!dr.payment_provider) throw new DrError('payment_not_initialised', 'initialise payment first', 422)
    await recordFunnelStep(container, 'Checkout Submitted', id, dr, `submit:${idempotency_key}`, { payment_provider: dr.payment_provider })
    let result: any
    try {
      result = (await completeCartWorkflow(container).run({ input: { id }, throwOnError: false })) as any
    } catch (e: any) { return { status: 'failed', error_code: e.message } }
    if (result.errors?.length) {
      const action = await pendingAction(cart, dr)
      if (action) return action
      return { status: 'failed', error_code: String(result.errors[0]?.error?.message ?? 'complete_failed').slice(0, 200) }
    }
    const order = result.result?.order ?? result.result
    if (!order?.id) return (await pendingAction(cart, dr)) ?? { status: 'requires_action' }
    await finalizeOrder(container, order.id, idempotency_key)
    return responseFor(container, order.id, id)
  })
}

/** The session the order was paid with (the provider's authorized/captured session, not just the first one). */
function sessionData(cart: any, dr: DrCartMeta): any {
  const sessions: any[] = cart?.payment_collection?.payment_sessions ?? []
  const pid = PROVIDER_IDS[dr.payment_provider ?? '']
  const mine = sessions.filter(x => x.provider_id === pid)
  return (mine.find(x => x.status === 'authorized' || x.status === 'captured') ?? mine[0] ?? sessions[0])?.data ?? {}
}

/** Stripe first payment still waiting on 3DS / SCA (or an async rail still processing): tell the browser instead of failing. */
async function pendingAction(cart: any, dr: DrCartMeta): Promise<CompleteResponse | null> {
  if (dr.payment_provider !== 'stripe') return null
  const sess = (cart.payment_collection?.payment_sessions ?? []).find((x: any) => x.provider_id === PROVIDER_IDS.stripe)
  const piId = sess?.data?.id
  if (!piId) return null
  try {
    const pi = await (await stripeClient()).paymentIntents.retrieve(piId)
    if (pi.status === 'requires_action') return { status: 'requires_action', client_secret: pi.client_secret ?? undefined, error_code: 'authentication_required' }
    if (pi.status === 'processing') return { status: 'requires_action', error_code: 'payment_processing' } // webhook completes the order
    if (pi.status === 'requires_payment_method') return { status: 'failed', error_code: pi.last_payment_error?.decline_code ?? pi.last_payment_error?.code ?? 'payment_failed' }
  } catch { /* fall through to the generic failure */ }
  return null
}

async function responseFor(container: any, orderId: string, sessionToken: string): Promise<CompleteResponse> {
  const { data } = await q(container).graph({ entity: 'order', fields: ['id', 'display_id', 'metadata'], filters: { id: orderId } })
  const o = data[0]
  return { status: 'completed', order_id: o.id, order_display_id: o.metadata?.dr?.display_id, subscription_id: o.metadata?.dr?.subscription_id, success_url: successUrl(sessionToken),
    purchase_event_id: purchaseEventId(o.id), ...(o.metadata?.dr?.subscription_id ? { subscribe_event_id: subscribeEventId(o.id) } : {}),
    ...(o.metadata?.dr?.test ? { test: true } : {}), ...(o.metadata?.dr?.controlled_test ? { controlled_test: true } : {}) }
}

/**
 * Idempotent post-order work: brand display id, offer/attribution snapshot on the order, subscription creation, lifecycle events.
 * Called from the complete route AND the order.placed subscriber (webhook-driven completion).
 */
export async function finalizeOrder(container: any, orderId: string, idempotency_key?: string) {
  const locking = container.resolve(Modules.LOCKING)
  return locking.execute(`dr:finalize:${orderId}`, async () => {
    const { data } = await q(container).graph({
      entity: 'order',
      fields: ['id', 'display_id', 'email', 'customer_id', 'metadata', 'currency_code', 'total', 'original_total', 'discount_total', 'shipping_address.*', 'items.*', 'shipping_total', 'region_id'],
      filters: { id: orderId },
    })
    const order = data[0]
    if (!order) throw new DrError('order_not_found', orderId, 404)
    if (order.metadata?.dr?.finalized) return order.metadata.dr
    const { data: carts } = await q(container).graph({ entity: 'order_cart', fields: ['cart_id'], filters: { order_id: orderId } }).catch(() => ({ data: [] as any[] }))
    const cartId = carts[0]?.cart_id
    const cart = cartId ? await retrieveCart(container, cartId) : null
    const dr: DrCartMeta | undefined = cart?.metadata?.dr
    if (!dr) return null // not a DR order
    const offer = await getOffer(container, dr.offer_id, dr.offer_version)
    const terms = resolveTerms(offer, dr.tier_id, dr.purchase)
    const display_id = brandDisplayId(order.display_id)
    const totalMinor = Math.round(Number(order.total) * 100)
    // Promotions: Medusa copied the cart adjustments onto the order; record the code(s) + amount for reporting / CS.
    const promos = await cartPromotions(container, cart)
    const orderDiscount = Math.max(0, Math.round((Number(order.original_total ?? order.total) - Number(order.total)) * 100)) || promos.discount_minor
    const renewal_promotions = renewalPromotionsOf(promos.applied)
    const firstRenewal = terms.renewal ? renewalCharge({ renewal_price_minor: terms.renewal.price_minor, shipping_minor: terms.renewal.shipping_minor, items: terms.renewal.items, renewal_promotions }, 1) : null
    const snapshot: any = {
      brand: DEFAULT_BRAND, display_id, offer: { offer_id: dr.offer_id, version: dr.offer_version, tier_id: dr.tier_id, purchase: dr.purchase, snapshot: offer },
      market: dr.market, locale: dr.locale, attribution: dr.attribution, experiment: dr.experiment, attribution_id: dr.attribution?.attribution_id,
      purchase_event_id: purchaseEventId(orderId), checkout_event_id: dr.purchase_event_id, marketing_consent: !!dr.marketing_consent, subscription_consent: dr.subscription_consent ?? null,
      payment_provider: dr.payment_provider, seller_entity: dr.seller_entity ?? sellerEntity(dr.payment_provider!), funnel_id: dr.funnel_id, funnel_version: dr.funnel_version, ...flagsOf(dr.test ? 'test' : dr.controlled_test ? 'controlled' : null), renewal_index: 0, is_renewal: false, total_minor: totalMinor, finalized: true,
      payment_method_ref: vaultRef(dr.payment_provider!, sessionData(cart, dr), dr, cartId).ref,
      next_payment_disclosed: terms.renewal ? { amount_minor: firstRenewal!.amount_minor, cadence_days: terms.renewal.cadence_days, ...(firstRenewal!.promo_minor ? { discount_minor: firstRenewal!.promo_minor } : {}) } : null,
      discount_minor: orderDiscount, promo_code: dr.promo_code ?? null,
      promotions: promos.applied.map(a => ({ code: a.code, promotion_id: a.promotion_id, label: a.label, automatic: a.automatic, discount_minor: a.discount_minor, applies_to_renewals: !!a.renewal, renewal_cycles: a.renewal?.cycles ?? null })),
    }
    let sub: any = null
    if (dr.purchase === 'subscription' && terms.renewal) {
      sub = await createSubscriptionFromOrder(container, { order, cart, dr, offer, terms, paymentSessionData: sessionData(cart, dr), renewalPromotions: renewal_promotions })
      snapshot.subscription_id = sub.id
    }
    await updateOrderWorkflow(container).run({ input: { id: orderId, user_id: 'system', metadata: { ...order.metadata, ...flagsOf(dr.test ? 'test' : dr.controlled_test ? 'controlled' : null), dr: snapshot } } as any })
    const pay = await orderPayment(container, orderId)
    const refs = paymentRefsFromSessionData(dr.payment_provider!, pay?.data ?? cart.payment_collection?.payment_sessions?.[0]?.data)
    // The amount actually charged (after promotions) — Klaviyo / Meta CAPI values use it, never the pre-discount price.
    const chargedMinor = pay?.amount != null ? Math.round(Number(pay.amount) * 100) : totalMinor
    await recordOrderCharge(container, {
      order_id: orderId, provider: dr.payment_provider!, amount_minor: chargedMinor, payment_id: refs.payment_id, charge_id: refs.charge_id,
      fee_minor: refs.financials?.fee_minor ?? null, net_minor: refs.financials?.net_minor ?? null, balance_transaction_id: refs.financials?.balance_transaction_id ?? null,
      subscription_id: snapshot.subscription_id ?? null, seller_entity: snapshot.seller_entity ?? null, test: !!dr.test, controlled_test: !!dr.controlled_test, kind_detail: 'first_order',
    })
    await container.resolve(Modules.CART).updateCarts(cartId, { metadata: { ...cart.metadata, dr: { ...dr, order_id: orderId } } })
    const customer = { id: order.customer_id ?? '', email: order.email, marketing_consent: !!dr.marketing_consent, first_name: order.shipping_address?.first_name, last_name: order.shipping_address?.last_name, phone: order.shipping_address?.phone ?? undefined, postal_code: order.shipping_address?.postal_code, city: order.shipping_address?.city, country_code: order.shipping_address?.country_code }
    const items = (order.items ?? []).map((i: any) => ({ sku: i.variant_sku, qty: Number(i.quantity), unit_minor: Math.round(Number(i.unit_price) * 100) }))
    // CAPI context: client ip/ua come from x-client-ip / x-client-ua on create-session (fallback: attribution.client_*); source url = the checkout URL, not the landing path
    const capiAttribution = dr.attribution ? { ...dr.attribution, client_ip_address: dr.client_ip ?? dr.attribution.client_ip_address, client_user_agent: dr.client_ua ?? dr.attribution.client_user_agent } : dr.attribution
    const sourceUrl = dr.checkout_url ?? process.env.DR_CHECKOUT_URL ?? 'https://ritora.shop/checkout'
    const base = { ...flagsOf(dr.test ? 'test' : dr.controlled_test ? 'controlled' : null), market: dr.market, locale: dr.locale, customer, order_id: orderId, currency: 'EUR' as const, attribution_id: dr.attribution?.attribution_id, offer: snapshot.offer && { offer_id: dr.offer_id, version: dr.offer_version, tier_id: dr.tier_id, purchase: dr.purchase } }
    await emitLifecycle(container, { ...base, name: 'Order Placed', event_id: purchaseEventId(orderId), value_minor: chargedMinor, ...(snapshot.promo_code || snapshot.promotions.length ? { discount_minor: orderDiscount, promo_codes: snapshot.promotions.map((p: any) => p.code) } : {}), items, renewal_index: 0, attribution: capiAttribution, experiment: dr.experiment, event_source_url: sourceUrl } as any)
    if (sub) await emitLifecycle(container, { ...base, name: 'Subscription Started', event_id: subscribeEventId(orderId), subscription_id: sub.id, value_minor: terms.renewal!.price_minor, attribution: capiAttribution, event_source_url: sourceUrl })
    return snapshot
  })
}
