import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { Modules } from '@medusajs/framework/utils'
import { randomUUID } from 'node:crypto'
import { seedRitora } from '../../src/lib/seed-ritora'
import { runRenewals } from '../../src/lib/subscriptions'
import { addDays } from '../../src/lib/offers'
import { HOLD_CREATED_BY, releaseLapsedHolds } from '../../src/lib/reservation'
import { setStripeClient } from '../../src/lib/payments/gateway'
import { resetPaypalTokenCache } from '../../src/lib/paypal'
import { setAirwallexHttp } from '../../src/lib/airwallex'
import { saveOfferVersion } from '../../src/lib/funnels'
import { seedPromotions } from '../../src/lib/seed-promotions'
import { RITORA_PROMOTIONS } from '../../scripts/seed-promotions'

/**
 * Mixed-cart checkout (owner P0 2026-12-06): several offers / packs / quantities, one-time AND subscription lines in ONE
 * session → ONE payment, ONE order, ONE subscription record holding only the recurring lines. Quote total = amount charged
 * = order total, on manual_test and on the REAL Stripe / PayPal / Airwallex provider modules (their HTTP faked in-process:
 * the Medusa providers, the payment sessions, completion, vaulting and the off-session renewal all run for real).
 */
jest.setTimeout(300_000)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 25_000): Promise<T> {
  const end = Date.now() + ms; let v = await fn()
  while (!ok(v) && Date.now() < end) { await wait(200); v = await fn() }
  return v
}
const VESPER = 'RIT-RELAX-POUCH-30-F2', BASELINE = 'RIT-METAB-POUCH-30-F2', PROTECT = 'RIT-SHIP-PROTECT'
/** The owner's example cart: Vesper 3+2 subscription ×1 + Baseline 2+1 one-time ×2 (+ shipping protection). Offers v7 (complementary
 *  packs, 2026-12-06): Vesper 3+2 = 3 Vesper + 2 Baseline; each Baseline 2+1 = 2 Baseline + 1 Vesper — prices are v6's. */
