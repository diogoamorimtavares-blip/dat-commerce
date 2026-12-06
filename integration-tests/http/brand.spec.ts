import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { Modules } from '@medusajs/framework/utils'
import { seedRitora, loadOffers } from '../../src/lib/seed-ritora'
import { runRenewals } from '../../src/lib/subscriptions'
import { addDays } from '../../src/lib/offers'
import { buildFulfilmentOrder } from '../../src/lib/fulfilment/order'

/**
 * Ritora brand sprint (2026-12-06): customer-facing names (Vesper / Baseline / The Two-Sided Day / Delivery protection / the
 * 90-Day Handover Protocol) everywhere Medusa produces a title, the seed renames live products in place, P20 one-click
 * post-purchase (2 pouches of the other protocol at 29.99, downsell 1 pouch at 12.99), and the complement add-on
 * 13.60 first order / 24.99 per refill (offers v5) with v4 subscriptions untouched.
 */
jest.setTimeout(240_000)
// served offers are Formula 2 (v6, default RITORA_F2_ACTIVE): new orders sell the -F2 SKUs
const RELAX = 'RIT-RELAX-POUCH-30-F2', METAB = 'RIT-METAB-POUCH-30-F2', PROTECT = 'RIT-SHIP-PROTECT'
const RELAX1 = 'RIT-RELAX-POUCH-30', METAB1 = 'RIT-METAB-POUCH-30'
const isMetab = (sku: string) => sku.startsWith('RIT-METAB-POUCH-30')

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    const hdr = () => ({ headers: { 'x-publishable-api-key': pk } })
    const bff = (email: string, extra: Record<string, string> = {}) => ({ headers: { 'x-publishable-api-key': pk, 'x-dr-bff-secret': 'test-bff', 'x-dr-customer-email': email, ...extra } })
    const ppHdr = () => ({ headers: { 'x-publishable-api-key': pk, 'x-dr-bff-secret': 'test-bff' } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a' }, market: 'es', device: 'mobile' })
    const experiment = { experiment_id: 'e1', arm: 'A_storefront_pdp__standard_checkout', page_version: 'p@1', checkout_version: 'standard@1' }
    const C = () => getContainer()
    const sub = async (id: string) => (await (C().resolve('dr_subscription') as any).listDrSubscriptions({ id }))[0]

    async function session(body: Record<string, unknown> = {}) {
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription', market: 'es', locale: 'es-ES', attribution: attribution(), experiment, ...body }, hdr())
      expect(s.status).toBe(201)
      return s.data
    }
    async function finish(id: string, purchase = 'subscription') {
      const email = `b+${randomUUID().slice(0, 8)}@example.com`
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, marketing_consent: true, shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', subscription_consent: purchase === 'subscription' ? { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } : undefined }, hdr())
      const c = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      expect(c.data.status).toBe('completed')
      return { ...c.data, email, session_id: id }
    }
    const orderItems = async (id: string) => (await C().resolve('query').graph({ entity: 'order', fields: ['id', 'metadata', 'shipping_total', 'items.*', 'shipping_address.*', 'email', 'created_at', 'currency_code', 'total', 'discount_total', 'display_id'], filters: { id } })).data[0]

    beforeAll(async () => { pk = (await seedRitora(C())).publishable_key })

    it('seed renames live products in place (same ids, handles, SKUs, variants), idempotently', async () => {
      const prod: any = C().resolve(Modules.PRODUCT)
      const before = await prod.listProducts({ handle: ['ritora-relax', 'ritora-metabolism', 'ritora-shipping-protection'] }, { relations: ['variants'] })
      expect(Object.fromEntries(before.map((p: any) => [p.handle, p.title]))).toEqual({ 'ritora-relax': 'Ritora [01] Vesper', 'ritora-metabolism': 'Ritora [02] Baseline', 'ritora-shipping-protection': 'Delivery protection' })
      // simulate the live DB (seeded before the rename)
      const old: Record<string, string> = { 'ritora-relax': 'Ritora Relax', 'ritora-metabolism': 'Ritora Metabolism', 'ritora-shipping-protection': 'Ritora Shipping Protection' }
      for (const p of before) await prod.updateProducts(p.id, { title: old[p.handle], metadata: { ...p.metadata, title_i18n: null } })
      await seedRitora(C())
      const after = await prod.listProducts({ handle: Object.keys(old) }, { relations: ['variants'] })
      expect(after.map((p: any) => [p.id, p.handle, p.title, p.variants.map((v: any) => [v.id, v.sku])]).sort()).toEqual(before.map((p: any) => [p.id, p.handle, (
        { 'ritora-relax': 'Ritora [01] Vesper', 'ritora-metabolism': 'Ritora [02] Baseline', 'ritora-shipping-protection': 'Delivery protection' } as any)[p.handle], p.variants.map((v: any) => [v.id, v.sku])]).sort())
      expect(after.find((p: any) => p.handle === 'ritora-shipping-protection').metadata.title_i18n).toEqual({ en: 'Delivery protection', es: 'Protección del envío', fr: 'Protection de la livraison' })
      expect(after.find((p: any) => p.handle === 'ritora-relax').metadata).toMatchObject({ brand: 'ritora', format: 'gummy' })
      const stamp = after.map((p: any) => String(p.updated_at))
      await seedRitora(C()) // second run: nothing to rename
      expect((await prod.listProducts({ handle: Object.keys(old) })).map((p: any) => String(p.updated_at)).sort()).toEqual(stamp.sort())
    })

    it('every customer-facing title: quote, next payment, order lines, summary, subscription, events — localized ES / FR', async () => {
      const s = await session({ addon_ids: ['complement-metabolism', 'shipping-protection'] })
      const t = (l: any) => [l.sku, l.kind, l.title]
      expect([...new Set(s.quote.lines.map((l: any) => JSON.stringify(t(l))))].map((x: any) => JSON.parse(x))).toEqual([
        [RELAX, 'pack', 'Ritora [01] Vesper'], [METAB, 'pack', 'Ritora [02] Baseline'], [METAB, 'addon', '[02] Baseline — 1 bolsa'], [PROTECT, 'addon', 'Protección del envío'], ['bonus:guide-routine', 'gift', 'Protocolo de Transición de 90 días']]) // v7: 2+1 = 2 Vesper + 1 Baseline
      expect(s.quote.offer.title).toBe('Ritora [01] Vesper')
      const fr = await session({ offer_id: 'ritora-routine', market: 'fr', locale: 'fr-FR', addon_ids: ['shipping-protection'] })
      expect(fr.quote.offer.title).toBe('La Journée à Deux Faces')
      expect([...new Set(fr.quote.lines.map((l: any) => l.title))]).toEqual(['Ritora [01] Vesper', 'Ritora [02] Baseline', 'Protection de la livraison', 'Protocole de Transition 90 jours'])
      expect((await session({ offer_id: 'ritora-routine', locale: 'en-GB' })).quote.offer.title).toBe('The Two-Sided Day')
      const done = await finish(s.session_id)
      const o = await orderItems(done.order_id)
      expect([...new Set(o.items.map((i: any) => i.title))].sort()).toEqual(['Protección del envío', 'Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa'].sort())
      const sum = (await api.get(`/store/dr/orders/${done.order_id}/summary`, ppHdr())).data.summary
      expect(sum.offer.title).toBe('Ritora [01] Vesper')
      expect([...new Set(sum.lines.map((l: any) => l.title))].sort()).toEqual(['Protección del envío', 'Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa'].sort())
      expect(sum.subscription.lines.map((l: any) => l.title)).toEqual(['Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa', 'Protección del envío'])
      expect(sum.bonuses).toEqual([{ bonus_id: 'guide-routine', kind: 'digital_guide' }])
      const list = (await api.get('/store/dr/subscriptions', bff(done.email))).data.subscriptions[0]
      expect(list.title).toBe('Ritora [01] Vesper'); expect(list.lines.map((l: any) => l.title)).toEqual(['Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa', 'Protección del envío'])
      // the stored record never carries titles
      expect((await sub(done.subscription_id)).lines.every((l: any) => l.title === undefined)).toBe(true)
      const log = async () => (C().resolve('dr_event') as any).listDrEventLogs({ order_id: done.order_id })
      let ev: any[] = await log(); for (let i = 0; i < 100 && !ev.find(e => e.name === 'Order Placed'); i++) { await new Promise(r => setTimeout(r, 200)); ev = await log() }
      const placed = ev.find(e => e.name === 'Order Placed').payload
      expect(placed.offer.title).toBe('Ritora [01] Vesper')
      expect([...new Set(placed.items.map((i: any) => i.title))].sort()).toEqual(['Protección del envío', 'Protocolo de Transición de 90 días', 'Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa'].sort())
      // renewal order lines too
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      const ro = await orderItems(rep.orders[rep.charged.indexOf(done.subscription_id)])
      expect([...new Set(ro.items.map((i: any) => i.title))].sort()).toEqual(['Protección del envío', 'Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa'].sort())
    })

    it('post-purchase offers are never listed and never a checkout session', async () => {
      const l = await api.get('/store/dr/offers?market=es', hdr())
      expect(l.data.offers.map((o: any) => o.offer_id).sort()).toEqual(['ritora-metabolism', 'ritora-relax', 'ritora-routine'])
      expect(l.data.offers.map((o: any) => [o.offer_id, o.version]).sort()).toEqual([['ritora-metabolism', 7], ['ritora-relax', 7], ['ritora-routine', 6]]) // v7 = complementary packs
      await expect(session({ offer_id: 'ritora-pp-metabolism', tier_id: '2x', purchase: 'one_time' })).rejects.toMatchObject({ response: { status: 422, data: { code: 'offer_not_sellable' } } })
      expect((await api.get('/store/dr/offers/ritora-pp-relax', hdr())).data.offer).toMatchObject({ presentation: 'post_purchase', version: 2, formula_generation: 2 })
    })

    for (const [parent, ppOffer, sku, name] of [['ritora-relax', 'ritora-pp-metabolism', METAB, '[02] Baseline'], ['ritora-metabolism', 'ritora-pp-relax', RELAX, '[01] Vesper']] as const) {
      it(`P20 after a ${parent} order: 2 pouches of ${name} at 29.99 one click, downsell 1 pouch at 12.99; same parcel, no postage`, async () => {
        const done = await finish((await session({ offer_id: parent, tier_id: '1x', purchase: 'one_time' })).session_id, 'one_time')
        const steps = (await api.get(`/store/dr/post-purchase/${done.order_id}/offers`, hdr())).data.steps
        expect(steps.map((s: any) => [s.index, s.offer_id, s.tier_id, s.items, s.total_minor, s.shipping_minor, s.title])).toEqual([
          [0, ppOffer, '2x', [{ sku, qty: 2 }], 2999, 0, `${name} — 2 bolsas`], [1, ppOffer, '1x', [{ sku, qty: 1 }], 1299, 0, `${name} — 1 bolsa`]])
        // the parent's own product is not a step; a step the page could not show is refused
        await expect(api.post(`/store/dr/post-purchase/${done.order_id}/accept`, { offer_id: parent, tier_id: '1x', idempotency_key: 'x', session_token: done.session_id }, ppHdr())).rejects.toMatchObject({ response: { data: { code: 'offer_not_allowed' } } })
        // decline the upsell → the downsell is charged at 12.99
        const down = await api.post(`/store/dr/post-purchase/${done.order_id}/accept`, { offer_id: ppOffer, tier_id: '1x', idempotency_key: 'down', session_token: done.session_id }, ppHdr())
        expect(down.data).toMatchObject({ status: 'completed', charged_minor: 1299 })
        const child = await orderItems(down.data.order_id)
        expect(child.items.map((i: any) => [i.variant_sku, Number(i.quantity), i.title])).toEqual([[sku, 1, `Ritora ${name}`]])
        expect(Math.round(Number(child.shipping_total) * 100)).toBe(0)
        expect(child.metadata.dr).toMatchObject({ post_purchase: true, one_off: true, parent_order_id: done.order_id, total_minor: 1299, offer: { offer_id: ppOffer, tier_id: '1x' } })
        const f = buildFulfilmentOrder(child)
        expect(f.ship_with_external_id).toBe(`medusa:${done.order_id}`); expect(f.tags).toContain('post-purchase'); expect(f.shipping_minor).toBe(0)
        // owner 2026-12-06: once a complement pouch is accepted, the same pouch is never offered again on this order
        expect((await api.get(`/store/dr/post-purchase/${done.order_id}/offers`, hdr())).data.steps).toEqual([])
        await expect(api.post(`/store/dr/post-purchase/${done.order_id}/accept`, { offer_id: ppOffer, tier_id: '2x', idempotency_key: 'up', session_token: done.session_id }, ppHdr()))
          .rejects.toMatchObject({ response: { status: 409, data: { code: 'complement_already_in_order' } } })
        const sum = (await api.get(`/store/dr/orders/${done.order_id}/summary`, ppHdr())).data.summary
        expect(sum.post_purchase_orders.map((c: any) => c.total_minor)).toEqual([1299]); expect(sum.post_purchase).toEqual([])
        // the upsell is the same flow at 29.99 (on another order)
        const other = await finish((await session({ offer_id: parent, tier_id: '1x', purchase: 'one_time' })).session_id, 'one_time')
        const up = await api.post(`/store/dr/post-purchase/${other.order_id}/accept`, { offer_id: ppOffer, tier_id: '2x', idempotency_key: 'up', session_token: other.session_id }, ppHdr())
        expect(up.data).toMatchObject({ status: 'completed', charged_minor: 2999 })
      })
    }

    it('complement add-on: 13.60 first order, 24.99 per refill on v5 / v6 — quote, record, portal, add_addon, renewal; cadence 28, shipping 0', async () => {
      const s = await session({ tier_id: '1x', addon_ids: ['complement-metabolism'] })
      expect(s.quote.lines.find((l: any) => l.sku === METAB)).toMatchObject({ unit_minor: 1360, total_minor: 1360, recurring: true })
      expect(s.quote.total_now_minor).toBe(3299 + 1360); expect(s.quote.shipping_minor).toBe(0)
      expect(s.quote.next_payment).toMatchObject({ amount_minor: 3799 + 2499, shipping_minor: 0, cadence_days: 28 })
      expect(s.quote.next_payment.items.find((i: any) => i.sku === METAB)).toMatchObject({ total_minor: 2499, title: '[02] Baseline — 1 bolsa' })
      const done = await finish(s.session_id)
      const rec = await sub(done.subscription_id)
      expect(rec).toMatchObject({ offer_version: 7, cadence_days: 28, shipping_minor: 0 })
      expect(rec.lines.find((l: any) => l.sku === METAB)).toMatchObject({ renewal_price_minor: 2499, addon_id: 'complement-metabolism' })
      const lines = (await api.get(`/store/dr/subscriptions/${done.subscription_id}/lines`, bff(done.email))).data
      expect(lines).toMatchObject({ next_payment_minor: 3799 + 2499, shipping_minor: 0, cadence_days: 28 })
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      const ro = await orderItems(rep.orders[rep.charged.indexOf(done.subscription_id)])
      expect(ro.metadata.dr.total_minor).toBe(3799 + 2499); expect(Math.round(Number(ro.shipping_total) * 100)).toBe(0)
      expect(Math.round((+new Date((await sub(done.subscription_id)).next_charge_at) - +addDays(new Date(), 29)) / 86_400_000)).toBe(28)

      // portal: available_addons + add_addon on a v5 subscription → 24.99, cadence unchanged (28); swap keeps 28 too
      const b = await finish((await session({ tier_id: '1x' })).session_id)
      const avail = (await api.get(`/store/dr/subscriptions/${b.subscription_id}/lines`, bff(b.email))).data.available_addons
      expect(avail.map((a: any) => [a.addon_id, a.renewal_price_minor, a.title])).toEqual([['complement-metabolism', 2499, '[02] Baseline — 1 bolsa'], ['shipping-protection', 495, 'Protección del envío']])
      const cmd = (body: any, key: string) => api.post(`/store/dr/subscriptions/${b.subscription_id}/commands`, body, bff(b.email, { 'idempotency-key': key }))
      expect((await cmd({ type: 'add_addon', addon_id: 'complement-metabolism' }, 'a1')).data.subscription).toMatchObject({ next_payment_minor: 3799 + 2499, cadence_days: 28 })
      expect((await cmd({ type: 'swap', items: [{ sku: RELAX, qty: 3 }] }, 's1')).data.subscription).toMatchObject({ cadence_days: 28, shipping_minor: 0, next_payment_minor: 6999 + 2499 })
    })

    it('subscriptions sold on v4 keep the 13.60 complement refill (record + available add-ons + renewal), after re-seeding v5', async () => {
      // the v4 record as it is live today (v5 with the v4 complement refill and no post-purchase list)
      const v4 = structuredClone(loadOffers().find(o => o.offer_id === 'ritora-relax' && o.version === 5)!)
      v4.version = 4; v4.post_purchase_offer_ids = []
      for (const a of v4.addons!) if (a.addon_id === 'complement-metabolism') a.renewal = { price_minor: 1360 }
      await (C().resolve('dr_offer') as any).createOfferVersionRecords({ offer_id: v4.offer_id, version: 4, status: v4.status, brand: 'ritora', data: v4 })
      const s = await session({ offer_version: 4, tier_id: '1x', addon_ids: ['complement-metabolism'] })
      expect(s.quote.offer.version).toBe(4); expect(s.quote.next_payment.amount_minor).toBe(3799 + 1360)
      const done = await finish(s.session_id)
      const c = await finish((await session({ offer_version: 4, tier_id: '1x' })).session_id)
      await seedRitora(C()) // deploy step: v5 upserted again, v4 records untouched
      expect((await sub(done.subscription_id)).lines.find((l: any) => isMetab(l.sku)).renewal_price_minor).toBe(1360)
      expect((await api.get(`/store/dr/subscriptions/${c.subscription_id}/lines`, bff(c.email))).data.available_addons.find((a: any) => a.addon_id === 'complement-metabolism').renewal_price_minor).toBe(1360)
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      expect((await orderItems(rep.orders[rep.charged.indexOf(done.subscription_id)])).metadata.dr.total_minor).toBe(3799 + 1360)
    })
    it('Formula 2: seeded variants, served by default, formula_generation everywhere; switch off → Formula 1; F1 subscriptions renew shipping the active SKU', async () => {
      const prod: any = C().resolve(Modules.PRODUCT)
      const [relax] = await prod.listProducts({ handle: 'ritora-relax' }, { relations: ['variants'] })
      expect(relax.title).toBe('Ritora [01] Vesper')
      expect(relax.variants.map((v: any) => [v.sku, v.metadata?.formula_generation]).sort()).toEqual([[RELAX1, 1], [RELAX, 2]].sort())
      // served offer + quote + order summary + subscription lines
      expect((await api.get('/store/dr/offers/ritora-relax', hdr())).data.offer).toMatchObject({ version: 7, formula_generation: 2 })
      const s = await session({ tier_id: '1x', addon_ids: ['complement-metabolism'] })
      expect(s.quote.offer).toMatchObject({ version: 7, formula_generation: 2, title: 'Ritora [01] Vesper' })
      expect(s.quote.lines.filter((l: any) => l.kind !== 'gift').map((l: any) => [l.sku, l.formula_generation])).toEqual([[RELAX, 2], [METAB, 2]])
      expect(s.quote.next_payment.items.map((i: any) => i.formula_generation)).toEqual([2, 2])
      const done = await finish(s.session_id)
      const sum = (await api.get(`/store/dr/orders/${done.order_id}/summary`, ppHdr())).data.summary
      expect(sum.offer.formula_generation).toBe(2); expect(sum.lines.map((l: any) => l.formula_generation)).toEqual([2, 2])
      expect(sum.subscription.lines.map((l: any) => [l.sku, l.formula_generation])).toEqual([[RELAX, 2], [METAB, 2]])
      expect((await orderItems(done.order_id)).metadata.dr.formula_generation).toBe(2)

      const prev = process.env.RITORA_F2_ACTIVE
      try {
        // switched off: Formula 1 versions are served again; an explicit Formula 2 version is refused
        process.env.RITORA_F2_ACTIVE = 'none'
        expect((await api.get('/store/dr/offers/ritora-relax', hdr())).data.offer).toMatchObject({ version: 5, formula_generation: 1 })
        expect((await api.get('/store/dr/offers/ritora-routine', hdr())).data.offer.version).toBe(4)
        await expect(session({ offer_version: 6 })).rejects.toMatchObject({ response: { status: 422, data: { code: 'formula_not_active' } } })
        const f1 = await finish((await session({ tier_id: '2+1' })).session_id)
        expect((await orderItems(f1.order_id)).items.every((i: any) => i.variant_sku === RELAX1)).toBe(true)
        const rec = await sub(f1.subscription_id)
        expect(rec.items).toEqual([{ sku: RELAX1, qty: 3 }])
        // per product: relax only → relax v6 (v7 sells both products, so it needs both), metabolism F1, routine F1 (needs both)
        process.env.RITORA_F2_ACTIVE = 'relax'
        expect((await api.get('/store/dr/offers', hdr())).data.offers.map((o: any) => [o.offer_id, o.version]).sort()).toEqual([['ritora-metabolism', 5], ['ritora-relax', 6], ['ritora-routine', 4]])
        // back on (default): the F1 subscription keeps its record; its renewal ORDER and the warehouse payload carry F2
        delete process.env.RITORA_F2_ACTIVE
        const rep = await runRenewals(C(), addDays(new Date(), 29))
        const ro = await orderItems(rep.orders[rep.charged.indexOf(f1.subscription_id)])
        expect(ro.metadata.dr.total_minor).toBe(6999)
        expect(ro.items.map((i: any) => [i.variant_sku, i.metadata?.ordered_sku])).toEqual(ro.items.map(() => [RELAX, RELAX1]))
        expect((await sub(f1.subscription_id)).items).toEqual([{ sku: RELAX1, qty: 3 }])
        expect(buildFulfilmentOrder(await orderItems(f1.order_id)).lines.map((l: any) => [l.sku, l.ordered_sku])).toEqual((await orderItems(f1.order_id)).items.map(() => [RELAX, RELAX1]))
      } finally { if (prev === undefined) delete process.env.RITORA_F2_ACTIVE; else process.env.RITORA_F2_ACTIVE = prev }
    })
  },
})
