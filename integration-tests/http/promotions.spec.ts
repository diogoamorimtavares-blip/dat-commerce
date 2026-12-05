import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { Modules } from '@medusajs/framework/utils'
import { seedRitora } from '../../src/lib/seed-ritora'
import { seedPromotions } from '../../src/lib/seed-promotions'
import { renewOne } from '../../src/lib/subscriptions'
import { RITORA_PROMOTIONS } from '../../scripts/seed-promotions'

jest.setTimeout(240_000)

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    const hdr = () => ({ headers: { 'x-publishable-api-key': pk } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a' }, market: 'es', device: 'mobile' })
    const experiment = { experiment_id: 'e1', arm: 'A_storefront_pdp__standard_checkout', page_version: 'p@1', checkout_version: 'standard@1' }
    const create = (extra: Record<string, unknown> = {}) => api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'one_time', market: 'es', locale: 'es-ES', attribution: attribution(), experiment, ...extra }, hdr())
    const err = async (p: Promise<any>) => { try { await p; return null } catch (e: any) { return { status: e.response?.status, code: e.response?.data?.code } } }
    async function payAndComplete(id: string, email: string, purchase: 'one_time' | 'subscription' = 'one_time') {
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, shipping_address: addr }, hdr())
      const pay = await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', ...(purchase === 'subscription' ? { subscription_consent: { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } } : {}) }, hdr())
      const c = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      return { pay: pay.data, complete: c.data }
    }
    const order = async (id: string) => (await getContainer().resolve(Modules.ORDER).listOrders({ id }, { relations: ['items', 'items.adjustments'] }))[0]
    const payment = async (orderId: string) => {
      const q = getContainer().resolve('query') as any
      const { data } = await q.graph({ entity: 'order', fields: ['payment_collections.amount', 'total'], filters: { id: orderId } })
      return data[0]
    }

    beforeAll(async () => {
      const c = getContainer()
      pk = (await seedRitora(c)).publishable_key
      const res = await seedPromotions(c, [
        ...RITORA_PROMOTIONS,
        { code: 'FIVEEUR', type: 'fixed', value: 5, target: 'order' },
        { code: 'ONCE', type: 'percentage', value: 15, target: 'order', limit: 1 },
        { code: 'LOYAL', type: 'percentage', value: 10, target: 'order', renewals: 2, label: 'Fidelidad' },
        { code: 'OFF', type: 'percentage', value: 10, target: 'order', status: 'inactive' },
      ])
      expect(res.map(r => r.action)).toEqual(['created', 'created', 'created', 'created', 'created', 'created', 'created'])
      expect((await seedPromotions(c, RITORA_PROMOTIONS)).map(r => r.action)).toEqual(['exists', 'exists', 'exists']) // idempotent
    })

    it('10OFF (any case, trimmed): quote, charge, order and metadata all carry the discount', async () => {
      const s = await create({ promo_code: ' 10off ' })
      expect(s.data.promotion_error).toBeUndefined()
      const qt = s.data.quote
      expect(qt).toMatchObject({ subtotal_minor: 7499, discount_minor: 750, total_now_minor: 6749, promo_code: '10OFF' })
      expect(qt.promotions).toEqual([{ code: '10OFF', label: '10OFF', discount_minor: 750, automatic: false, applies_to_renewals: false, renewal_cycles: null }])
      const r = await payAndComplete(s.data.session_id, `p+${randomUUID().slice(0, 8)}@example.com`)
      expect(r.pay.quote.total_now_minor).toBe(6749)
      expect(r.complete.status).toBe('completed')
      const o = await order(r.complete.order_id)
      expect(o.metadata.dr).toMatchObject({ promo_code: '10OFF', discount_minor: 750, total_minor: 6749 })
      const p = await payment(r.complete.order_id)
      expect(Math.round(Number(p.payment_collections[0].amount) * 100)).toBe(6749)
      expect(Math.round(Number(p.total) * 100)).toBe(6749)
      const log = await (getContainer().resolve('dr_event') as any).listDrEventLogs({ order_id: r.complete.order_id, name: 'Order Placed' })
      if (log[0]) expect(Number(log[0].value_minor ?? log[0].payload?.value_minor)).toBe(6749) // event value = charged amount
    })

    it('fixed amount and percentage; EXTRA20', async () => {
      expect((await create({ promo_code: 'fiveeur' })).data.quote).toMatchObject({ discount_minor: 500, total_now_minor: 6999 })
      expect((await create({ promo_code: 'Extra20' })).data.quote).toMatchObject({ discount_minor: 1500, total_now_minor: 5999 })
    })

    it('invalid / inactive codes: create continues without the code; PATCH is a 422 with a stable code', async () => {
      const s = await create({ promo_code: 'NOPE' })
      expect(s.data.promotion_error).toEqual({ code: 'promo_code_invalid', promo_code: 'NOPE' })
      expect(s.data.quote).toMatchObject({ discount_minor: 0, total_now_minor: 7499, promo_code: null, promotions: [] })
      const id = s.data.session_id
      expect(await err(api.patch(`/store/dr/checkout/sessions/${id}`, { promo_code: 'OFF' }, hdr()))).toEqual({ status: 422, code: 'promo_code_expired' })
      expect(await err(api.patch(`/store/dr/checkout/sessions/${id}`, { promo_code: 'x y' }, hdr()))).toEqual({ status: 422, code: 'promo_code_invalid' })
      const ok = await api.patch(`/store/dr/checkout/sessions/${id}`, { promo_code: '10OFF' }, hdr())
      expect(ok.data.quote).toMatchObject({ discount_minor: 750, promo_code: '10OFF' })
      // a failed replacement keeps the previous code
      await err(api.patch(`/store/dr/checkout/sessions/${id}`, { promo_code: 'NOPE' }, hdr()))
      expect((await api.get(`/store/dr/checkout/sessions/${id}`, hdr())).data.quote).toMatchObject({ discount_minor: 750, promo_code: '10OFF' })
      // remove
      const rm = await api.patch(`/store/dr/checkout/sessions/${id}`, { promo_code: null }, hdr())
      expect(rm.data.quote).toMatchObject({ discount_minor: 0, total_now_minor: 7499, promo_code: null })
    })

    it('reprice keeps the code and re-quotes it on the new tier', async () => {
      const s = await create({ promo_code: '10OFF' })
      const u = await api.patch(`/store/dr/checkout/sessions/${s.data.session_id}`, { tier_id: '3+2' }, hdr())
      expect(u.data.quote.promo_code).toBe('10OFF')
      expect(u.data.quote.discount_minor).toBe(Math.round(u.data.quote.subtotal_minor * 0.1 + u.data.quote.shipping_minor * 0.1))
      expect(u.data.quote.total_now_minor).toBe(u.data.quote.subtotal_minor + u.data.quote.shipping_minor - u.data.quote.discount_minor)
    })

    it('global usage limit: ONCE works once, then is exhausted', async () => {
      const s = await create({ promo_code: 'ONCE' })
      expect(s.data.quote.discount_minor).toBeGreaterThan(0)
      const r = await payAndComplete(s.data.session_id, `o+${randomUUID().slice(0, 8)}@example.com`)
      expect(r.complete.status).toBe('completed')
      expect((await create({ promo_code: 'ONCE' })).data.promotion_error).toEqual({ code: 'promo_code_exhausted', promo_code: 'ONCE' })
    })

    it('WELCOME: once per customer email', async () => {
      const email = `w+${randomUUID().slice(0, 8)}@example.com`
      expect((await create({ promo_code: 'welcome' })).data.promotion_error).toEqual({ code: 'promo_code_requires_email', promo_code: 'welcome' })
      const s = await create({ promo_code: 'welcome', email })
      expect(s.data.quote).toMatchObject({ discount_minor: 750, promo_code: 'WELCOME' })
      const r = await payAndComplete(s.data.session_id, email)
      expect(r.complete.status).toBe('completed')
      const again = await create({ promo_code: 'WELCOME', email })
      expect(again.data.promotion_error?.code).toBe('promo_code_already_used')
      const other = await create({ promo_code: 'WELCOME', email: `x+${randomUUID().slice(0, 8)}@example.com` })
      expect(other.data.quote.promo_code).toBe('WELCOME')
    })

    it('subscription: default first order only — renewal at the normal price', async () => {
      const s = await create({ purchase: 'subscription', promo_code: '10OFF' })
      expect(s.data.quote).toMatchObject({ total_now_minor: 4999 - 500, discount_minor: 500 })
      expect(s.data.quote.next_payment).toMatchObject({ amount_minor: 6999 })
      expect(s.data.quote.next_payment.discount_minor).toBeUndefined()
      const r = await payAndComplete(s.data.session_id, `s+${randomUUID().slice(0, 8)}@example.com`, 'subscription')
      const svc = getContainer().resolve('dr_subscription') as any
      const sub = (await svc.listDrSubscriptions({ id: r.complete.subscription_id }))[0]
      expect(sub.renewal_promotions).toBeNull()
      const out = await renewOne(getContainer(), sub, new Date(Date.now() + 31 * 86400000))
      const ro = await order(out.order_id!)
      expect(ro.metadata.dr.total_minor).toBe(6999)
      expect(ro.metadata.dr.promo_code).toBeUndefined()
    })

    it('subscription with a renewal-flagged promotion (renewal_cycles 2): renewals 1-2 discounted, 3 at full price', async () => {
      const s = await create({ purchase: 'subscription', promo_code: 'loyal' })
      expect(s.data.quote.promotions[0]).toMatchObject({ code: 'LOYAL', label: 'Fidelidad', applies_to_renewals: true, renewal_cycles: 2 })
      expect(s.data.quote.next_payment).toMatchObject({ amount_minor: 6299, discount_minor: 700 })
      const r = await payAndComplete(s.data.session_id, `l+${randomUUID().slice(0, 8)}@example.com`, 'subscription')
      const c = getContainer()
      const svc = c.resolve('dr_subscription') as any
      const get = async () => (await svc.listDrSubscriptions({ id: r.complete.subscription_id }))[0]
      expect((await get()).renewal_promotions).toEqual([expect.objectContaining({ code: 'LOYAL', type: 'percentage', value: 10, cycles: 2 })])
      const o = await order(r.complete.order_id)
      expect(o.metadata.dr.next_payment_disclosed).toMatchObject({ amount_minor: 6299, discount_minor: 700 })
      const totals: number[] = []
      for (let i = 1; i <= 3; i++) {
        const out = await renewOne(c, await get(), new Date(Date.now() + 31 * i * 86400000))
        const ro = await order(out.order_id!)
        totals.push(ro.metadata.dr.total_minor)
        if (i <= 2) expect(ro.metadata.dr).toMatchObject({ promo_code: 'LOYAL', discount_minor: 700 })
      }
      expect(totals).toEqual([6299, 6299, 6999])
    })

    it('automatic promotion: applies with no code and shows as a discount line', async () => {
      const c = getContainer()
      const [sc] = await c.resolve(Modules.SALES_CHANNEL).listSalesChannels({ name: 'Ritora' })
      const [auto] = await (c.resolve(Modules.PROMOTION) as any).createPromotions([{ code: 'AUTO5', type: 'standard', status: 'active', is_automatic: true, is_tax_inclusive: true,
        application_method: { type: 'fixed', target_type: 'order', allocation: 'across', value: 5, currency_code: 'eur' }, rules: [{ attribute: 'sales_channel_id', operator: 'eq', values: [sc.id] }] }])
      try {
        const s = await create()
        expect(s.data.quote).toMatchObject({ discount_minor: 500, total_now_minor: 6999, promo_code: null })
        expect(s.data.quote.promotions).toEqual([expect.objectContaining({ code: 'AUTO5', automatic: true, discount_minor: 500 })])
        // an automatic promotion is not a code a customer can type
        expect((await create({ promo_code: 'AUTO5' })).data.promotion_error?.code).toBe('promo_code_invalid')
      } finally { await (c.resolve(Modules.PROMOTION) as any).deletePromotions([auto.id]) }
    })
  },
})