const EXAMPLE = [
  { offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription', qty: 1 },
  { offer_id: 'ritora-metabolism', tier_id: '2+1', purchase: 'one_time', qty: 2 },
]
const EXAMPLE_TOTAL = 6799 + 2 * 7499 + 495 // 222.92
const EXAMPLE_RENEWAL = 9999 + 495          // 104.94 every 28 days

// ---------- in-process provider fakes (what each provider's API would answer) ----------
const net = {
  stripe: { customers: [] as any[], intents: new Map<string, any>(), offSession: [] as any[] },
  paypal: { orders: new Map<string, any>(), vaultCharges: [] as any[] },
  awx: { customers: [] as any[], intents: new Map<string, any>(), confirms: [] as any[] },
}
let seq = 0
const clone = (x: any) => JSON.parse(JSON.stringify(x))
const fakeStripe = {
  customers: { create: async (p: any) => { const c = { id: `cus_mix${++seq}`, object: 'customer', email: p.email }; net.stripe.customers.push(c); return c } },
  paymentIntents: {
    create: async (p: any) => {
      const id = `pi_mix${++seq}`
      if (p.off_session && p.confirm) { // renewal: merchant-initiated on the saved card
        const pi = { id, object: 'payment_intent', amount: p.amount, currency: p.currency, customer: p.customer, payment_method: p.payment_method, status: 'succeeded', metadata: p.metadata,
          latest_charge: { id: `ch_mix${seq}`, object: 'charge', amount: p.amount, amount_captured: p.amount, balance_transaction: { id: `txn_mix${seq}`, fee: 120, net: p.amount - 120 } } }
        net.stripe.offSession.push(clone(pi)); return clone(pi)
      }
      const pi = { id, object: 'payment_intent', amount: p.amount, currency: p.currency, customer: p.customer ?? null, setup_future_usage: p.setup_future_usage ?? null, metadata: p.metadata ?? {},
        status: 'requires_payment_method', client_secret: `${id}_secret_mix`, payment_method: null, latest_charge: null, capture_method: 'automatic' }
      net.stripe.intents.set(id, pi); return clone(pi)
    },
    retrieve: async (id: string) => clone(net.stripe.intents.get(id)),
    update: async (id: string, p: any) => { Object.assign(net.stripe.intents.get(id), { amount: p.amount ?? net.stripe.intents.get(id).amount }); return clone(net.stripe.intents.get(id)) },
    capture: async (id: string) => clone(net.stripe.intents.get(id)),
    cancel: async (id: string) => { const pi = net.stripe.intents.get(id); if (pi) pi.status = 'canceled'; return clone(pi) },
  },
  charges: { retrieve: async (id: string) => ({ id, object: 'charge', balance_transaction: { id: 'txn_x', fee: 120, net: 0 } }) },
}
/** The browser's stripe.confirmPayment(): the intent succeeds with a card that is now saved for off_session use. */
function stripeConfirm(id: string) {
  const pi = net.stripe.intents.get(id)
  Object.assign(pi, { status: 'succeeded', payment_method: { id: `pm_mix${++seq}`, object: 'payment_method', type: 'card' },
    latest_charge: { id: `ch_first${seq}`, object: 'charge', amount: pi.amount, amount_captured: pi.amount, balance_transaction: { id: `txn_first${seq}`, fee: 300, net: pi.amount - 300 } } })
}
const json = (j: any, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } })
async function fakeFetch(u: any, init: any = {}): Promise<Response> {
  const url = String(u)
  const body = init.body && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : {}
  // ---- PayPal (v2 orders + vault)
  if (url.includes('paypal.com')) {
    if (url.endsWith('/v1/oauth2/token')) return json({ access_token: 'tok', expires_in: 3600 })
    if (url.endsWith('/v2/checkout/orders') && init.method === 'POST') {
      const id = `PPORD${++seq}`
      const pu = body.purchase_units[0]
      if (body.payment_source?.paypal?.vault_id) { // renewal on the vaulted wallet: captured at once
        net.paypal.vaultCharges.push({ id, vault_id: body.payment_source.paypal.vault_id, value: pu.amount.value, stored_credential: body.payment_source.paypal.stored_credential })
        return json({ id, status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: `CAPV${seq}`, status: 'COMPLETED', seller_receivable_breakdown: { paypal_fee: { value: '1.00' }, net_amount: { value: (Number(pu.amount.value) - 1).toFixed(2) } } }] } }] }, 201)
      }
      net.paypal.orders.set(id, { id, status: 'CREATED', value: pu.amount.value, vault: body.payment_source?.paypal?.attributes?.vault ?? null, custom_id: pu.custom_id })
      return json({ id, status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'payer-action', href: `https://paypal.test/approve/${id}` }] }, 201)
    }
    const cap = url.match(/\/v2\/checkout\/orders\/([^/]+)\/capture$/)
    if (cap) {
      const o = net.paypal.orders.get(cap[1]); o.status = 'COMPLETED'; o.capture_id = `CAP${++seq}`
      return json({ id: o.id, status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: o.capture_id, status: 'COMPLETED', amount: { value: o.value, currency_code: 'EUR' } }] } }],
        payment_source: { paypal: { attributes: { vault: o.vault ? { id: `VAULT${seq}`, status: 'VAULTED' } : undefined } } } }, 201)
    }
    const get = url.match(/\/v2\/checkout\/orders\/([^/?]+)$/)
    if (get) return json({ id: get[1], status: net.paypal.orders.get(get[1])?.status })
    if (url.includes('/v2/payments/captures/')) return json({ id: 'x', seller_receivable_breakdown: { paypal_fee: { value: '1.00' }, net_amount: { value: '0.00' } } })
    return json({ message: 'no route' }, 404)
  }
  // ---- Airwallex (payment intents + merchant-triggered consent)
  if (url.includes('airwallex.com')) {
    if (url.endsWith('/authentication/login')) return json({ token: 'awx-token' })
    if (url.endsWith('/pa/customers/create')) { const c = { id: `cus_awx${++seq}`, email: body.email }; net.awx.customers.push(c); return json(c, 201) }
    if (url.endsWith('/pa/payment_intents/create')) {
      const it = { id: `int_mix${++seq}`, client_secret: `awx_secret_${seq}`, amount: body.amount, currency: body.currency, customer_id: body.customer_id ?? null, status: 'REQUIRES_PAYMENT_METHOD', metadata: body.metadata }
      net.awx.intents.set(it.id, it); return json(it, 201)
    }
    const conf = url.match(/\/pa\/payment_intents\/([^/]+)\/confirm$/)
    if (conf) { // renewal: confirmed server-side on the stored consent
      const it = net.awx.intents.get(conf[1]); net.awx.confirms.push({ id: it.id, amount: it.amount, customer_id: body.customer_id, consent: body.payment_consent_reference?.id })
      Object.assign(it, { status: 'SUCCEEDED', latest_payment_attempt: { id: `att_r${++seq}` } }); return json(it)
    }
    const get = url.match(/\/pa\/payment_intents\/([^/?]+)$/)
    if (get) return json(net.awx.intents.get(get[1]))
    return json({ items: [] })
  }
  return realFetch(u, init)
}
const realFetch = globalThis.fetch
/** The browser confirms the Airwallex intent with payment_consent {merchant, scheduled}: it succeeds and stores a consent. */
function awxConfirm(id: string) { Object.assign(net.awx.intents.get(id), { status: 'SUCCEEDED', latest_payment_attempt: { id: `att_${++seq}`, payment_consent_id: `cst_mix${seq}` } }) }

