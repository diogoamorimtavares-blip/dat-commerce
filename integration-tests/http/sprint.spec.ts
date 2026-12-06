import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { seedRitora } from '../../src/lib/seed-ritora'
import { createSubscriptionFromOrder, runRenewals } from '../../src/lib/subscriptions'
import { addDays } from '../../src/lib/offers'
import { saveOfferVersion } from '../../src/lib/funnels'
import { HOLD_CREATED_BY, releaseLapsedHolds } from '../../src/lib/reservation'
import { setStripeClient } from '../../src/lib/payments/gateway'
import { setAirwallexHttp } from '../../src/lib/airwallex'
import { resetPaypalTokenCache } from '../../src/lib/paypal'

/**
 * Ritora final sprint (2026-12-06): 28-day cadence, add-ons (complement + shipping protection), guide on 2+1 / 3+2, always-free shipping,
 * 10-minute cart hold (inventory reservation + price lock), clean-URL session restore, subscription lines + portal,
 * events with every line, and payment parity (Stripe / PayPal / Airwallex: same lines, same record, same renewal path).
 */
jest.setTimeout(240_000)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 25_000): Promise<T> {
  const end = Date.now() + ms; let v = await fn()
  while (!ok(v) && Date.now() < end) { await wait(200); v = await fn() }
  return v
}
// served offers are Formula 2 (v6): new sales use the -F2 SKUs; RELAX1 = the Formula 1 SKU of records sold before
const RELAX = 'RIT-RELAX-POUCH-30-F2', METAB = 'RIT-METAB-POUCH-30-F2', PROTECT = 'RIT-SHIP-PROTECT', RELAX1 = 'RIT-RELAX-POUCH-30'

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    const hdr = (extra: Record<string, string> = {}) => ({ headers: { 'x-publishable-api-key': pk, ...extra } })
    const bff = (email: string, extra: Record<string, string> = {}) => ({ headers: { 'x-publishable-api-key': pk, 'x-dr-bff-secret': 'test-bff', 'x-dr-customer-email': email, ...extra } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a', utm_campaign: 'c1' }, market: 'es', device: 'mobile' })
    const experiment = { experiment_id: 'e1', arm: 'A_storefront_pdp__standard_checkout', page_version: 'p@1', checkout_version: 'standard@1' }
    const C = () => getContainer()
    const subSvc = () => C().resolve('dr_subscription') as any
    const sub = async (id: string) => (await subSvc().listDrSubscriptions({ id }))[0]
    const cartMeta = async (id: string) => (await C().resolve('cart').listCarts({ id }, { select: ['id', 'metadata'] }))[0].metadata.dr
    const holds = (ids: string[]) => (C().resolve('inventory') as any).listReservationItems({ id: ids, created_by: HOLD_CREATED_BY })
    const reservedFor = async (sku: string) => {
      const inv: any = C().resolve('inventory'); const [item] = await inv.listInventoryItems({ sku })
      const lv = await inv.listInventoryLevels({ inventory_item_id: item.id }); return lv.reduce((n: number, l: any) => n + Number(l.reserved_quantity), 0)
    }

    async function session(body: Record<string, unknown> = {}) {
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription', market: 'es', locale: 'es-ES', attribution: attribution(), experiment, ...body }, hdr())
      expect(s.status).toBe(201)
      return s.data
    }
    async function finish(id: string, email = `s+${randomUUID().slice(0, 8)}@example.com`, purchase = 'subscription') {
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, marketing_consent: true, shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', subscription_consent: purchase === 'subscription' ? { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } : undefined }, hdr())
      const c = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      expect(c.data.status).toBe('completed')
      return { ...c.data, email }
    }

    beforeAll(async () => { pk = (await seedRitora(C())).publishable_key })

    it('new subscriptions: 28-day cadence, renewal = pack quantity, guide on 2+1 + 3+2 only, free shipping, no add-on unless chosen', async () => {
      // v7 = v6 terms (Formula 2 SKUs, post-purchase list, complement refill 24.99, pack prices as v4) with complementary packs
      for (const [tier, units, now, renew, own, other] of [['1x', 1, 3299, 3799, 1, 0], ['2+1', 3, 4999, 6999, 2, 1], ['3+2', 5, 6799, 9999, 3, 2]] as const) {
        const s = await session({ tier_id: tier })
        const q = s.quote
        expect(q.offer.version).toBe(7)
        expect(q.lines.filter((l: any) => l.kind === 'addon')).toEqual([]) // never pre-selected
        expect(q.total_now_minor).toBe(now)
        expect(q.next_payment).toMatchObject({ amount_minor: renew, cadence_days: 28, units })
        expect(q.next_payment.items.map((i: any) => [i.sku, i.qty, i.kind])).toEqual([[RELAX, own, 'pack'], ...(other ? [[METAB, other, 'pack']] : [])])
        expect(q.next_payment.items.reduce((n: number, i: any) => n + i.total_minor, 0)).toBe(renew)
        expect(q.next_payment.date).toBe(addDays(new Date(), 28).toISOString().slice(0, 10))
        const gifts = q.lines.filter((l: any) => l.kind === 'gift')
        expect(q.shipping_minor).toBe(0)
        expect(gifts).toEqual(tier !== '1x' ? [expect.objectContaining({ bonus_id: 'guide-routine', is_gift: true, total_minor: 0, recurring: false })] : [])
      }
      // one-time: the same pack, no next payment, no renewal flags
      const o = await session({ tier_id: '1x', purchase: 'one_time', addon_ids: ['shipping-protection'] })
      expect(o.quote.next_payment).toBeNull(); expect(o.quote.total_now_minor).toBe(3999 + 0 + 495) // shipping always free
      expect(o.quote.lines.find((l: any) => l.sku === PROTECT)).toMatchObject({ kind: 'addon', addon_id: 'shipping-protection', recurring: false })
    })

    it('add-ons on the session: lines, totals, next_payment sums every recurring line; PATCH changes them; unknown → 422', async () => {
      const s = await session({ addon_ids: ['complement-metabolism', 'shipping-protection', 'shipping-protection'] })
      const q = s.quote
      // (the pack's 49.99 is spread cent-exact over its 3 pouches, so it can be 2 pack lines with the same SKU)
      expect([...new Set(q.lines.map((l: any) => JSON.stringify([l.sku, l.kind, l.addon_id ?? null, l.recurring])))].map((x: any) => JSON.parse(x))).toEqual([
        [RELAX, 'pack', null, true], [METAB, 'pack', null, true], [METAB, 'addon', 'complement-metabolism', true], [PROTECT, 'addon', 'shipping-protection', true], ['bonus:guide-routine', 'gift', null, false]]) // v7 2+1 = 2 Vesper + 1 Baseline
      expect(q.lines.find((l: any) => l.sku === METAB && l.kind === 'addon')).toMatchObject({ unit_minor: 1360, compare_at_minor: 3999 })
      expect(q.total_now_minor).toBe(4999 + 1360 + 495)
      // complement: 13.60 on the first order, 24.99 per refill (owner 2026-12-06, offer v5)
      expect(q.next_payment).toMatchObject({ amount_minor: 6999 + 2499 + 495, units: 4, cadence_days: 28 })
      expect(q.next_payment.items.map((i: any) => [i.sku, i.kind, i.total_minor, i.title])).toEqual([[RELAX, 'pack', 4666, 'Ritora [01] Vesper'], [METAB, 'pack', 2333, 'Ritora [02] Baseline'], [METAB, 'addon', 2499, '[02] Baseline — 1 bolsa'], [PROTECT, 'addon', 495, 'Protección del envío']])
      const u = await api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { addon_ids: ['shipping-protection'] }, hdr())
      expect(u.data.quote.total_now_minor).toBe(4999 + 495); expect(u.data.quote.next_payment.amount_minor).toBe(6999 + 495)
      const none = await api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { addon_ids: [] }, hdr())
      expect(none.data.quote.total_now_minor).toBe(4999)
      await expect(api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { addon_ids: ['complement-relax'] }, hdr())).rejects.toMatchObject({ response: { status: 422, data: { code: 'addon_not_allowed' } } })
      // legacy bump still works for old clients, but not together with the same product as an add-on
      const legacy = await session({ order_bump_offer_ids: ['ritora-metabolism'] })
      expect(legacy.quote.lines.some((l: any) => l.addon_id === 'bump:ritora-metabolism')).toBe(true)
      await expect(api.patch(`/store/dr/checkout/sessions/${legacy.session_id}`, { addon_ids: ['complement-metabolism'] }, hdr())).rejects.toMatchObject({ response: { status: 422, data: { code: 'bump_addon_conflict' } } })
    })

    it('10-minute hold: real inventory reservations, sliding on update, released on completion; lapse → released + re-priced from the current version', async () => {
      const before = await reservedFor(RELAX)
      const s = await session({ addon_ids: ['complement-metabolism', 'shipping-protection'] })
      const exp1 = Date.parse(s.quote.reservation.expires_at)
      expect(exp1 - Date.now()).toBeGreaterThan(9 * 60_000); expect(exp1 - Date.now()).toBeLessThanOrEqual(10 * 60_000 + 5_000)
      let dr = await cartMeta(s.session_id)
      const rows = await holds(dr.hold.ids)
      expect(rows.map((r: any) => Number(r.quantity)).sort()).toEqual([2, 2]) // v7 2+1: 2 relax; 1 metabolism in the pack + 1 complement; protection is not stock
      expect(await reservedFor(RELAX)).toBe(before + 2)
      await wait(1100)
      const u = await api.patch(`/store/dr/checkout/sessions/${s.session_id}`, { email: 'hold@example.com' }, hdr())
      expect(Date.parse(u.data.quote.reservation.expires_at)).toBeGreaterThan(exp1) // sliding
      expect((await holds(dr.hold.ids)).every((r: any) => Date.parse(r.metadata.expires_at) > exp1)).toBe(true)
      // completion: the hold is handed over to Medusa's order reservation (never both)
      const done = await finish(s.session_id)
      expect(await holds(dr.hold.ids)).toHaveLength(0)
      expect(await reservedFor(RELAX)).toBe(before + 2) // now the ORDER's reservation
      const summary = await api.get(`/store/dr/orders/${done.order_id}/summary`, hdr({ 'x-dr-bff-secret': 'test-bff' }))
      expect([...new Set(summary.data.summary.lines.map((l: any) => l.sku))].sort()).toEqual([METAB, RELAX, PROTECT].sort())
      expect(summary.data.summary.lines.find((l: any) => l.sku === PROTECT)).toMatchObject({ kind: 'addon', addon_id: 'shipping-protection', recurring: true })

      // lapse: an abandoned session's hold is released by the job; the next quote re-prices from the CURRENT offer version
      const a = await session({ offer_id: 'ritora-metabolism', tier_id: '1x' })
      dr = await cartMeta(a.session_id)
      const lapsedAt = new Date(Date.now() - 1000).toISOString()
      await C().resolve('cart').updateCarts(a.session_id, { metadata: { dr: { ...dr, hold: { ...dr.hold, expires_at: lapsedAt } } } })
      await (C().resolve('inventory') as any).updateReservationItems(dr.hold.ids.map((id: string) => ({ id, metadata: { cart_id: a.session_id, expires_at: lapsedAt } })))
      expect(await releaseLapsedHolds(C())).toEqual(expect.arrayContaining(dr.hold.ids))
      const cur = (await api.get('/store/dr/offers/ritora-metabolism', hdr())).data.offer
      const v5 = await saveOfferVersion(C(), { ...cur, tiers: cur.tiers.map((t: any) => t.tier_id !== '1x' ? t : { ...t, subscription: { ...t.subscription, acquisition: { ...t.subscription.acquisition, price_minor: 3199 } } }) })
      try {
        const g = await api.get(`/store/dr/checkout/sessions/${a.session_id}`, hdr())
        expect(g.data.quote).toMatchObject({ reservation: null, reservation_expired: true, total_now_minor: 3199, offer: { version: v5.version } })
        const p = await api.patch(`/store/dr/checkout/sessions/${a.session_id}`, { email: 'lapse@example.com' }, hdr()) // the buyer is back: a new hold
        expect(p.data.quote.reservation.expires_at).toBeTruthy(); expect(p.data.quote.offer.version).toBe(v5.version)
      } finally {
        const rec = (await (C().resolve('dr_offer') as any).listOfferVersionRecords({ offer_id: 'ritora-metabolism', version: v5.version }))[0]
        await (C().resolve('dr_offer') as any).updateOfferVersionRecords({ id: rec.id, status: 'retired' })
      }
    })

    it('clean checkout URL: GET /store/dr/checkout/session/:id restores the full session with its token only', async () => {
      const attr = attribution()
      const s = await session({ funnel_id: 'ritora-funnel', presentation: 'funnel', tier_id: '3+2', addon_ids: ['shipping-protection'], attribution: attr })
      expect(typeof s.token).toBe('string'); expect(s.token.length).toBeGreaterThan(20)
      const url = `/store/dr/checkout/session/${s.session_id}`
      await expect(api.get(url, hdr())).rejects.toMatchObject({ response: { status: 401, data: { code: 'session_token_invalid' } } })
      await expect(api.get(url, hdr({ 'x-dr-session-token': 'nope' }))).rejects.toMatchObject({ response: { status: 401 } })
      const r = await api.get(url, hdr({ 'x-dr-session-token': s.token }))
      expect(r.data.session).toMatchObject({ session_id: s.session_id, offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription', addon_ids: ['shipping-protection'], presentation: 'funnel', funnel_id: 'ritora-funnel', market: 'es', status: 'open', order_id: null })
      expect(r.data.session.attribution.attribution_id).toBe(attr.attribution_id)
      expect(r.data.quote.total_now_minor).toBe(s.quote.total_now_minor)
      expect(Date.parse(r.data.quote.reservation.expires_at)).toBeGreaterThanOrEqual(Date.parse(s.quote.reservation.expires_at))
      expect((await api.get(`${url}?token=${encodeURIComponent(s.token)}`, hdr())).status).toBe(200)
      const plain = await session()
      expect((await api.get(`/store/dr/checkout/session/${plain.session_id}`, hdr({ 'x-dr-session-token': plain.token }))).data.session.presentation).toBe('clean')
      const done = await finish(s.session_id)
      const after = await api.get(url, hdr({ 'x-dr-session-token': s.token }))
      expect(after.data.session).toMatchObject({ status: 'completed', order_id: done.order_id }); expect(after.data.quote.reservation).toBeNull()
    })

    it('subscription record: all recurring lines, cadence 28; renewal charges + ships every line; events carry every line + recurring total', async () => {
      const s = await session({ addon_ids: ['complement-metabolism', 'shipping-protection'], tier_id: '3+2' })
      const done = await finish(s.session_id)
      const sb = await sub(done.subscription_id)
      expect(sb).toMatchObject({ cadence_days: 28, items: [{ sku: RELAX, qty: 3 }, { sku: METAB, qty: 2 }], renewal_price_minor: 9999 }) // v7 3+2 = 3 Vesper + 2 Baseline
      expect(sb.lines).toEqual([
        { sku: RELAX, qty: 3, renewal_price_minor: 6000, kind: 'pack' },
        { sku: METAB, qty: 2, renewal_price_minor: 3999, kind: 'pack' },
        { sku: METAB, qty: 1, renewal_price_minor: 2499, kind: 'addon', addon_id: 'complement-metabolism' },
        { sku: PROTECT, qty: 1, renewal_price_minor: 495, kind: 'addon', addon_id: 'shipping-protection' }])
      expect(Math.round((+new Date(sb.next_charge_at) - Date.now()) / 86_400_000)).toBe(28)
      const o = (await C().resolve('order').listOrders({ id: done.order_id }))[0]
      expect(o.metadata.dr).toMatchObject({ addon_ids: ['complement-metabolism', 'shipping-protection'], bonuses: [{ bonus_id: 'guide-routine', kind: 'digital_guide' }], recurring_total_minor: 9999 + 2499 + 495, cadence_days: 28 })
      const log = await until(() => (C().resolve('dr_event') as any).listDrEventLogs({ order_id: done.order_id }), l => l.length >= 2)
      const placed = log.find((e: any) => e.name === 'Order Placed').payload
      expect(placed.value_minor).toBe(6799 + 1360 + 495); expect(placed.recurring_total_minor).toBe(12993); expect(placed.cadence_days).toBe(28)
      expect([...new Set(placed.items.map((i: any) => i.kind))].sort()).toEqual(['addon', 'gift', 'pack'])
      expect(placed.items.reduce((n: number, i: any) => n + i.qty * i.unit_minor, 0)).toBe(6799 + 1360 + 495)
      const started = log.find((e: any) => e.name === 'Subscription Started').payload
      expect(started.value_minor).toBe(12993); expect(started.items).toHaveLength(4)
      // renewal: one order with every recurring line at its renewal price
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      const ro = (await C().resolve('query').graph({ entity: 'order', fields: ['id', 'metadata', 'items.*'], filters: { id: rep.orders[rep.charged.indexOf(done.subscription_id)] } })).data[0]
      expect(ro.metadata.dr.total_minor).toBe(12993)
      const bySku = (sku: string) => ro.items.filter((i: any) => i.variant_sku === sku).reduce((n: number, i: any) => n + Number(i.quantity), 0)
      expect([bySku(RELAX), bySku(METAB), bySku(PROTECT)]).toEqual([3, 2 + 1, 1])
      const rl = await until(() => (C().resolve('dr_event') as any).listDrEventLogs({ subscription_id: done.subscription_id, name: 'Renewal Succeeded' }), l => l.length >= 1)
      expect(rl[0].payload).toMatchObject({ value_minor: 12993, recurring_total_minor: 12993, cadence_days: 28 })
      expect(rl[0].payload.items.reduce((n: number, i: any) => n + i.qty * i.unit_minor, 0)).toBe(12993)
    })

    it('existing subscription records are untouched: cadence 30, no lines, pack price only — the 28-day offers never rewrite them', async () => {
      // shaped exactly like a record written before this release (no `lines` column value, monthly cadence, offer v3)
      const legacy = await subSvc().createDrSubscriptions({
        brand: 'ritora', customer_id: '', offer_id: 'ritora-relax', market: 'es', locale: 'es-ES', currency: 'EUR', multi_user: true,
        shipping_address: addr, origin_order_id: `order_legacy_${randomUUID().slice(0, 6)}`, test: true,
        email: `legacy+${randomUUID().slice(0, 6)}@example.com`, offer_version: 3, tier_id: '2+1', items: [{ sku: RELAX1, qty: 3 }], renewal_price_minor: 6999, shipping_minor: 0,
        cadence_days: 30, lines: null, renewal_index: 0, failed_attempts: 0, status: 'active', next_charge_at: addDays(new Date(), -1), payment_provider: 'manual_test', payment_method_ref: 'manual_test:ok:legacy', renewal_promotions: null,
      })
      await seedRitora(C()) // re-seed (the VPS deploy step) must not touch it
      expect(await sub(legacy.id)).toMatchObject({ cadence_days: 30, lines: null, renewal_price_minor: 6999, offer_version: 3 })
      const now = new Date()
      const rep = await runRenewals(C(), now)
      const oid = rep.orders[rep.charged.indexOf(legacy.id)]
      const ro = (await C().resolve('order').listOrders({ id: oid }))[0]
      expect(ro.metadata.dr.total_minor).toBe(6999)
      const after = await sub(legacy.id)
      expect(after).toMatchObject({ cadence_days: 30, lines: null, renewal_index: 1 })
      expect(Math.round((+new Date(after.next_charge_at) - +now) / 86_400_000)).toBe(30)
      // the portal shows the derived pack line (read only — the record still has no lines)
      const l = await api.get(`/store/dr/subscriptions/${legacy.id}/lines`, bff(legacy.email))
      expect(l.data).toMatchObject({ lines: [{ sku: RELAX1, qty: 3, renewal_price_minor: 6999, kind: 'pack' }], next_payment_minor: 6999, cadence_days: 30 })
      expect((await sub(legacy.id)).lines).toBeNull()
    })

    it('portal: list lines, add complement / protection from the next renewal, remove them; cadence unchanged', async () => {
      const done = await finish((await session({ tier_id: '1x' })).session_id)
      const id = done.subscription_id
      const cmd = (body: any, key: string) => api.post(`/store/dr/subscriptions/${id}/commands`, body, bff(done.email, { 'idempotency-key': key }))
      let l = (await api.get(`/store/dr/subscriptions/${id}/lines`, bff(done.email))).data
      expect(l).toMatchObject({ lines: [{ sku: RELAX, qty: 1, renewal_price_minor: 3799, kind: 'pack' }], next_payment_minor: 3799, cadence_days: 28 })
      expect(l.available_addons.map((a: any) => [a.addon_id, a.renewal_price_minor])).toEqual([['complement-metabolism', 2499], ['shipping-protection', 495]])
      const nextAt = (await sub(id)).next_charge_at
      expect((await cmd({ type: 'add_addon', addon_id: 'complement-metabolism' }, 'a1')).data.subscription.next_payment_minor).toBe(3799 + 2499)
      expect((await cmd({ type: 'add_addon', addon_id: 'shipping-protection' }, 'a2')).data.subscription.lines).toHaveLength(3)
      await expect(cmd({ type: 'add_addon', addon_id: 'shipping-protection' }, 'a3')).rejects.toMatchObject({ response: { status: 409, data: { code: 'addon_already_active' } } })
      await expect(cmd({ type: 'add_addon', addon_id: 'complement-relax' }, 'a4')).rejects.toMatchObject({ response: { status: 422, data: { code: 'addon_not_available' } } })
      expect(+new Date((await sub(id)).next_charge_at)).toBe(+new Date(nextAt)) // date / cadence untouched
      l = (await api.get(`/store/dr/subscriptions/${id}/lines`, bff(done.email))).data
      expect(l.next_payment_minor).toBe(3799 + 2499 + 495); expect(l.available_addons).toEqual([])
      expect((await cmd({ type: 'remove_addon', addon_id: 'complement-metabolism' }, 'r1')).data.subscription.next_payment_minor).toBe(3799 + 495)
      await expect(cmd({ type: 'remove_addon', addon_id: 'complement-metabolism' }, 'r2')).rejects.toMatchObject({ response: { status: 404, data: { code: 'addon_not_active' } } })
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      const ro = (await C().resolve('order').listOrders({ id: rep.orders[rep.charged.indexOf(id)] }))[0]
      expect(ro.metadata.dr.total_minor).toBe(3799 + 495)
      // listing carries the lines too
      expect((await api.get('/store/dr/subscriptions', bff(done.email))).data.subscriptions[0].lines.map((x: any) => x.sku)).toEqual([RELAX, PROTECT])
    })

    it('payment parity: Stripe, PayPal and Airwallex get the SAME subscription record and the SAME renewal (lines + amount), each on its own vault', async () => {
      const done = await finish((await session({ addon_ids: ['complement-metabolism', 'shipping-protection'] })).session_id)
      const base = await sub(done.subscription_id)
      const { data: [order] } = await C().resolve('query').graph({ entity: 'order', fields: ['id', 'email', 'customer_id', 'shipping_address.*'], filters: { id: done.order_id } })
      const offer = (await api.get('/store/dr/offers/ritora-relax', hdr())).data.offer
      const terms = { renewal: offer.tiers.find((t: any) => t.tier_id === '2+1').subscription.renewal }
      // the provider-shaped session data each checkout leaves behind
      const shapes: Record<string, any> = {
        stripe: { customer: 'cus_par', payment_method: { id: 'pm_par' } },
        paypal: { vault_id: 'vault_par' },
        airwallex: { customer_id: 'cus_awx', consent_id: 'cst_awx' },
      }
      const charged: Record<string, number> = {}
      setStripeClient({ paymentIntents: { create: async (p: any) => { charged.stripe = p.amount; return { id: `pi_${p.metadata.subscription_id}`, status: 'succeeded', latest_charge: null } } } })
      setAirwallexHttp((async (u: string, i: any) => {
        const body = i?.body ? JSON.parse(i.body) : {}
        const json = u.endsWith('/authentication/login') ? { token: 't' } : u.includes('/payment_intents/create') ? (charged.airwallex = Math.round(body.amount * 100), { id: 'int_par' }) : { id: 'int_par', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1' } }
        return new Response(JSON.stringify(json), { status: 200 })
      }) as any)
      const realFetch = globalThis.fetch
      process.env.PAYPAL_CLIENT_ID = 'id'; process.env.PAYPAL_CLIENT_SECRET = 'secret'; resetPaypalTokenCache()
      globalThis.fetch = (async (u: any, i: any) => {
        const url = String(u)
        if (url.includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 })
        if (url.includes('/v2/checkout/orders')) { const b = JSON.parse(i.body); charged.paypal = Math.round(Number(b.purchase_units[0].amount.value) * 100); return new Response(JSON.stringify({ status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'cap_1', status: 'COMPLETED' }] } }] }), { status: 201 }) }
        return realFetch(u, i)
      }) as any
      try {
        const subs: Record<string, any> = {}
        for (const provider of ['stripe', 'paypal', 'airwallex']) {
          // same order, same cart lines → the record each provider's checkout creates
          const fakeOrder = { ...order, id: `${order.id}_${provider}` }
          const s = await createSubscriptionFromOrder(C(), { order: fakeOrder, cart: { id: `cart_${provider}`, shipping_address: order.shipping_address }, dr: { ...base, payment_provider: provider, offer_id: 'ritora-relax', offer_version: offer.version, tier_id: '2+1', market: 'es', locale: 'es-ES' }, offer, terms, lines: base.lines, paymentSessionData: shapes[provider] })
          subs[provider] = s
          const pick = (x: any) => ({ lines: x.lines, items: x.items, cadence_days: x.cadence_days, renewal_price_minor: x.renewal_price_minor, shipping_minor: x.shipping_minor, offer_version: x.offer_version })
          expect(pick(s)).toEqual(pick(base))
        }
        expect([subs.stripe.payment_method_ref, subs.paypal.payment_method_ref, subs.airwallex.payment_method_ref]).toEqual(['cus_par|pm_par', 'vault:vault_par', 'awx:cus_awx|cst_awx'])
        for (const s of Object.values(subs)) await subSvc().updateDrSubscriptions({ id: s.id, next_charge_at: addDays(new Date(), -1) })
        const rep = await runRenewals(C(), new Date())
        const want = 6999 + 2499 + 495
        for (const provider of ['stripe', 'paypal', 'airwallex']) {
          const id = subs[provider].id
          expect([provider, rep.charged.includes(id)]).toEqual([provider, true])
          expect([provider, charged[provider]]).toEqual([provider, want])
          const ro = (await C().resolve('query').graph({ entity: 'order', fields: ['id', 'metadata', 'items.*'], filters: { id: rep.orders[rep.charged.indexOf(id)] } })).data[0]
          expect([provider, ro.metadata.dr.payment_provider, ro.metadata.dr.total_minor]).toEqual([provider, provider, want])
          expect([...new Set(ro.items.map((i: any) => i.variant_sku))].sort()).toEqual([METAB, PROTECT, RELAX].sort())
        }
      } finally {
        setStripeClient(null); setAirwallexHttp(null); globalThis.fetch = realFetch
        process.env.PAYPAL_CLIENT_ID = ''; process.env.PAYPAL_CLIENT_SECRET = ''; resetPaypalTokenCache()
      }
    })
  },
})
