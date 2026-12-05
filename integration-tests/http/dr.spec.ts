import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { seedRitora } from '../../src/lib/seed-ritora'
import { runRenewals, getOwned, runCommand } from '../../src/lib/subscriptions'
import { acceptPostPurchase } from '../../src/lib/post-purchase'
import { DrError, addDays } from '../../src/lib/offers'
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
      expect(s.data.quote.next_payment).toMatchObject({ amount_minor: 6999, cadence_days: 30, units: 3 })
      await api.patch(`/store/dr/checkout/sessions/${s.data.session_id}`, { email: 'x@example.com', shipping_address: addr }, hdr())
      await expect(api.post(`/store/dr/checkout/sessions/${s.data.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'p' }, hdr())).rejects.toMatchObject({ response: { status: 422 } })
      const r = await buy({ purchase: 'subscription' })
      expect(r.complete.subscription_id).toBeTruthy()
      const sb = await sub(r.complete.subscription_id)
      expect(sb).toMatchObject({ status: 'active', renewal_price_minor: 6999, cadence_days: 30, attribution_id: r.attr.attribution_id, offer_id: 'ritora-relax' })
      expect(sb.consent.accepted).toBe(true); expect(sb.experiment.arm).toBe('A_storefront_pdp__standard_checkout')
      const log = await until(() => (getContainer().resolve('dr_event') as any).listDrEventLogs({ order_id: r.complete.order_id }), l => l.length >= 2)
      expect(log.map((e: any) => e.name)).toEqual(expect.arrayContaining(['Order Placed', 'Subscription Started']))
      const br = await until(async () => (await getContainer().resolve('order').listOrders({ id: r.complete.order_id }))[0].metadata.bridge, b => !!b)
      expect(br.status).toBe('dry_run'); expect(br.shop).toBe('bjfgfa-xk.myshopify.com'); expect(br.payload.order.financialStatus).toBe('PAID')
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

    it('retention alignment: save-qty-1 drops to 1 pouch/month; cadence floor is 30 days', async () => {
      const r = await buy({ purchase: 'subscription' }); const id = r.complete.subscription_id
      const cmd = (body: any, key: string) => api.post(`/store/dr/subscriptions/${id}/commands`, body, bff(r.email, { 'idempotency-key': key }))
      const so = await api.get(`/store/dr/subscriptions/${id}/save-offers?reason=too_much_product`, bff(r.email))
      expect(so.data.save_offers[0]).toEqual({ save_offer_id: 'save-qty-1', kind: 'swap_product' })
      const acc = await cmd({ type: 'accept_save_offer', save_offer_id: 'save-qty-1' }, 'q1')
      expect(acc.data.subscription.items).toEqual([{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }]); expect(acc.data.subscription.renewal_price_minor).toBe(3799)
      const r2 = await buy({ purchase: 'subscription', tier: '1x' }); const id2 = r2.complete.subscription_id
      const cmd2 = (body: any, key: string) => api.post(`/store/dr/subscriptions/${id2}/commands`, body, bff(r2.email, { 'idempotency-key': key }))
      expect((await api.get(`/store/dr/subscriptions/${id2}/save-offers?reason=taste_or_format`, bff(r2.email))).data.save_offers[0]).toEqual({ save_offer_id: 'save-swap', kind: 'swap_product' })
      await expect(cmd2({ type: 'accept_save_offer', save_offer_id: 'save-swap' }, 's0')).rejects.toMatchObject({ response: { data: { code: 'items_required' } } })
      const sw = await cmd2({ type: 'accept_save_offer', save_offer_id: 'save-swap', items: [{ sku: 'RIT-METAB-POUCH-30', qty: 1 }] }, 's1')
      expect(sw.data.subscription.items).toEqual([{ sku: 'RIT-METAB-POUCH-30', qty: 1 }])
      for (const days of [7, 29]) await expect(cmd({ type: 'change_cadence', cadence_days: days }, `c${days}`)).rejects.toMatchObject({ response: { data: { code: 'cadence_below_supply' } } })
      expect((await cmd({ type: 'change_cadence', cadence_days: 30 }, 'c30')).data.subscription.cadence_days).toBe(30)
    })

    it('seller entity is stamped on order metadata, subscription and the bridge payload', async () => {
      process.env.DR_PAYMENT_ENTITY_MANUAL_TEST = 'hk'
      try {
        const r = await buy({ purchase: 'subscription' })
        const o = (await getContainer().resolve('order').listOrders({ id: r.complete.order_id }))[0]
        expect(o.metadata.dr.seller_entity).toBe('hk')
        expect((await sub(r.complete.subscription_id)).seller_entity).toBe('hk')
        const br = await until(async () => (await getContainer().resolve('order').listOrders({ id: r.complete.order_id }))[0].metadata.bridge, b => !!b)
        expect(br.payload.order.metafields.find((m: any) => m.key === 'seller_entity').value).toBe('hk')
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
      await expect(saveFunnelVersion(c, { ...f1.data.funnel, brand: 'ritora', status: 'approved', payment: { entity: { stripe: 'pt' } } } as any)).rejects.toMatchObject({ code: 'invalid_funnel' })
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
      await expect(api.post(`/store/dr/post-purchase/${done.data.order_id}/accept`, { offer_id: 'ritora-routine', tier_id: '1x', idempotency_key: 'x' }, hdr())).rejects.toMatchObject({ response: { data: { code: 'offer_not_allowed' } } })
      // offers are versioned the same way
      const cur = (await api.get('/store/dr/offers/ritora-relax', hdr())).data.offer
      const nv = await saveOfferVersion(c, { ...cur, order_bump_offer_ids: ['ritora-metabolism', 'ritora-routine'] })
      expect(nv.version).toBe(cur.version + 1)
      expect((await api.get('/store/dr/offers/ritora-relax', hdr())).data.offer.order_bump_offer_ids).toEqual(['ritora-metabolism', 'ritora-routine'])
      await expect(saveOfferVersion(c, { ...cur, tiers: cur.tiers.map((t: any) => ({ ...t, is_default: true })) })).rejects.toMatchObject({ code: 'invalid_offer' })
    })

    it('post-purchase one-click accept charges the saved method once', async () => {
      const r = await buy({ purchase: 'subscription' })
      const body = { offer_id: 'ritora-metabolism', tier_id: '1x', idempotency_key: 'pp1' }
      const a = await api.post(`/store/dr/post-purchase/${r.complete.order_id}/accept`, body, hdr())
      expect(a.data.status).toBe('completed')
      const b = await api.post(`/store/dr/post-purchase/${r.complete.order_id}/accept`, body, hdr()); expect(b.data.order_id).toBe(a.data.order_id)
      // one-off: a plain order, no subscription, no credit against anything
      const o = (await getContainer().resolve('order').listOrders({ id: a.data.order_id }))[0]
      expect(o.metadata.dr).toMatchObject({ post_purchase: true, one_off: true, is_renewal: false, parent_order_id: r.complete.order_id }); expect(o.metadata.dr.subscription_id).toBeUndefined()
      expect(JSON.stringify(o.metadata.dr)).not.toMatch(/credit/)
      expect(await subSvc().listDrSubscriptions({ email: r.email })).toHaveLength(1)
    })
  },
})