// The three real provider modules are registered (medusa-config reads these before the runner's `env` applies, hence
// module level) and enabled on the seeded regions. Fake credentials: no real network is ever used (fakes above).
Object.assign(process.env, { STRIPE_API_KEY: 'sk_test_mixedcart', PAYPAL_CLIENT_ID: 'pp-id', PAYPAL_CLIENT_SECRET: 'pp-secret', AIRWALLEX_CLIENT_ID: 'awx-id', AIRWALLEX_API_KEY: 'awx-key' })

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    const hdr = (extra: Record<string, string> = {}) => ({ headers: { 'x-publishable-api-key': pk, ...extra } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a' }, market: 'es', device: 'mobile' })
    const experiment = { experiment_id: 'e1', arm: 'A', page_version: 'p@1', checkout_version: 'standard@1' }
    const consent = () => ({ accepted: true, text_key: 'consent.subscription.es', shown_at: new Date().toISOString() })
    const C = () => getContainer()
    const sub = async (id: string) => (await (C().resolve('dr_subscription') as any).listDrSubscriptions({ id }))[0]
    const cartMeta = async (id: string) => (await C().resolve('cart').listCarts({ id }, { select: ['id', 'metadata'] }))[0].metadata.dr
    const ledger = (f: any) => (C().resolve('dr_event') as any).listDrPaymentLedgers(f)
    const orderOf = async (id: string) => (await C().resolve('query').graph({ entity: 'order', fields: ['id', 'total', 'metadata', 'items.*', 'shipping_total', 'payment_collections.payments.*'], filters: { id } })).data[0]
    const minor = (v: unknown) => Math.round(Number(v) * 100)
    const holdRows = (cartId: string) => (C().resolve('inventory') as any).listReservationItems({ external_id: `drhold:${cartId}`, created_by: HOLD_CREATED_BY })
    const itemIdOf = async (sku: string) => (await (C().resolve('inventory') as any).listInventoryItems({ sku }))[0].id

    async function create(body: Record<string, unknown>) {
      const s = await api.post('/store/dr/checkout/sessions', { market: 'es', locale: 'es-ES', attribution: attribution(), experiment, ...body }, hdr())
      expect(s.status).toBe(201)
      return s.data
    }
    const contact = (id: string, email = `mix+${randomUUID().slice(0, 8)}@example.com`) => api.patch(`/store/dr/checkout/sessions/${id}`, { email, marketing_consent: true, shipping_address: addr }, hdr()).then(() => email)
    const complete = async (id: string) => (await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: `c-${id}` }, hdr())).data

    beforeAll(async () => {
      pk = (await seedRitora(C())).publishable_key
      await seedPromotions(C(), RITORA_PROMOTIONS)
      // the registered Stripe provider talks to the fake API (as Stripe.js / the Stripe API would answer); same client for the off-session charger
      const stripeProvider = (C().resolve(Modules.PAYMENT) as any).paymentProviderService_.retrieveProvider('pp_stripe_stripe')
      stripeProvider.stripe_ = fakeStripe
      setStripeClient(fakeStripe)
      setAirwallexHttp(null)
      resetPaypalTokenCache()
      globalThis.fetch = fakeFetch as any
    })
    afterAll(() => { globalThis.fetch = realFetch; setStripeClient(null) })

    it('quote: the owner example (Vesper 3+2 subscription ×1 + Baseline 2+1 one-time ×2 + protection) — every line, one guide, next payment = recurring lines only', async () => {
      const s = await create({ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription', lines: EXAMPLE, addon_ids: ['shipping-protection'] })
      const q = s.quote
      expect(q.total_now_minor).toBe(EXAMPLE_TOTAL); expect(q.subtotal_minor).toBe(EXAMPLE_TOTAL); expect(q.shipping_minor).toBe(0); expect(q.discount_minor).toBe(0)
      expect(q.cart_lines.map((c: any) => [c.line_index, c.offer_id, c.tier_id, c.purchase, c.qty, c.units, c.unit_minor, c.total_minor, c.renewal_total_minor, c.title])).toEqual([
        [0, 'ritora-relax', '3+2', 'subscription', 1, 5, 6799, 6799, 9999, 'Ritora [01] Vesper'],
        [1, 'ritora-metabolism', '2+1', 'one_time', 2, 6, 7499, 14998, null, 'Ritora [02] Baseline'],
      ])
      expect(q.cart_lines[0].compare_at_minor).toBe(10999)
      const packs = q.lines.filter((l: any) => l.kind === 'pack')
      expect(packs.every((l: any) => typeof l.line_index === 'number' && l.offer_id && l.tier_id && l.purchase)).toBe(true)
      for (const c of q.cart_lines) expect(packs.filter((l: any) => l.line_index === c.line_index).reduce((n: number, l: any) => n + l.total_minor, 0)).toBe(c.total_minor)
      expect(packs.filter((l: any) => l.line_index === 1).every((l: any) => l.recurring === false)).toBe(true)
      const units = (i: number, sku: string) => packs.filter((l: any) => l.line_index === i && l.sku === sku).reduce((n: number, l: any) => n + l.qty, 0)
      expect([units(0, VESPER), units(0, BASELINE), units(1, BASELINE), units(1, VESPER)]).toEqual([3, 2, 4, 2]) // v7 complementary packs
      expect(q.lines.filter((l: any) => l.sku === PROTECT)).toEqual([expect.objectContaining({ qty: 1, total_minor: 495, recurring: true, addon_id: 'shipping-protection' })])
      expect(q.lines.filter((l: any) => l.kind === 'gift').map((l: any) => l.bonus_id)).toEqual(['guide-routine'])
      expect(q.next_payment).toMatchObject({ amount_minor: EXAMPLE_RENEWAL, cadence_days: 28, units: 5, shipping_minor: 0, date: addDays(new Date(), 28).toISOString().slice(0, 10) })
      expect(q.next_payment.items.map((i: any) => [i.sku, i.qty, i.total_minor, i.kind, i.line_index ?? null])).toEqual([[VESPER, 3, 6000, 'pack', 0], [BASELINE, 2, 3999, 'pack', 0], [PROTECT, 1, 495, 'addon', null]])
      expect(q.offer).toMatchObject({ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription', version: 7 })
      expect(q.consent_text_key).toBe('consent.subscription.es')
      // restore (clean URL) returns the locked lines
      const r = await api.get(`/store/dr/checkout/session/${s.session_id}`, hdr({ 'x-dr-session-token': s.token }))
      expect(r.data.session.lines).toEqual([
        { line_index: 0, offer_id: 'ritora-relax', offer_version: 7, tier_id: '3+2', purchase: 'subscription', qty: 1 },
        { line_index: 1, offer_id: 'ritora-metabolism', offer_version: 7, tier_id: '2+1', purchase: 'one_time', qty: 2 }])
      expect(r.data.session).toMatchObject({ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription', addon_ids: ['shipping-protection'] })
      expect(r.data.quote.total_now_minor).toBe(EXAMPLE_TOTAL)
    })

    it('manual_test end-to-end: ONE payment = quote = order total; one order with every line; the subscription holds only the recurring lines and renews at their sum', async () => {
      const s = await create({ lines: EXAMPLE, addon_ids: ['shipping-protection'] })
      // one reservation over every line's SKU × qty (protection is not stock)
      const dr = await cartMeta(s.session_id)
      const rows = await holdRows(s.session_id)
      expect(rows.map((r: any) => r.id).sort()).toEqual([...dr.hold.ids].sort())
      const byItem = Object.fromEntries(rows.map((r: any) => [r.inventory_item_id, Number(r.quantity)]))
      expect(byItem).toEqual({ [await itemIdOf(VESPER)]: 5, [await itemIdOf(BASELINE)]: 6 })
      expect(Date.parse(s.quote.reservation.expires_at) - Date.now()).toBeGreaterThan(9 * 60_000)

      const email = await contact(s.session_id)
      // a subscription line ⇒ affirmative consent is required, exactly as on a single subscription session
      await expect(api.post(`/store/dr/checkout/sessions/${s.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'p' }, hdr())).rejects.toMatchObject({ response: { status: 422, data: { code: 'subscription_consent_required' } } })
      const pay = await api.post(`/store/dr/checkout/sessions/${s.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'p', subscription_consent: consent() }, hdr())
      expect(pay.data.quote.total_now_minor).toBe(EXAMPLE_TOTAL)
      const c = await complete(s.session_id)
      expect(c).toMatchObject({ status: 'completed', order_id: expect.stringMatching(/^order_/), subscription_id: expect.stringMatching(/^drsub/) })
      expect(await holdRows(s.session_id)).toHaveLength(0) // the checkout hold is released (Medusa reserved the order lines)

      const o = await orderOf(c.order_id)
      expect(minor(o.total)).toBe(EXAMPLE_TOTAL); expect(o.metadata.dr.total_minor).toBe(EXAMPLE_TOTAL)
      expect(minor(o.payment_collections[0].payments[0].amount)).toBe(EXAMPLE_TOTAL) // ONE payment for the whole order
      expect(await ledger({ order_id: c.order_id })).toEqual([expect.objectContaining({ kind: 'charge', amount_minor: EXAMPLE_TOTAL })])
      const qty = (sku: string) => o.items.filter((i: any) => i.variant_sku === sku).reduce((n: number, i: any) => n + Number(i.quantity), 0)
      expect([qty(VESPER), qty(BASELINE), qty(PROTECT)]).toEqual([5, 6, 1])
      expect(o.items.filter((i: any) => i.metadata.line_index === 1).every((i: any) => i.metadata.purchase === 'one_time' && i.metadata.recurring === false)).toBe(true)
      expect(o.items.filter((i: any) => i.metadata.line_index === 0).every((i: any) => i.metadata.purchase === 'subscription' && i.metadata.recurring === true)).toBe(true)
      expect(o.metadata.dr).toMatchObject({ offer: { offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription' }, bonuses: [{ bonus_id: 'guide-routine', kind: 'digital_guide' }], recurring_total_minor: EXAMPLE_RENEWAL, cadence_days: 28,
        next_payment_disclosed: { amount_minor: EXAMPLE_RENEWAL, cadence_days: 28 }, addon_ids: ['shipping-protection'] })
      expect(o.metadata.dr.cart_lines.map((l: any) => [l.offer_id, l.tier_id, l.purchase, l.qty, l.total_minor])).toEqual([['ritora-relax', '3+2', 'subscription', 1, 6799], ['ritora-metabolism', '2+1', 'one_time', 2, 14998]])

      const sb = await sub(c.subscription_id)
      expect(sb).toMatchObject({ status: 'active', offer_id: 'ritora-relax', offer_version: 7, tier_id: '3+2', cadence_days: 28, items: [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }], renewal_price_minor: 9999, shipping_minor: 0, email, consent: expect.objectContaining({ accepted: true }) })
      expect(sb.lines.map((l: any) => [l.sku, l.qty, l.renewal_price_minor, l.kind])).toEqual([[VESPER, 3, 6000, 'pack'], [BASELINE, 2, 3999, 'pack'], [PROTECT, 1, 495, 'addon']])
      expect(sb.lines.some((l: any) => l.line_index === 1)).toBe(false) // one-time lines never recur
      // the confirmation page
      const sum = (await api.get(`/store/dr/orders/${c.order_id}/summary`, hdr({ 'x-dr-bff-secret': 'test-bff' }))).data.summary
      expect(sum).toMatchObject({ total_minor: EXAMPLE_TOTAL, subscription: { amount_minor: EXAMPLE_RENEWAL, cadence_days: 28 }, bonuses: [{ bonus_id: 'guide-routine', kind: 'digital_guide' }] })
      expect(sum.cart_lines).toHaveLength(2)
      expect(sum.lines.filter((l: any) => l.line_index === 1).every((l: any) => l.purchase === 'one_time')).toBe(true)
      // events carry every line
      const ev = await until(() => (C().resolve('dr_event') as any).listDrEventLogs({ order_id: c.order_id }), l => l.some((e: any) => e.name === 'Subscription Started') && l.some((e: any) => e.name === 'Order Placed'))
      const placed = ev.find((e: any) => e.name === 'Order Placed').payload
      expect(placed.value_minor).toBe(EXAMPLE_TOTAL)
      expect(placed.items.filter((i: any) => i.kind === 'gift')).toHaveLength(1)
      expect(ev.find((e: any) => e.name === 'Subscription Started').payload).toMatchObject({ value_minor: EXAMPLE_RENEWAL })

      // renewal: ONLY the recurring lines, at their renewal prices
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      const ro = await orderOf(rep.orders[rep.charged.indexOf(c.subscription_id)])
      expect(ro.metadata.dr).toMatchObject({ is_renewal: true, renewal_index: 1, subscription_id: c.subscription_id, total_minor: EXAMPLE_RENEWAL })
      const rq = (sku: string) => ro.items.filter((i: any) => i.variant_sku === sku).reduce((n: number, i: any) => n + Number(i.quantity), 0)
      expect([rq(VESPER), rq(BASELINE), rq(PROTECT)]).toEqual([3, 2, 1]) // the Vesper 3+2 composition only: the one-time Baseline packs never recur
      expect(ro.items.reduce((n: number, i: any) => n + minor(i.unit_price) * Number(i.quantity), 0)).toBe(EXAMPLE_RENEWAL)
      expect(await ledger({ order_id: ro.id })).toEqual([expect.objectContaining({ amount_minor: EXAMPLE_RENEWAL })])
    })

    it('2 products × different packs, qty > 1, one-time only: no consent, no subscription, guide once, totals match', async () => {
      const s = await create({ lines: [{ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'one_time', qty: 1 }, { offer_id: 'ritora-metabolism', tier_id: '1x', purchase: 'one_time', qty: 3 }, { offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'one_time', qty: 1 }] })
      const q = s.quote
      expect(q.cart_lines.map((c: any) => [c.offer_id, c.tier_id, c.qty, c.total_minor])).toEqual([['ritora-relax', '3+2', 2, 21998], ['ritora-metabolism', '1x', 3, 11997]]) // duplicate line merged
      expect(q.total_now_minor).toBe(21998 + 11997)
      expect(q.next_payment).toBeNull(); expect(q.consent_text_key).toBe(''); expect(q.offer.purchase).toBe('one_time')
      expect(q.lines.filter((l: any) => l.kind === 'gift')).toHaveLength(1)
      await contact(s.session_id)
      await api.post(`/store/dr/checkout/sessions/${s.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'p' }, hdr())
      const c = await complete(s.session_id)
      expect(c.status).toBe('completed'); expect(c.subscription_id).toBeUndefined()
      const o = await orderOf(c.order_id)
      expect(minor(o.total)).toBe(q.total_now_minor)
      expect(o.items.reduce((n: number, i: any) => n + Number(i.quantity), 0)).toBe(10 + 3)
    })

    it('PATCH: lines replace the cart (a single-offer session becomes mixed), the hold follows the new lines; tier/purchase on a mixed session → 422', async () => {
      const s = await create({ offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'one_time' })
      expect(s.quote.cart_lines).toBeUndefined()
      const holdBefore = (await cartMeta(s.session_id)).hold.ids
      const u = await api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { lines: EXAMPLE, addon_ids: ['shipping-protection', 'complement-metabolism'] }, hdr())
      // complement resolved on the relax line (the subscription line) → it recurs at its renewal price
      expect(u.data.quote.total_now_minor).toBe(EXAMPLE_TOTAL + 1360)
      expect(u.data.quote.next_payment.amount_minor).toBe(EXAMPLE_RENEWAL + 2499)
      const after = await cartMeta(s.session_id)
      expect(after.lines).toHaveLength(2); expect(after).toMatchObject({ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription' })
      expect(await (C().resolve('inventory') as any).listReservationItems({ id: holdBefore })).toHaveLength(0) // old hold released
      const rows = await holdRows(s.session_id)
      expect(Object.fromEntries(rows.map((r: any) => [r.inventory_item_id, Number(r.quantity)]))).toEqual({ [await itemIdOf(VESPER)]: 5, [await itemIdOf(BASELINE)]: 6 + 1 })
      await expect(api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { tier_id: '1x' }, hdr())).rejects.toMatchObject({ response: { status: 422, data: { code: 'session_has_lines' } } })
      const v = await api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { lines: [{ offer_id: 'ritora-routine', tier_id: '1x', purchase: 'one_time', qty: 1 }], addon_ids: [] }, hdr())
      expect(v.data.quote.total_now_minor).toBe(6999); expect(v.data.quote.next_payment).toBeNull()
      // lapse: the abandoned hold is released by the job
      const dr = await cartMeta(s.session_id)
      const lapsedAt = new Date(Date.now() - 1000).toISOString()
      await (C().resolve('inventory') as any).updateReservationItems(dr.hold.ids.map((id: string) => ({ id, metadata: { cart_id: s.session_id, expires_at: lapsedAt } })))
      expect(await releaseLapsedHolds(C())).toEqual(expect.arrayContaining(dr.hold.ids))
      expect(await holdRows(s.session_id)).toHaveLength(0)
    })

    it('discount code on a mixed cart: the Medusa promotion over every line; quote = payment = order total; renewals at full price', async () => {
      const s = await create({ lines: EXAMPLE, addon_ids: ['shipping-protection'], promo_code: '10OFF' })
      const q = s.quote
      expect(s.promotion_error).toBeUndefined()
      expect(q.subtotal_minor).toBe(EXAMPLE_TOTAL); expect(q.promo_code).toBe('10OFF')
      expect(q.discount_minor).toBeGreaterThan(0)
      expect(q.total_now_minor).toBe(EXAMPLE_TOTAL - q.discount_minor)
      expect(Math.abs(q.discount_minor - Math.round(EXAMPLE_TOTAL * 0.1))).toBeLessThanOrEqual(2) // 10 % of the whole cart (per-line rounding)
      expect(q.next_payment.amount_minor).toBe(EXAMPLE_RENEWAL) // a checkout code discounts the first order only
      await contact(s.session_id)
      const pay = await api.post(`/store/dr/checkout/sessions/${s.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'p', subscription_consent: consent() }, hdr())
      expect(pay.data.quote.total_now_minor).toBe(q.total_now_minor)
      const c = await complete(s.session_id)
      const o = await orderOf(c.order_id)
      expect(minor(o.total)).toBe(q.total_now_minor)
      expect(minor(o.payment_collections[0].payments[0].amount)).toBe(q.total_now_minor)
      expect(o.metadata.dr).toMatchObject({ promo_code: '10OFF', discount_minor: q.discount_minor, total_minor: q.total_now_minor })
      expect(await ledger({ order_id: c.order_id })).toEqual([expect.objectContaining({ amount_minor: q.total_now_minor })])
      expect((await sub(c.subscription_id)).lines.map((l: any) => l.renewal_price_minor)).toEqual([6000, 3999, 495])
    })

    it('hold lapse on a mixed cart: released, and each line re-priced from its offer\'s CURRENT version (the others keep theirs)', async () => {
      const s = await create({ lines: EXAMPLE, addon_ids: ['shipping-protection'] })
      const dr = await cartMeta(s.session_id)
      const lapsedAt = new Date(Date.now() - 1000).toISOString()
      await C().resolve('cart').updateCarts(s.session_id, { metadata: { dr: { ...dr, hold: { ...dr.hold, expires_at: lapsedAt } } } })
      await (C().resolve('inventory') as any).updateReservationItems(dr.hold.ids.map((id: string) => ({ id, metadata: { cart_id: s.session_id, expires_at: lapsedAt } })))
      expect(await releaseLapsedHolds(C())).toEqual(expect.arrayContaining(dr.hold.ids))
      const cur = (await api.get('/store/dr/offers/ritora-metabolism', hdr())).data.offer
      const next = await saveOfferVersion(C(), { ...cur, tiers: cur.tiers.map((t: any) => t.tier_id !== '2+1' ? t : { ...t, one_time: { ...t.one_time, price_minor: 7299 } }) })
      try {
        const g = await api.get(`/store/dr/checkout/sessions/${s.session_id}`, hdr())
        expect(g.data.quote).toMatchObject({ reservation: null, reservation_expired: true, total_now_minor: 6799 + 2 * 7299 + 495 })
        expect(g.data.quote.cart_lines.map((c: any) => [c.offer_id, c.offer_version])).toEqual([['ritora-relax', 7], ['ritora-metabolism', next.version]])
        const p = await api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { email: 'lapse-mix@example.com' }, hdr()) // the buyer is back: a new hold over every line
        expect(p.data.quote.reservation.expires_at).toBeTruthy()
        expect(Object.fromEntries((await holdRows(s.session_id)).map((r: any) => [r.inventory_item_id, Number(r.quantity)]))).toEqual({ [await itemIdOf(VESPER)]: 5, [await itemIdOf(BASELINE)]: 6 })
      } finally {
        const rec = (await (C().resolve('dr_offer') as any).listOfferVersionRecords({ offer_id: 'ritora-metabolism', version: next.version }))[0]
        await (C().resolve('dr_offer') as any).updateOfferVersionRecords({ id: rec.id, status: 'retired' })
      }
    })

    it('refuses invalid carts before anything is created', async () => {
      const bad = async (body: any, status: number, code: string) => expect(api.post('/store/dr/checkout/sessions', { market: 'es', locale: 'es-ES', attribution: attribution(), experiment, ...body }, hdr())).rejects.toMatchObject({ response: { status, data: { code } } })
      await bad({ lines: [] }, 422, 'invalid_lines')
      await bad({ lines: [{ offer_id: 'ritora-relax', tier_id: '1x', purchase: 'one_time', qty: 0 }] }, 422, 'invalid_lines')
      await bad({ lines: [{ offer_id: 'nope', tier_id: '1x', purchase: 'one_time', qty: 1 }] }, 404, 'offer_not_found')
      await bad({ lines: [{ offer_id: 'ritora-relax', tier_id: '9x', purchase: 'one_time', qty: 1 }] }, 404, 'tier_not_found')
      await bad({ lines: [{ offer_id: 'ritora-pp-relax', tier_id: '1x', purchase: 'one_time', qty: 1 }] }, 422, 'offer_not_sellable')
      await bad({ lines: [{ offer_id: 'ritora-routine', tier_id: '1x', purchase: 'one_time', qty: 1 }], addon_ids: ['complement-relax'] }, 422, 'addon_not_allowed')
      await bad({ lines: EXAMPLE, order_bump_offer_ids: ['ritora-metabolism'] }, 422, 'bumps_not_supported')
    })

    it('single-offer sessions are unchanged (no cart_lines, no line fields)', async () => {
      const s = await create({ offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription', addon_ids: ['shipping-protection'] })
      expect(s.quote.cart_lines).toBeUndefined()
      expect(s.quote.lines.some((l: any) => 'line_index' in l || 'offer_id' in l)).toBe(false)
      expect(s.quote).toMatchObject({ total_now_minor: 4999 + 495, next_payment: { amount_minor: 6999 + 495 }, offer: { offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription' } })
      expect((await cartMeta(s.session_id)).lines).toBeUndefined()
    })

    // ---------- the three real providers, mixed cart ----------
    async function mixedFor(provider: string) {
      const s = await create({ lines: EXAMPLE, addon_ids: ['shipping-protection'] })
      const email = await contact(s.session_id)
      const pay = await api.post(`/store/dr/checkout/sessions/${s.session_id}/payment`, { provider, idempotency_key: `p-${provider}`, subscription_consent: consent() }, hdr())
      expect(pay.data.quote.total_now_minor).toBe(EXAMPLE_TOTAL)
      return { s, email, pay: pay.data }
    }
    async function assertOrderAndRenewal(c: any, provider: string, ref: RegExp) {
      expect(c).toMatchObject({ status: 'completed', subscription_id: expect.any(String) })
      const o = await orderOf(c.order_id)
      expect(minor(o.total)).toBe(EXAMPLE_TOTAL)
      expect(o.payment_collections[0].payments.map((p: any) => minor(p.amount))).toEqual([EXAMPLE_TOTAL]) // ONE charge
      expect(o.metadata.dr).toMatchObject({ payment_provider: provider, total_minor: EXAMPLE_TOTAL })
      expect(await ledger({ order_id: c.order_id, kind: 'charge' })).toEqual([expect.objectContaining({ provider, amount_minor: EXAMPLE_TOTAL })])
      const sb = await sub(c.subscription_id)
      expect(sb.payment_provider).toBe(provider); expect(sb.payment_method_ref).toMatch(ref)
      expect(sb.lines.map((l: any) => [l.sku, l.qty, l.renewal_price_minor])).toEqual([[VESPER, 3, 6000], [BASELINE, 2, 3999], [PROTECT, 1, 495]])
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      expect(rep.charged).toContain(c.subscription_id)
      const ro = await orderOf(rep.orders[rep.charged.indexOf(c.subscription_id)])
      expect(ro.metadata.dr.total_minor).toBe(EXAMPLE_RENEWAL)
      expect(await ledger({ order_id: ro.id, kind: 'charge' })).toEqual([expect.objectContaining({ provider, amount_minor: EXAMPLE_RENEWAL })])
      return sb
    }

    it('Stripe: one PaymentIntent for the whole cart with setup_future_usage=off_session on the customer; renewal charges the saved card off-session', async () => {
      const { pay, s } = await mixedFor('stripe')
      const pi = [...net.stripe.intents.values()].find(x => x.client_secret === pay.client_secret)
      expect(pi).toMatchObject({ amount: EXAMPLE_TOTAL, currency: 'eur', setup_future_usage: 'off_session', customer: expect.stringMatching(/^cus_mix/) })
      expect(pi.metadata).toMatchObject({ dr_kind: 'checkout', offer_id: 'ritora-relax', purchase: 'subscription' })
      stripeConfirm(pi.id) // Stripe.js confirmPayment in the browser
      expect(pi.metadata.cart_id).toBe(s.session_id)
      const c = await complete(s.session_id)
      const sb = await assertOrderAndRenewal(c, 'stripe', /^cus_mix\d+\|pm_mix\d+$/)
      const renewal = net.stripe.offSession.find(x => x.metadata.subscription_id === sb.id)
      expect(renewal).toMatchObject({ amount: EXAMPLE_RENEWAL, customer: pi.customer, payment_method: sb.payment_method_ref.split('|')[1] })
    })

    it('PayPal: one order for the whole cart with vaulting requested; the vaulted wallet is charged for the renewal', async () => {
      const { pay, s } = await mixedFor('paypal')
      const o = net.paypal.orders.get(pay.paypal_order_id)
      expect(o).toMatchObject({ value: (EXAMPLE_TOTAL / 100).toFixed(2), vault: { store_in_vault: 'ON_SUCCESS', usage_type: 'MERCHANT' } })
      o.status = 'APPROVED' // the buyer approves in the PayPal sheet
      const c = await complete(s.session_id)
      const sb = await assertOrderAndRenewal(c, 'paypal', /^vault:VAULT\d+$/)
      expect(net.paypal.vaultCharges.find(x => `vault:${x.vault_id}` === sb.payment_method_ref)).toMatchObject({ value: (EXAMPLE_RENEWAL / 100).toFixed(2), stored_credential: { payment_initiator: 'MERCHANT', usage: 'SUBSEQUENT' } })
    })

    it('Airwallex: one intent for the whole cart on an Airwallex customer (merchant-triggered consent); the renewal confirms on that consent', async () => {
      const { pay, s, email } = await mixedFor('airwallex')
      const it = net.awx.intents.get(pay.intent_id)
      expect(it).toMatchObject({ amount: EXAMPLE_TOTAL / 100, currency: 'EUR', customer_id: expect.stringMatching(/^cus_awx/) })
      expect(net.awx.customers.find(x => x.id === it.customer_id)!.email).toBe(email)
      const session = (await C().resolve('query').graph({ entity: 'cart', fields: ['payment_collection.payment_sessions.*'], filters: { id: s.session_id } })).data[0].payment_collection.payment_sessions.find((x: any) => x.provider_id === 'pp_airwallex_airwallex')
      expect(session.data).toMatchObject({ vault: true, payment_consent: { next_triggered_by: 'merchant', merchant_trigger_reason: 'scheduled' } })
      awxConfirm(it.id) // the browser confirms with the payment_consent
      const c = await complete(s.session_id)
      const sb = await assertOrderAndRenewal(c, 'airwallex', /^awx:cus_awx\d+\|cst_mix\d+$/)
      const [, consent] = sb.payment_method_ref.replace(/^awx:/, '').split('|')
      const conf = net.awx.confirms.find(x => x.consent === consent)
      expect(conf).toMatchObject({ amount: EXAMPLE_RENEWAL / 100, customer_id: it.customer_id })
    })
  },
})
