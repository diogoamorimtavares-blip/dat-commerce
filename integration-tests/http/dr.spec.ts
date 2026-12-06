import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { seedRitora } from '../../src/lib/seed-ritora'
import { runRenewals, getOwned, runCommand } from '../../src/lib/subscriptions'
import { acceptPostPurchase } from '../../src/lib/post-purchase'
import { DrError, addDays } from '../../src/lib/offers'
import { listTestRecords, purgeTestRecords, releaseControlledOrder } from '../../src/lib/test-records'
import { isFulfilmentExcluded } from '../../src/lib/test-mode'
import { buildFulfilmentOrder } from '../../src/lib/fulfilment/order'
import { saveFunnelVersion, saveOfferVersion } from '../../src/lib/funnels'

jest.setTimeout(180_000)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 25_000): Promise<T> {
  const end = Date.now() + ms; let v = await fn()
  while (!ok(v) && Date.now() < end) { await wait(200); v = await fn() }
  return v
}

const untilOk = until

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    const hdr = () => ({ headers: { 'x-publishable-api-key': pk } })
    const ppHdr = () => ({ headers: { 'x-publishable-api-key': pk, 'x-dr-bff-secret': 'test-bff' } })
    const bff = (email: string, extra: Record<string, string> = {}) => ({ headers: { 'x-publishable-api-key': pk, 'x-dr-bff-secret': 'test-bff', 'x-dr-customer-email': email, ...extra } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a', fbc: 'fb.1.x' }, market: 'es', device: 'mobile', creative_id: 'c1' })
    const experiment = { experiment_id: 'e1', arm: 'A_storefront_pdp__standard_checkout', page_version: 'p@1', checkout_version: 'standard@1' }

    async function buy(o: { offer?: string; tier?: string; purchase: 'subscription' | 'one_time'; vault?: string; email?: string; bumps?: string[] }) {
      const email = o.email ?? `t+${randomUUID().slice(0, 8)}@example.com`
      const attr = attribution()
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: o.offer ?? 'ritora-relax', tier_id: o.tier ?? '2+1', purchase: o.purchase, market: 'es', locale: 'es-ES', attribution: attr, experiment, order_bump_offer_ids: o.bumps }, hdr())
      expect(s.status).toBe(201)
      const id = s.data.session_id
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, marketing_consent: true, shipping_address: addr }, hdr())
      const pay = await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', test_vault: o.vault, subscription_consent: o.purchase === 'subscription' ? { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } : undefined }, hdr())
      expect(pay.status).toBe(200)
      const c = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      return { id, email, quote: s.data.quote, complete: c.data, attr }
    }
    const subSvc = () => getContainer().resolve('dr_subscription') as any
    const sub = async (id: string) => (await subSvc().listDrSubscriptions({ id }))[0]

    beforeAll(async () => { pk = (await seedRitora(getContainer())).publishable_key })

    it('lists + resolves offers', async () => {
      const l = await api.get('/store/dr/offers?market=es', hdr()); expect(l.data.offers.map((o: any) => o.offer_id).sort()).toEqual(['ritora-metabolism', 'ritora-relax', 'ritora-routine'])
      const o = await api.get('/store/dr/offers/ritora-relax', hdr()); expect(o.data.offer.version).toBeGreaterThanOrEqual(1)
      await expect(api.get('/store/dr/offers/nope', hdr())).rejects.toMatchObject({ response: { status: 404 } })
    })

    it('one-time checkout: quote == charge, no subscription, idempotent complete', async () => {
      const r = await buy({ purchase: 'one_time' })
      expect(r.quote.next_payment).toBeNull(); expect(r.quote.total_now_minor).toBe(7499)
      expect(r.complete.status).toBe('completed'); expect(r.complete.order_display_id).toMatch(/^RIT-\d+$/); expect(r.complete.subscription_id).toBeUndefined()
      const again = await api.post(`/store/dr/checkout/sessions/${r.id}/complete`, { idempotency_key: 'c' }, hdr())
      expect(again.data.order_id).toBe(r.complete.order_id)
      expect(await subSvc().listDrSubscriptions({ email: r.email })).toHaveLength(0)
      const o = (await getContainer().resolve('order').listOrders({ id: r.complete.order_id }))[0]
      expect(o.metadata.dr.offer).toMatchObject({ offer_id: 'ritora-relax', version: expect.any(Number), tier_id: '2+1', purchase: 'one_time' })
      expect(o.metadata.dr.attribution.attribution_id).toBe(r.attr.attribution_id)
      expect(o.metadata.dr.total_minor).toBe(7499)
    })

    it('subscription checkout: next_payment disclosure, consent required + recorded, subscription created', async () => {
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription', market: 'es', locale: 'es-ES', attribution: attribution(), experiment }, hdr())
      expect(s.data.quote.total_now_minor).toBe(4999)
      expect(s.data.quote.next_payment).toMatchObject({ amount_minor: 6999, cadence_days: 28, units: 3 })
      await api.patch(`/store/dr/checkout/sessions/${s.data.session_id}`, { email: 'x@example.com', shipping_address: addr }, hdr())
      await expect(api.post(`/store/dr/checkout/sessions/${s.data.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'p' }, hdr())).rejects.toMatchObject({ response: { status: 422 } })
      const r = await buy({ purchase: 'subscription' })
      expect(r.complete.subscription_id).toBeTruthy()
      const sb = await sub(r.complete.subscription_id)
      expect(sb).toMatchObject({ status: 'active', renewal_price_minor: 6999, cadence_days: 28, attribution_id: r.attr.attribution_id, offer_id: 'ritora-relax' })
      expect(sb.consent.accepted).toBe(true); expect(sb.experiment.arm).toBe('A_storefront_pdp__standard_checkout')
      const log = await until(() => (getContainer().resolve('dr_event') as any).listDrEventLogs({ order_id: r.complete.order_id }), l => l.length >= 2)
      expect(log.map((e: any) => e.name)).toEqual(expect.arrayContaining(['Order Placed', 'Subscription Started']))
      const ob = await until(async () => (await (getContainer().resolve('dr_fulfilment') as any).listDrFulfilmentOutboxes({ order_id: r.complete.order_id }))[0], b => !!b && b.status !== 'pending')
      expect(ob).toMatchObject({ status: 'held', target: 'none', external_id: `medusa:${r.complete.order_id}`, brand: 'ritora' })
      expect(ob.payload).toMatchObject({ schema: 'dat.fulfilment_order.v1', store_domain: 'dat-commerce:ritora', is_renewal: false, tags: expect.arrayContaining(['subscription']) })
    })

    it('quote changes with tier, purchase type and bump', async () => {
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '1x', purchase: 'one_time', market: 'es', locale: 'es-ES', attribution: attribution(), experiment }, hdr())
      expect(s.data.quote.shipping_minor).toBeGreaterThanOrEqual(0)
      const u = await api.patch(`/store/dr/checkout/sessions/${s.data.session_id}`, { tier_id: '3+2', purchase: 'subscription' }, hdr())
      expect(u.data.quote.total_now_minor).toBe(6799); expect(u.data.quote.next_payment.amount_minor).toBe(9999)
    })

    it('renewal job with a fake clock creates a renewal order and advances the schedule', async () => {
      const r = await buy({ purchase: 'subscription' }); const id = r.complete.subscription_id
      const c = getContainer()
      expect((await runRenewals(c, new Date())).charged).toHaveLength(0) // not due yet
      const later = addDays(new Date(), 31)
      const rep = await runRenewals(c, later)
      expect(rep.charged).toContain(id)
      const sb = await sub(id); expect(sb.renewal_index).toBe(1); expect(+new Date(sb.next_charge_at)).toBeGreaterThan(+later)
      const ro = (await c.resolve('order').listOrders({ id: rep.orders[0] }))[0]
      expect(ro.metadata.dr).toMatchObject({ is_renewal: true, renewal_index: 1, subscription_id: id, total_minor: 6999 })
      expect((await runRenewals(c, later)).charged).not.toContain(id) // idempotent for same tick
      const log = await until(() => (c.resolve('dr_event') as any).listDrEventLogs({ subscription_id: id }), l => l.some((e: any) => e.name === 'Renewal Succeeded'))
      expect(log.map((e: any) => e.name)).toContain('Renewal Succeeded')
    })

    it('dunning: retries +1d,+3d,+7d, cancels at 14d; recovery via update_payment_method', async () => {
      const r = await buy({ purchase: 'subscription', vault: 'decline' }); const id = r.complete.subscription_id; const c = getContainer()
      let now = addDays(new Date(), 31)
      await runRenewals(c, now); let s = await sub(id); expect([s.status, s.failed_attempts]).toEqual(['past_due', 1]); expect(Math.round((+new Date(s.next_charge_at) - +now) / 86400000)).toBe(1)
      now = addDays(now, 1); await runRenewals(c, now); s = await sub(id); expect(s.failed_attempts).toBe(2); expect(Math.round((+new Date(s.next_charge_at) - +now) / 86400000)).toBe(3)
      now = addDays(now, 3); await runRenewals(c, now); s = await sub(id); expect(s.failed_attempts).toBe(3); expect(Math.round((+new Date(s.next_charge_at) - +now) / 86400000)).toBe(7)
      // recovery path on a second subscription
      const r2 = await buy({ purchase: 'subscription', vault: 'decline' }); const id2 = r2.complete.subscription_id
      await runRenewals(c, addDays(new Date(), 31))
      const owned = await getOwned(c, id2, { email: r2.email })
      await runCommand(c, owned, { type: 'update_payment_method', provider_setup_ref: 'manual_test:ok:new' }, 'k-pm', addDays(new Date(), 31))
      const rep = await runRenewals(c, addDays(new Date(), 32)); expect(rep.charged).toContain(id2)
      // original goes to final grace then cancels at first failure + 14d
      now = addDays(now, 7); await runRenewals(c, now); s = await sub(id); expect(s.failed_attempts).toBe(4); expect(s.status).toBe('past_due')
      const cancelAt = addDays(new Date(s.first_failed_at), 14); await runRenewals(c, addDays(cancelAt, 0.01)); s = await sub(id); expect(s.status).toBe('cancelled')
    })

    it('portal commands', async () => {
      const r = await buy({ purchase: 'subscription', tier: '1x' }); const id = r.complete.subscription_id; const c = getContainer()
      const cmd = (body: any, key: string) => api.post(`/store/dr/subscriptions/${id}/commands`, body, bff(r.email, { 'idempotency-key': key }))
      expect((await api.get('/store/dr/subscriptions', bff(r.email))).data.subscriptions).toHaveLength(1)
      await expect(api.get('/store/dr/subscriptions', hdr())).rejects.toMatchObject({ response: { status: 401 } })
      await expect(api.get(`/store/dr/subscriptions/${id}/save-offers`, bff('someone@else.com'))).rejects.toMatchObject({ response: { status: 404 } })
      const before = (await sub(id)).next_charge_at
      const skip = await cmd({ type: 'skip_next' }, 'k1'); expect(+new Date(skip.data.subscription.next_charge_at)).toBeGreaterThan(+new Date(before))
      const again = await cmd({ type: 'skip_next' }, 'k1'); expect(again.data.subscription.next_charge_at).toBe(skip.data.subscription.next_charge_at) // idempotent
      const pauseUntil = addDays(new Date(), 20).toISOString()
      expect((await cmd({ type: 'pause', until: pauseUntil }, 'k2')).data.subscription.status).toBe('paused')
      await expect(cmd({ type: 'pause', until: addDays(new Date(), 200).toISOString() }, 'k2b')).rejects.toMatchObject({ response: { data: { code: 'pause_too_long' } } })
      expect((await cmd({ type: 'resume' }, 'k3')).data.subscription.status).toBe('active')
      expect((await cmd({ type: 'reschedule', next_charge_at: addDays(new Date(), 10).toISOString() }, 'k4')).status).toBe(200)
      await expect(cmd({ type: 'change_cadence', cadence_days: 20 }, 'k5')).rejects.toMatchObject({ response: { data: { code: 'cadence_below_supply' } } })
      expect((await cmd({ type: 'change_cadence', cadence_days: 45 }, 'k6')).data.subscription.cadence_days).toBe(45)
      const sw = await cmd({ type: 'swap', items: [{ sku: 'RIT-METAB-POUCH-30', qty: 1 }] }, 'k7'); expect(sw.data.subscription.items[0].sku).toBe('RIT-METAB-POUCH-30'); expect(sw.data.subscription.renewal_price_minor).toBe(3799)
      await expect(cmd({ type: 'swap', items: [{ sku: 'RIT-METAB-POUCH-30', qty: 7 }] }, 'k8')).rejects.toMatchObject({ response: { data: { code: 'swap_not_supported' } } })
      const ad = await cmd({ type: 'update_address', address: { ...addr, city: 'Sevilla' } }, 'k9'); expect(ad.data.subscription.shipping_address.city).toBe('Sevilla')
      const so = await api.get(`/store/dr/subscriptions/${id}/save-offers?reason=too_expensive`, bff(r.email)); expect(so.data.save_offers.some((x: any) => x.kind === 'discount_next')).toBe(true)
      const acc = await cmd({ type: 'accept_save_offer', save_offer_id: 'discount_next' }, 'k10'); expect(acc.data.subscription.next_discount_percent).toBeGreaterThan(0)
      const pm = await api.post(`/store/dr/subscriptions/${id}/payment-method/setup`, {}, bff(r.email)); expect(pm.data.provider).toBe('manual_test')
      const cx = await cmd({ type: 'cancel', reason: 'too_much_product' }, 'k11'); expect(cx.data.subscription).toMatchObject({ status: 'cancelled', cancel_reason: 'too_much_product', next_charge_at: null })
      await expect(cmd({ type: 'skip_next' }, 'k12')).rejects.toMatchObject({ response: { status: 409 } })
      const names = (await until(() => (c.resolve('dr_event') as any).listDrEventLogs({ subscription_id: id }), l => l.length >= 7)).map((e: any) => e.name)
      expect(names).toEqual(expect.arrayContaining(['Subscription Skipped', 'Subscription Paused', 'Subscription Resumed', 'Product Swapped', 'Save Offer Accepted', 'Subscription Cancelled']))
    })

    it('complete returns success_url with the session token; providers endpoint lists configured providers in order', async () => {
      const r = await buy({ purchase: 'one_time' })
      expect(r.complete.success_url).toBe(`https://ritora.shop/checkout/success?session_token=${r.id}`)
      const p = await api.get('/store/dr/checkout/providers', hdr())
      expect(p.data.providers.map((x: any) => x.id)).toEqual(['manual_test']) // no payment keys in the test env
    })

    it('retention alignment: save-qty-1 drops to 1 pouch/month; cadence floor is 28 days (owner 2026-12-06)', async () => {
      const r = await buy({ purchase: 'subscription' }); const id = r.complete.subscription_id
      const cmd = (body: any, key: string) => api.post(`/store/dr/subscriptions/${id}/commands`, body, bff(r.email, { 'idempotency-key': key }))
      const so = await api.get(`/store/dr/subscriptions/${id}/save-offers?reason=too_much_product`, bff(r.email))
      expect(so.data.save_offers[0]).toEqual({ save_offer_id: 'save-qty-1', kind: 'swap_product' })
      const acc = await cmd({ type: 'accept_save_offer', save_offer_id: 'save-qty-1' }, 'q1')
      expect(acc.data.subscription.items).toEqual([{ sku: 'RIT-RELAX-POUCH-30-F2', qty: 1 }]); expect(acc.data.subscription.renewal_price_minor).toBe(3799)
      const r2 = await buy({ purchase: 'subscription', tier: '1x' }); const id2 = r2.complete.subscription_id
      const cmd2 = (body: any, key: string) => api.post(`/store/dr/subscriptions/${id2}/commands`, body, bff(r2.email, { 'idempotency-key': key }))
      expect((await api.get(`/store/dr/subscriptions/${id2}/save-offers?reason=taste_or_format`, bff(r2.email))).data.save_offers[0]).toEqual({ save_offer_id: 'save-swap', kind: 'swap_product' })
      await expect(cmd2({ type: 'accept_save_offer', save_offer_id: 'save-swap' }, 's0')).rejects.toMatchObject({ response: { data: { code: 'items_required' } } })
      const sw = await cmd2({ type: 'accept_save_offer', save_offer_id: 'save-swap', items: [{ sku: 'RIT-METAB-POUCH-30', qty: 1 }] }, 's1')
      expect(sw.data.subscription.items).toEqual([{ sku: 'RIT-METAB-POUCH-30', qty: 1 }])
      for (const days of [7, 27]) await expect(cmd({ type: 'change_cadence', cadence_days: days }, `c${days}`)).rejects.toMatchObject({ response: { data: { code: 'cadence_below_supply' } } })
      expect((await cmd({ type: 'change_cadence', cadence_days: 28 }, 'c28')).data.subscription.cadence_days).toBe(28)
      expect((await cmd({ type: 'change_cadence', cadence_days: 30 }, 'c30')).data.subscription.cadence_days).toBe(30)
    })

    it('seller entity is stamped on order metadata, subscription and the fulfilment payload', async () => {
      process.env.DR_PAYMENT_ENTITY_MANUAL_TEST = 'hk'
      try {
        const r = await buy({ purchase: 'subscription' })
        const o = (await getContainer().resolve('order').listOrders({ id: r.complete.order_id }))[0]
        expect(o.metadata.dr.seller_entity).toBe('hk')
        expect((await sub(r.complete.subscription_id)).seller_entity).toBe('hk')
        const ob = await until(async () => (await (getContainer().resolve('dr_fulfilment') as any).listDrFulfilmentOutboxes({ order_id: r.complete.order_id }))[0], b => !!b)
        expect(ob.payload.payment.seller_entity).toBe('hk')
      } finally { delete process.env.DR_PAYMENT_ENTITY_MANUAL_TEST }
    })

    it('pause: manual resume charges in 1 day; auto-end charges on paused_until after the Renewal Upcoming reminder', async () => {
      const c = getContainer(); const events = (id: string) => (c.resolve('dr_event') as any).listDrEventLogs({ subscription_id: id })
      // manual resume before the pause ends
      const a = await buy({ purchase: 'subscription' }); const ida = a.complete.subscription_id
      const t0 = new Date(); const until_ = addDays(t0, 20)
      await runCommand(c, await getOwned(c, ida, { email: a.email }), { type: 'pause', until: until_.toISOString() }, 'p1', t0)
      const resumed = await runCommand(c, await getOwned(c, ida, { email: a.email }), { type: 'resume' }, 'p2', t0)
      expect(resumed.subscription.status).toBe('active')
      expect(+new Date(resumed.subscription.next_charge_at)).toBe(+addDays(t0, 1))
      const ev = await untilOk(() => events(ida), l => l.some((e: any) => e.name === 'Subscription Resumed'))
      expect(ev.find((e: any) => e.name === 'Subscription Resumed').payload.next_charge_at).toBe(addDays(t0, 1).toISOString())
      expect((await runRenewals(c, t0)).charged).not.toContain(ida)           // not charged now
      expect((await runRenewals(c, addDays(t0, 1.01))).charged).toContain(ida) // charged the next day
      // auto-end of the pause
      const b = await buy({ purchase: 'subscription' }); const idb = b.complete.subscription_id
      await runCommand(c, await getOwned(c, idb, { email: b.email }), { type: 'pause', until: until_.toISOString() }, 'p3', t0)
      expect((await runRenewals(c, addDays(t0, 10))).charged).not.toContain(idb)
      const rem = await runRenewals(c, addDays(until_, -3)); expect(rem.reminded).toContain(idb); expect(rem.charged).not.toContain(idb)
      const end = await runRenewals(c, addDays(until_, 0.01)); expect(end.charged).toContain(idb)
      const sb = await sub(idb); expect(sb.status).toBe('active'); expect(sb.renewal_index).toBe(1)
      const names = (await untilOk(() => events(idb), l => l.some((e: any) => e.name === 'Renewal Succeeded'))).map((e: any) => e.name)
      expect(names.indexOf('Renewal Upcoming')).toBeGreaterThan(-1); expect(names.indexOf('Renewal Upcoming')).toBeLessThan(names.indexOf('Renewal Succeeded'))
    })

    it('funnels: served without a deploy, versioned edits change bumps/upsells/payment routing; admin routes are not public', async () => {
      const c = getContainer()
      const f1 = await api.get('/store/dr/funnels/ritora-main?market=es', hdr())
      expect(f1.data.funnel).toMatchObject({ funnel_id: 'ritora-main', version: 1, default_offer_id: 'ritora-relax', checkout_variant: 'standard@1', order_bump_offer_ids: [], post_purchase_offer_ids: [] })
      expect(f1.data.funnel.offer_ids).toEqual(['ritora-relax', 'ritora-metabolism', 'ritora-routine'])
      await expect(api.get('/store/dr/funnels/nope', hdr())).rejects.toMatchObject({ response: { status: 404 } })
      await expect(api.post('/admin/dr/funnels', {})).rejects.toMatchObject({ response: { status: 401 } })
      await expect(api.get('/admin/dr/offers')).rejects.toMatchObject({ response: { status: 401 } })
      // invalid edits are rejected, nothing stored
      await expect(saveFunnelVersion(c, { ...f1.data.funnel, brand: 'ritora', status: 'approved', payment: { entity: { stripe: 'xx' } } } as any)).rejects.toMatchObject({ code: 'invalid_funnel' })
      await expect(saveFunnelVersion(c, { ...f1.data.funnel, brand: 'ritora', status: 'approved', post_purchase_offer_ids: ['ghost'] } as any)).rejects.toMatchObject({ code: 'unknown_offer' })
      // v2: funnel-level bump = routine, upsell = metabolism, entity per market, provider order
      const v2 = await saveFunnelVersion(c, { funnel_id: 'ritora-main', status: 'approved', brand: 'ritora', offer_ids: f1.data.funnel.offer_ids, default_offer_id: 'ritora-relax', checkout_variant: 'mobile_dr@1',
        order_bump_offer_ids: ['ritora-routine'], post_purchase_offer_ids: ['ritora-metabolism'], payment: { provider_order: ['paypal', 'stripe'], entity: { manual_test: 'uk' }, markets: { es: { entity: { manual_test: 'hk' } } } } } as any)
      expect(v2.version).toBe(2)
      const f2 = await api.get('/store/dr/funnels/ritora-main?market=es', hdr()); expect(f2.data.funnel).toMatchObject({ version: 2, checkout_variant: 'mobile_dr@1', order_bump_offer_ids: ['ritora-routine'], post_purchase_offer_ids: ['ritora-metabolism'] })
      expect(f2.data.funnel.providers).toEqual([{ id: 'manual_test', seller_entity: 'hk' }])
      expect((await api.get('/store/dr/checkout/providers?funnel_id=ritora-main&market=fr', hdr())).data.providers).toEqual([{ id: 'manual_test', seller_entity: 'uk' }]) // fr: no market override
      // the funnel's bump list overrides the offer's own (metabolism no longer allowed, routine is)
      const mk = (bumps: string[]) => api.post('/store/dr/checkout/sessions', { funnel_id: 'ritora-main', offer_id: 'ritora-relax', tier_id: '1x', purchase: 'one_time', market: 'es', locale: 'es-ES', attribution: attribution(), experiment, order_bump_offer_ids: bumps }, hdr())
      await expect(mk(['ritora-metabolism'])).rejects.toMatchObject({ response: { data: { code: 'bump_not_allowed' } } })
      const ok = await mk(['ritora-routine']); expect(ok.status).toBe(201)
      // entity from the funnel's market routing lands on the order; post-purchase list is the funnel's
      const id = ok.data.session_id
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email: `f+${randomUUID().slice(0, 6)}@example.com`, shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p' }, hdr())
      const done = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      const o = (await c.resolve('order').listOrders({ id: done.data.order_id }))[0]
      expect(o.metadata.dr).toMatchObject({ seller_entity: 'hk', funnel_id: 'ritora-main', funnel_version: 2 })
      await expect(api.post(`/store/dr/post-purchase/${done.data.order_id}/accept`, { offer_id: 'ritora-routine', tier_id: '1x', idempotency_key: 'x', session_token: id }, ppHdr())).rejects.toMatchObject({ response: { data: { code: 'offer_not_allowed' } } })
      // offers are versioned the same way
      const cur = (await api.get('/store/dr/offers/ritora-relax', hdr())).data.offer
      const nv = await saveOfferVersion(c, { ...cur, order_bump_offer_ids: ['ritora-metabolism', 'ritora-routine'] })
      expect(nv.version).toBe(cur.version + 1)
      expect((await api.get('/store/dr/offers/ritora-relax', hdr())).data.offer.order_bump_offer_ids).toEqual(['ritora-metabolism', 'ritora-routine'])
      await expect(saveOfferVersion(c, { ...cur, tiers: cur.tiers.map((t: any) => ({ ...t, is_default: true })) })).rejects.toMatchObject({ code: 'invalid_offer' })
    })

    it('fulfilment proof: contract-level FulfilmentOrder carries the right quantities for every tier (incl. free units) and each renewal cycle', async () => {
      const c = getContainer(); process.env.DR_PAYMENT_ENTITY_MANUAL_TEST = 'uk'
      const fo = async (orderId: string) => {
        const { data } = await c.resolve('query').graph({ entity: 'order', fields: ['id', 'display_id', 'email', 'created_at', 'total', 'shipping_total', 'metadata', 'shipping_address.*', 'items.*'], filters: { id: orderId } })
        return buildFulfilmentOrder(data[0])
      }
      const units = (f: any, sku?: string) => f.lines.filter((l: any) => !sku || l.sku === sku).reduce((n: number, l: any) => n + l.qty, 0)
      // offer, tier, expected pouches per SKU (2+1 = 3 pouches, 3+2 = 5; v7 complementary packs: 2 + 1 / 3 + 2 of the other protocol; routine = both SKUs)
      const cases: [string, string, Record<string, number>][] = [
        ['ritora-relax', '1x', { 'RIT-RELAX-POUCH-30-F2': 1 }], ['ritora-relax', '2+1', { 'RIT-RELAX-POUCH-30-F2': 2, 'RIT-METAB-POUCH-30-F2': 1 }], ['ritora-relax', '3+2', { 'RIT-RELAX-POUCH-30-F2': 3, 'RIT-METAB-POUCH-30-F2': 2 }],
        ['ritora-metabolism', '1x', { 'RIT-METAB-POUCH-30-F2': 1 }], ['ritora-metabolism', '2+1', { 'RIT-METAB-POUCH-30-F2': 2, 'RIT-RELAX-POUCH-30-F2': 1 }], ['ritora-metabolism', '3+2', { 'RIT-METAB-POUCH-30-F2': 3, 'RIT-RELAX-POUCH-30-F2': 2 }],
        ['ritora-routine', '1x', { 'RIT-RELAX-POUCH-30-F2': 1, 'RIT-METAB-POUCH-30-F2': 1 }], ['ritora-routine', '2+1', { 'RIT-RELAX-POUCH-30-F2': 3, 'RIT-METAB-POUCH-30-F2': 3 }], ['ritora-routine', '3+2', { 'RIT-RELAX-POUCH-30-F2': 5, 'RIT-METAB-POUCH-30-F2': 5 }],
      ]
      try {
        for (const purchase of ['one_time', 'subscription'] as const) for (const [offer, tier, exp] of cases) {
          const r = await buy({ offer, tier, purchase })
          const f = await fo(r.complete.order_id)
          expect({ offer, tier, purchase, ...Object.fromEntries(Object.keys(exp).map(k => [k, units(f, k)])) }).toEqual({ offer, tier, purchase, ...exp })
          expect(units(f)).toBe(Object.values(exp).reduce((a, b) => a + b, 0))
          expect(f.external_id).toBe(`medusa:${r.complete.order_id}`); expect(f.is_renewal).toBe(false)
          expect(f.tags).toEqual(purchase === 'subscription' ? ['dat-commerce', 'dr', 'subscription'] : ['dat-commerce', 'dr'])
          expect(f.payment.seller_entity).toBe('uk'); expect([offer, tier, purchase, f.total_minor]).toEqual([offer, tier, purchase, r.quote.total_now_minor])
          expect(f.display_id).toMatch(/^RIT-\d+$/); expect(f.shipping_address.country_code).toBe('es')
        }
        // each renewal cycle is a NEW fulfilment order with the renewal quantity
        for (const [offer, tier, exp] of cases.filter(x => x[0] !== 'ritora-routine')) {
          const r = await buy({ offer, tier, purchase: 'subscription' }); const id = r.complete.subscription_id
          const first = await fo(r.complete.order_id)
          let at = addDays(new Date(), 31); const seen = new Set([first.external_id])
          for (const idx of [1, 2]) {
            const rep = await runRenewals(c, at); const orderId = rep.orders[rep.charged.indexOf(id)]
            expect(orderId).toBeTruthy()
            const f = await fo(orderId)
            expect(seen.has(f.external_id)).toBe(false); seen.add(f.external_id)
            expect(f.is_renewal).toBe(true); expect(f.renewal_index).toBe(idx); expect(f.tags).toEqual(['dat-commerce', 'dr', 'subscription', `renewal-${idx}`])
            for (const [sku, n] of Object.entries(exp)) expect(units(f, sku)).toBe(n)
            expect(f.payment.seller_entity).toBe('uk')
            at = addDays(at, 31)
          }
        }
      } finally { delete process.env.DR_PAYMENT_ENTITY_MANUAL_TEST }
    })

    it('isolated test-order mode: token-gated manual_test in production, test=true everywhere, no fulfilment, renewals stay test, purge/release tooling', async () => {
      const c = getContainer(); const prevEnv = process.env.NODE_ENV
      process.env.DR_TEST_TOKEN = 'tok-test-123'
      const T = { headers: { 'x-publishable-api-key': pk, 'x-dr-test-token': 'tok-test-123' } }
      const body = (extra: any = {}) => ({ offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'subscription', market: 'es', locale: 'es-ES', attribution: { ...attribution(), client_ip_address: '203.0.113.9', client_user_agent: 'UA/1' }, experiment, ...extra })
      const consent = { accepted: true, text_key: 'k', shown_at: new Date().toISOString() }
      try {
        process.env.NODE_ENV = 'production'
        // without the token manual_test is never offered or accepted
        expect((await api.get('/store/dr/checkout/providers', hdr())).data.providers.map((x: any) => x.id)).not.toContain('manual_test')
        const live = await api.post('/store/dr/checkout/sessions', body(), hdr())
        expect(live.data.purchase_event_id).toMatch(/^[0-9a-f-]{36}$/); expect(live.data.subscribe_event_id).toBeUndefined()
        await api.patch(`/store/dr/checkout/sessions/${live.data.session_id}`, { email: 'live@example.com', shipping_address: addr }, hdr())
        await expect(api.post(`/store/dr/checkout/sessions/${live.data.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'x', subscription_consent: consent }, hdr())).rejects.toMatchObject({ response: { status: 403, data: { code: 'provider_unavailable' } } })
        // wrong token is a hard 403, never a silent live session
        await expect(api.post('/store/dr/checkout/sessions', body(), { headers: { 'x-publishable-api-key': pk, 'x-dr-test-token': 'nope' } })).rejects.toMatchObject({ response: { status: 403, data: { code: 'invalid_test_token' } } })
        // valid token: manual_test is offered and works in production
        expect((await api.get('/store/dr/checkout/providers', T)).data.providers.map((x: any) => x.id)).toContain('manual_test')
        const s = await api.post('/store/dr/checkout/sessions', body(), { headers: { ...T.headers, 'x-client-ip': '198.51.100.7', 'x-client-ua': 'Mozilla/5.0 TestUA', 'x-client-url': 'https://ritora.shop/checkout?x=1' } }); const id = s.data.session_id
        await api.patch(`/store/dr/checkout/sessions/${id}`, { email: 'tester@example.com', marketing_consent: true, shipping_address: addr }, hdr())
        await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', subscription_consent: consent }, hdr())
        const done = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
        expect(done.data).toMatchObject({ status: 'completed', test: true, purchase_event_id: `purchase:${done.data.order_id}`, subscribe_event_id: `subscribe:${done.data.order_id}` })
        const o = (await c.resolve('order').listOrders({ id: done.data.order_id }))[0]
        expect(o.metadata.test).toBe(true); expect(o.metadata.dr.test).toBe(true); expect(isFulfilmentExcluded(o)).toBe(true)
        const sb = await sub(done.data.subscription_id); expect(sb.test).toBe(true)
        const evs = await until(() => (c.resolve('dr_event') as any).listDrEventLogs({ order_id: done.data.order_id }), l => l.some((e: any) => e.name === 'Order Placed'))
        expect(evs.every((e: any) => e.payload.test === true)).toBe(true)
        const op = evs.find((e: any) => e.name === 'Order Placed').payload
        expect(op.event_id).toBe(`purchase:${done.data.order_id}`); expect(op.event_source_url).toBe('https://ritora.shop/checkout?x=1')
        expect(op.attribution).toMatchObject({ client_ip_address: '198.51.100.7', client_user_agent: 'Mozilla/5.0 TestUA' }); expect(op.customer).toMatchObject({ last_name: 'Prueba', postal_code: '28001', city: 'Madrid', country_code: 'es' })
        const ss = await until(() => (c.resolve('dr_event') as any).listDrEventLogs({ order_id: done.data.order_id, name: 'Subscription Started' }), l => l.length > 0)
        expect(ss[0].payload.event_id).toBe(`subscribe:${done.data.order_id}`)
        // test=true session cannot take a real provider
        const s2 = await api.post('/store/dr/checkout/sessions', body(), T); await api.patch(`/store/dr/checkout/sessions/${s2.data.session_id}`, { email: 't2@example.com', shipping_address: addr }, hdr())
        await expect(api.post(`/store/dr/checkout/sessions/${s2.data.session_id}/payment`, { provider: 'stripe', idempotency_key: 'p', subscription_consent: consent }, hdr())).rejects.toMatchObject({ response: { data: { code: 'test_mode_requires_manual_test' } } })
        // renewal of a test subscription runs but stays test, and is never fulfilled
        const rep = await runRenewals(c, addDays(new Date(), 31)); const rid = rep.orders[rep.charged.indexOf(done.data.subscription_id)]
        const ro = (await c.resolve('order').listOrders({ id: rid }))[0]
        expect(ro.metadata.test).toBe(true); expect(ro.metadata.dr.test).toBe(true); expect(isFulfilmentExcluded(ro)).toBe(true)
        await wait(1500)
        expect((await (c.resolve('dr_fulfilment') as any).listDrFulfilmentOutboxes({ order_id: done.data.order_id }))[0]).toBeUndefined()
        expect((await (c.resolve('dr_fulfilment') as any).listDrFulfilmentOutboxes({ order_id: rid }))[0]).toBeUndefined()
        // controlled_test (token + real=1): normal order flagged controlled_test, held from fulfilment until released
        process.env.NODE_ENV = prevEnv // no real provider keys in the suite: use manual_test for the mechanics
        const cs = await api.post('/store/dr/checkout/sessions?real=1', body({ purchase: 'one_time' }), T); const cid = cs.data.session_id
        await api.patch(`/store/dr/checkout/sessions/${cid}`, { email: 'ctl@example.com', shipping_address: addr }, hdr())
        await api.post(`/store/dr/checkout/sessions/${cid}/payment`, { provider: 'manual_test', idempotency_key: 'p' }, hdr())
        const cd = await api.post(`/store/dr/checkout/sessions/${cid}/complete`, { idempotency_key: 'c' }, hdr())
        expect(cd.data.controlled_test).toBe(true); expect(cd.data.test).toBeUndefined()
        let co = (await c.resolve('order').listOrders({ id: cd.data.order_id }))[0]
        expect(co.metadata.controlled_test).toBe(true); expect(isFulfilmentExcluded(co)).toBe(true)
        await wait(1000); expect((await (c.resolve('dr_fulfilment') as any).listDrFulfilmentOutboxes({ order_id: cd.data.order_id }))[0]).toBeUndefined()
        await releaseControlledOrder(c, cd.data.order_id)
        co = (await c.resolve('order').listOrders({ id: cd.data.order_id }))[0]; expect(isFulfilmentExcluded(co)).toBe(false); expect((await (c.resolve('dr_fulfilment') as any).listDrFulfilmentOutboxes({ order_id: cd.data.order_id }))[0]).toMatchObject({ status: 'held', target: 'none' })
        await expect(releaseControlledOrder(c, done.data.order_id)).rejects.toThrow(/never be released/)
        // purge: test=true records go, controlled stays unless explicitly included
        const before = await listTestRecords(c); expect(before.orders.length).toBeGreaterThanOrEqual(3)
        const del = await purgeTestRecords(c); expect(del.orders).toBeGreaterThanOrEqual(2); expect(del.subscriptions).toBeGreaterThanOrEqual(1)
        const after = await listTestRecords(c); expect(after.orders.every((x: any) => x.metadata.controlled_test && !x.metadata.test)).toBe(true); expect(after.orders.map((x: any) => x.id)).toContain(cd.data.order_id)
        expect((await purgeTestRecords(c, { includeControlled: true })).orders).toBeGreaterThanOrEqual(1)
        expect((await listTestRecords(c)).orders).toHaveLength(0)
      } finally { process.env.NODE_ENV = prevEnv; delete process.env.DR_TEST_TOKEN }
    })

    it('post-purchase one-click accept charges the saved method once', async () => {
      const r = await buy({ purchase: 'subscription' })
      // v5: a Vesper order's one-click list = [02] Baseline 2 pouches (29.99), else 1 pouch (12.99)
      const body = { offer_id: 'ritora-pp-metabolism', tier_id: '2x', idempotency_key: 'pp1', session_token: r.id }
      // the order id alone never charges: no BFF secret → 401; secret but another session's token → 403
      await expect(api.post(`/store/dr/post-purchase/${r.complete.order_id}/accept`, body, hdr())).rejects.toMatchObject({ response: { status: 401 } })
      await expect(api.post(`/store/dr/post-purchase/${r.complete.order_id}/accept`, { ...body, session_token: 'cart_not_this_one' }, ppHdr())).rejects.toMatchObject({ response: { status: 403 } })
      const a = await api.post(`/store/dr/post-purchase/${r.complete.order_id}/accept`, body, ppHdr())
      expect(a.data).toMatchObject({ status: 'completed', charged_minor: 2999 })
      const b = await api.post(`/store/dr/post-purchase/${r.complete.order_id}/accept`, body, ppHdr()); expect(b.data.order_id).toBe(a.data.order_id)
      // one-off: a plain order, no subscription, no credit against anything
      const o = (await getContainer().resolve('order').listOrders({ id: a.data.order_id }))[0]
      expect(o.metadata.dr).toMatchObject({ post_purchase: true, one_off: true, is_renewal: false, parent_order_id: r.complete.order_id }); expect(o.metadata.dr.subscription_id).toBeUndefined()
      expect(JSON.stringify(o.metadata.dr)).not.toMatch(/credit/)
      expect(await subSvc().listDrSubscriptions({ email: r.email })).toHaveLength(1)
    })
  },
})
