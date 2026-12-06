import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { seedRitora } from '../../src/lib/seed-ritora'
import { runRenewals } from '../../src/lib/subscriptions'
import { addDays } from '../../src/lib/offers'
import { buildFulfilmentOrder } from '../../src/lib/fulfilment/order'
import { HOLD_CREATED_BY } from '../../src/lib/reservation'
import { applyRequest, createRequest } from '../../src/lib/subscription-requests'

/**
 * Complementary packs (owner 2026-12-06: "Change the composition, not the pricing"). ritora-relax@7 / ritora-metabolism@7 are
 * served by default: 2+1 Vesper = 2 Vesper + 1 Baseline, 3+2 = 3 + 2 (Baseline mirrored), 1x unchanged; every price is v6's.
 * End to end on the manual_test provider: quote, reservation per SKU, order lines + titles, order summary, fulfilment payload,
 * subscription record + renewal composition, mixed cart, v6 exact versions, and the post-purchase "no complement twice" rule.
 */
jest.setTimeout(300_000)
const VESPER = 'RIT-RELAX-POUCH-30-F2', BASELINE = 'RIT-METAB-POUCH-30-F2', PROTECT = 'RIT-SHIP-PROTECT'
const FORMULA_WORD = /f[oó]rmul[ae]\s*2|formule\s*2/i
const minor = (v: unknown) => Math.round(Number(v) * 100)
const bySku = (lines: { sku?: string; variant_sku?: string; qty?: number; quantity?: number }[]) => {
  const m: Record<string, number> = {}
  for (const l of lines) { const k = (l.sku ?? l.variant_sku)!; m[k] = (m[k] ?? 0) + Number(l.qty ?? l.quantity) }
  return m
}

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    const hdr = (extra: Record<string, string> = {}) => ({ headers: { 'x-publishable-api-key': pk, ...extra } })
    const ppHdr = () => hdr({ 'x-dr-bff-secret': 'test-bff' })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a' }, market: 'es', device: 'mobile' })
    const experiment = { experiment_id: 'e1', arm: 'A', page_version: 'p@1', checkout_version: 'standard@1' }
    const C = () => getContainer()
    const sub = async (id: string) => (await (C().resolve('dr_subscription') as any).listDrSubscriptions({ id }))[0]
    const orderOf = async (id: string) => (await C().resolve('query').graph({ entity: 'order', fields: ['id', 'display_id', 'email', 'created_at', 'currency_code', 'total', 'discount_total', 'shipping_total', 'metadata', 'items.*', 'shipping_address.*'], filters: { id } })).data[0]
    const holdRows = (cartId: string) => (C().resolve('inventory') as any).listReservationItems({ external_id: `drhold:${cartId}`, created_by: HOLD_CREATED_BY })
    const itemIdOf = async (sku: string) => (await (C().resolve('inventory') as any).listInventoryItems({ sku }))[0].id

    async function session(body: Record<string, unknown>) {
      const s = await api.post('/store/dr/checkout/sessions', { market: 'es', locale: 'es-ES', attribution: attribution(), experiment, ...body }, hdr())
      expect(s.status).toBe(201)
      return s.data
    }
    async function finish(id: string, subscription: boolean) {
      const email = `cp+${randomUUID().slice(0, 8)}@example.com`
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, marketing_consent: true, shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', ...(subscription ? { subscription_consent: { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } } : {}) }, hdr())
      const c = (await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())).data
      expect(c.status).toBe('completed')
      return { ...c, email, session_id: id }
    }

    beforeAll(async () => { pk = (await seedRitora(C())).publishable_key })

    it('served by default: relax / metabolism v7 with the complementary composition and the v6 prices; seeding again is idempotent', async () => {
      const list = (await api.get('/store/dr/offers', hdr())).data.offers
      expect(list.map((o: any) => [o.offer_id, o.version]).sort()).toEqual([['ritora-metabolism', 7], ['ritora-relax', 7], ['ritora-routine', 6]])
      const relax = list.find((o: any) => o.offer_id === 'ritora-relax')
      expect(relax.tiers.map((t: any) => [t.tier_id, t.one_time.items, t.one_time.price_minor, t.subscription.acquisition.price_minor, t.subscription.renewal.price_minor, t.subscription.renewal.items])).toEqual([
        ['1x', [{ sku: VESPER, qty: 1 }], 3999, 3299, 3799, [{ sku: VESPER, qty: 1 }]],
        ['2+1', [{ sku: VESPER, qty: 2 }, { sku: BASELINE, qty: 1 }], 7499, 4999, 6999, [{ sku: VESPER, qty: 2 }, { sku: BASELINE, qty: 1 }]],
        ['3+2', [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }], 10999, 6799, 9999, [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }]]])
      await seedRitora(C())
      const recs = await (C().resolve('dr_offer') as any).listOfferVersionRecords({ offer_id: 'ritora-relax' })
      expect(recs.map((r: any) => r.version).sort()).toEqual([4, 5, 6, 7].filter(v => recs.some((r: any) => r.version === v))) // one record per version
      expect(recs.filter((r: any) => r.version === 7)).toHaveLength(1)
      expect(recs.filter((r: any) => r.version === 6)).toHaveLength(1) // v6 kept for its orders / subscriptions
    })

    it('Vesper 2+1 subscription + complement + protection: quote, hold per SKU, order, summary, fulfilment, subscription, renewal — composition kept, prices v6, titles name both products', async () => {
      const s = await session({ offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription', addon_ids: ['complement-metabolism', 'shipping-protection'] })
      const q = s.quote
      expect(q.offer).toMatchObject({ offer_id: 'ritora-relax', version: 7, tier_id: '2+1', title: 'Ritora [01] Vesper' })
      expect(q.total_now_minor).toBe(4999 + 1360 + 495)
      const packs = q.lines.filter((l: any) => l.kind === 'pack')
      expect(packs.reduce((n: number, l: any) => n + l.total_minor, 0)).toBe(4999)
      expect(bySku(packs)).toEqual({ [VESPER]: 2, [BASELINE]: 1 })
      expect([...new Set(packs.map((l: any) => [l.sku, l.title].join('|')))].sort()).toEqual([`${BASELINE}|Ritora [02] Baseline`, `${VESPER}|Ritora [01] Vesper`])
      for (const l of [...q.lines, ...q.next_payment.items]) expect(l.title).not.toMatch(FORMULA_WORD)
      expect(q.next_payment).toMatchObject({ amount_minor: 6999 + 2499 + 495, cadence_days: 28 })
      expect(bySku(q.next_payment.items.filter((i: any) => i.kind === 'pack'))).toEqual({ [VESPER]: 2, [BASELINE]: 1 })
      // reservation: each SKU × qty (2 Vesper; 1 Baseline in the pack + 1 complement)
      const rows = await holdRows(s.session_id)
      expect(Object.fromEntries(rows.map((r: any) => [r.inventory_item_id, Number(r.quantity)]))).toEqual({ [await itemIdOf(VESPER)]: 2, [await itemIdOf(BASELINE)]: 2 })

      const done = await finish(s.session_id, true)
      const o = await orderOf(done.order_id)
      expect(minor(o.total)).toBe(q.total_now_minor)
      expect(bySku(o.items)).toEqual({ [VESPER]: 2, [BASELINE]: 2, [PROTECT]: 1 })
      for (const i of o.items) expect(i.title).not.toMatch(FORMULA_WORD)
      expect(o.metadata.dr.offer).toMatchObject({ offer_id: 'ritora-relax', version: 7, tier_id: '2+1' })
      // order summary
      const sum = (await api.get(`/store/dr/orders/${done.order_id}/summary`, ppHdr())).data.summary
      expect(sum.total_minor).toBe(q.total_now_minor)
      expect([...new Set(sum.lines.map((l: any) => l.title))].sort()).toEqual(['Protección del envío', 'Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa'].sort())
      // the complement add-on was taken at checkout → no post-purchase Baseline step
      expect(sum.post_purchase).toEqual([])
      expect((await api.get(`/store/dr/post-purchase/${done.order_id}/offers`, hdr())).data.steps).toEqual([])
      await expect(api.post(`/store/dr/post-purchase/${done.order_id}/accept`, { offer_id: 'ritora-pp-metabolism', tier_id: '2x', idempotency_key: 'x', session_token: done.session_id }, ppHdr()))
        .rejects.toMatchObject({ response: { status: 409, data: { code: 'complement_already_in_order' } } })
      // fulfilment payload: one line per SKU, protection not shipped
      const f = buildFulfilmentOrder(o)
      expect(bySku(f.lines)).toEqual({ [VESPER]: 2, [BASELINE]: 2 })
      // subscription record keeps the composition; renewal ships it at the v6 renewal price
      const rec = await sub(done.subscription_id)
      expect(rec).toMatchObject({ offer_id: 'ritora-relax', offer_version: 7, tier_id: '2+1', cadence_days: 28, renewal_price_minor: 6999, items: [{ sku: VESPER, qty: 2 }, { sku: BASELINE, qty: 1 }] })
      expect(rec.lines.map((l: any) => [l.sku, l.qty, l.kind])).toEqual([[VESPER, 2, 'pack'], [BASELINE, 1, 'pack'], [BASELINE, 1, 'addon'], [PROTECT, 1, 'addon']])
      expect(sum.subscription.lines.map((l: any) => l.title)).toEqual(['Ritora [01] Vesper', 'Ritora [02] Baseline', '[02] Baseline — 1 bolsa', 'Protección del envío'])
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      const ro = await orderOf(rep.orders[rep.charged.indexOf(done.subscription_id)])
      expect(ro.metadata.dr).toMatchObject({ is_renewal: true, total_minor: 6999 + 2499 + 495 })
      expect(bySku(ro.items)).toEqual({ [VESPER]: 2, [BASELINE]: 2, [PROTECT]: 1 })
      for (const i of ro.items) expect(i.title).not.toMatch(FORMULA_WORD)
      expect(bySku(buildFulfilmentOrder(ro).lines)).toEqual({ [VESPER]: 2, [BASELINE]: 2 })
    })

    it('Baseline 3+2 one-time: 3 Baseline + 2 Vesper at 109.99; post-purchase Vesper upsell; after an accept the same pouch is never offered again', async () => {
      const s = await session({ offer_id: 'ritora-metabolism', tier_id: '3+2', purchase: 'one_time' })
      expect(s.quote.total_now_minor).toBe(10999)
      expect(bySku(s.quote.lines.filter((l: any) => l.kind === 'pack'))).toEqual({ [BASELINE]: 3, [VESPER]: 2 })
      const done = await finish(s.session_id, false)
      expect(bySku((await orderOf(done.order_id)).items)).toEqual({ [BASELINE]: 3, [VESPER]: 2 })
      // the Vesper pouches inside the pack do not suppress the Vesper post-purchase step
      const steps = (await api.get(`/store/dr/post-purchase/${done.order_id}/offers`, hdr())).data.steps
      expect(steps.map((x: any) => [x.index, x.offer_id, x.tier_id, x.total_minor, x.title])).toEqual([[0, 'ritora-pp-relax', '2x', 2999, '[01] Vesper — 2 bolsas'], [1, 'ritora-pp-relax', '1x', 1299, '[01] Vesper — 1 bolsa']])
      const up = await api.post(`/store/dr/post-purchase/${done.order_id}/accept`, { offer_id: 'ritora-pp-relax', tier_id: '2x', idempotency_key: 'up', session_token: done.session_id }, ppHdr())
      expect(up.data).toMatchObject({ status: 'completed', charged_minor: 2999 })
      // accepted → no downsell of the same pouch; a retry of the same accept stays idempotent
      expect((await api.get(`/store/dr/post-purchase/${done.order_id}/offers`, hdr())).data.steps).toEqual([])
      await expect(api.post(`/store/dr/post-purchase/${done.order_id}/accept`, { offer_id: 'ritora-pp-relax', tier_id: '1x', idempotency_key: 'down', session_token: done.session_id }, ppHdr()))
        .rejects.toMatchObject({ response: { status: 409, data: { code: 'complement_already_in_order' } } })
      expect((await api.post(`/store/dr/post-purchase/${done.order_id}/accept`, { offer_id: 'ritora-pp-relax', tier_id: '2x', idempotency_key: 'up', session_token: done.session_id }, ppHdr())).data.order_id).toBe(up.data.order_id)
      const sum = (await api.get(`/store/dr/orders/${done.order_id}/summary`, ppHdr())).data.summary
      expect(sum.post_purchase).toEqual([])
      expect(sum.post_purchase_orders.map((c: any) => c.total_minor)).toEqual([2999])
    })

    it('mixed cart with a mixed pack: Vesper 3+2 subscription + Baseline 2+1 one-time ×2 + protection — v6 totals, per-SKU hold, one subscription with the Vesper pack composition', async () => {
      const lines = [{ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription', qty: 1 }, { offer_id: 'ritora-metabolism', tier_id: '2+1', purchase: 'one_time', qty: 2 }]
      const s = await session({ lines, addon_ids: ['shipping-protection'] })
      const q = s.quote
      expect(q.total_now_minor).toBe(6799 + 2 * 7499 + 495)
      expect(q.cart_lines.map((c: any) => [c.offer_id, c.offer_version, c.units, c.total_minor, c.renewal_total_minor, c.title])).toEqual([
        ['ritora-relax', 7, 5, 6799, 9999, 'Ritora [01] Vesper'], ['ritora-metabolism', 7, 6, 14998, null, 'Ritora [02] Baseline']])
      const packs = q.lines.filter((l: any) => l.kind === 'pack')
      expect(bySku(packs.filter((l: any) => l.line_index === 0))).toEqual({ [VESPER]: 3, [BASELINE]: 2 })
      expect(bySku(packs.filter((l: any) => l.line_index === 1))).toEqual({ [BASELINE]: 4, [VESPER]: 2 })
      for (const c of q.cart_lines) expect(packs.filter((l: any) => l.line_index === c.line_index).reduce((n: number, l: any) => n + l.total_minor, 0)).toBe(c.total_minor)
      expect(q.next_payment).toMatchObject({ amount_minor: 9999 + 495, units: 5 })
      expect(bySku(q.next_payment.items.filter((i: any) => i.kind === 'pack'))).toEqual({ [VESPER]: 3, [BASELINE]: 2 })
      expect(Object.fromEntries((await holdRows(s.session_id)).map((r: any) => [r.inventory_item_id, Number(r.quantity)]))).toEqual({ [await itemIdOf(VESPER)]: 5, [await itemIdOf(BASELINE)]: 6 })
      const done = await finish(s.session_id, true)
      const o = await orderOf(done.order_id)
      expect(minor(o.total)).toBe(q.total_now_minor)
      expect(bySku(o.items)).toEqual({ [VESPER]: 5, [BASELINE]: 6, [PROTECT]: 1 })
      expect(o.items.filter((i: any) => i.metadata.line_index === 1).every((i: any) => i.metadata.purchase === 'one_time' && i.metadata.recurring === false)).toBe(true)
      const rec = await sub(done.subscription_id)
      expect(rec).toMatchObject({ offer_id: 'ritora-relax', offer_version: 7, tier_id: '3+2', renewal_price_minor: 9999, items: [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }] })
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      const ro = await orderOf(rep.orders[rep.charged.indexOf(done.subscription_id)])
      expect(bySku(ro.items)).toEqual({ [VESPER]: 3, [BASELINE]: 2, [PROTECT]: 1 })
      expect(ro.metadata.dr.total_minor).toBe(9999 + 495)
    })

    it('v6 stays sellable by exact version (single-product pack) and its subscriptions keep their composition', async () => {
      const s = await session({ lines: [{ offer_id: 'ritora-relax', offer_version: 6, tier_id: '2+1', purchase: 'subscription', qty: 1 }] })
      expect(s.quote.total_now_minor).toBe(4999)
      expect(bySku(s.quote.lines.filter((l: any) => l.kind === 'pack'))).toEqual({ [VESPER]: 3 })
      const done = await finish(s.session_id, true)
      expect(await sub(done.subscription_id)).toMatchObject({ offer_version: 6, items: [{ sku: VESPER, qty: 3 }], renewal_price_minor: 6999 })
      const rep = await runRenewals(C(), addDays(new Date(), 29))
      expect(bySku((await orderOf(rep.orders[rep.charged.indexOf(done.subscription_id)])).items)).toEqual({ [VESPER]: 3 })
    })

    it('portal quantity change on a v7 subscription keeps it complementary, priced from the published bundle', async () => {
      const s = await session({ offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription' })
      const done = await finish(s.session_id, true)
      const r = await createRequest(C(), await sub(done.subscription_id), { subscription_id: done.subscription_id, type: 'change_quantity', payload: { quantity: 5 } }, `qty-${randomUUID()}`)
      await applyRequest(C(), r.request.id, { actor: 'test' })
      expect(await sub(done.subscription_id)).toMatchObject({ offer_id: 'ritora-relax', offer_version: 7, tier_id: '3+2', renewal_price_minor: 9999, items: [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }] })
    })
  },
})
