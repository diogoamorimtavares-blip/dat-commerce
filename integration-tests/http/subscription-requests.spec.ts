import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { seedRitora } from '../../src/lib/seed-ritora'
import { runRenewals } from '../../src/lib/subscriptions'
import { addDays } from '../../src/lib/offers'
import { applyRequest, carryRetentionDiscounts, getRequestAdmin, listRequestsAdmin, loadRetentionConfig, rejectRequest, saveRetentionConfig } from '../../src/lib/subscription-requests'

jest.setTimeout(180_000)

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    const hdr = () => ({ headers: { 'x-publishable-api-key': pk } })
    const bff = (email: string, extra: Record<string, string> = {}) => ({ headers: { 'x-publishable-api-key': pk, 'x-dr-bff-secret': 'test-bff', 'x-dr-customer-email': email, ...extra } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a' }, market: 'es', device: 'mobile' })
    const experiment = { experiment_id: 'e1', arm: 'A', page_version: 'p@1', checkout_version: 'standard@1' }

    async function subscribe(tier = '2+1') {
      const email = `sr+${randomUUID().slice(0, 8)}@example.com`
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: tier, purchase: 'subscription', market: 'es', locale: 'es-ES', attribution: attribution(), experiment }, hdr())
      const id = s.data.session_id
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, marketing_consent: false, shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', subscription_consent: { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } }, hdr())
      const c = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      return { email, subId: c.data.subscription_id as string }
    }
    const submit = (email: string, body: any, key = randomUUID()) => api.post('/store/dr/subscription-requests', body, bff(email, { 'idempotency-key': key }))
    const subRow = async (id: string) => (await (getContainer().resolve('dr_subscription') as any).listDrSubscriptions({ id }))[0]

    beforeAll(async () => { pk = (await seedRitora(getContainer())).publishable_key })

    it('store: auth + ownership, submit is NOT applied, idempotent, listed for the owner only', async () => {
      const a = await subscribe(); const before = await subRow(a.subId)
      await expect(api.get('/store/dr/subscription-requests', hdr())).rejects.toMatchObject({ response: { status: 401 } })
      await expect(submit('intruder@example.com', { subscription_id: a.subId, type: 'skip_next' })).rejects.toMatchObject({ response: { status: 404 } })
      const key = randomUUID()
      const r = await submit(a.email, { subscription_id: a.subId, type: 'change_quantity', payload: { quantity: 5 } }, key)
      expect(r.status).toBe(201); expect(r.data.request).toMatchObject({ type: 'change_quantity', status: 'pending', payload: { quantity: 5 } })
      expect(r.data.request.notes).toBeUndefined()
      const again = await submit(a.email, { subscription_id: a.subId, type: 'change_quantity', payload: { quantity: 5 } }, key)
      expect(again.data.request.id).toBe(r.data.request.id)
      const after = await subRow(a.subId)
      expect([after.items, after.renewal_price_minor, after.status]).toEqual([before.items, before.renewal_price_minor, 'active']) // never auto-applied
      await expect(submit(a.email, { subscription_id: a.subId, type: 'change_quantity', payload: { quantity: 2 } })).rejects.toMatchObject({ response: { status: 422, data: { code: 'invalid_quantity' } } })
      await expect(submit(a.email, { subscription_id: a.subId, type: 'change_quantity', payload: { quantity: 1 } })).rejects.toMatchObject({ response: { status: 409, data: { code: 'request_pending' } } })
      expect((await submit(a.email, { subscription_id: a.subId, type: 'change_quantity', payload: { quantity: 5 } })).data).toMatchObject({ duplicate: true, request: { id: r.data.request.id } })
      const list = await api.get('/store/dr/subscription-requests', bff(a.email)); expect(list.data.requests.map((x: any) => x.id)).toEqual([r.data.request.id])
      const other = await subscribe(); expect((await api.get('/store/dr/subscription-requests', bff(other.email))).data.requests).toEqual([])
    })

    it('retention: tailored alternatives per reason, picking one submits that request with reason + alternative', async () => {
      const a = await subscribe()
      const ret = (reason: string) => api.get(`/store/dr/subscription-requests/retention?subscription_id=${a.subId}&reason=${reason}`, bff(a.email))
      // owner spec §12 cancel flow (defaults): one fix per reason, reasons in the spec order
      const exp = (await ret('too_expensive')).data
      expect(exp.alternatives).toEqual([{ alternative_id: 'one_pouch', request: { type: 'change_quantity', payload: { quantity: 1 } }, renewal_price_minor: 3799 }])
      expect(exp.config).toMatchObject({ support_email: 'info@ritora.shop', pause_days_options: [30, 60, 90], price_hold_days: 365, quantity_options: [1, 3, 5],
        reason_order: ['too_much_product', 'too_expensive', 'travelling', 'not_noticed', 'try_other', 'moving', 'still_cancel'] })
      expect(exp.config.frequency_options_days).toContain(56)
      const first = async (r: string) => (await ret(r)).data.alternatives.map((x: any) => x.alternative_id)
      expect(await first('too_much_product')).toEqual(['skip_next'])
      expect(await first('travelling')).toEqual(['pause'])
      expect((await ret('not_noticed')).data.alternatives[0]).toMatchObject({ alternative_id: 'discount', discount_percent: 50, cycles: 1, guarantee_unchanged: true })
      expect((await ret('try_other')).data.alternatives[0]).toMatchObject({ alternative_id: 'swap_product', request: { payload: { product: 'metabolism' } }, renewal_price_minor: 6999 })
      expect((await ret('moving')).data.alternatives).toEqual([{ alternative_id: 'change_address', request: null, support_email: 'info@ritora.shop' }])
      expect((await ret('still_cancel')).data.alternatives[0]).toMatchObject({ alternative_id: 'pause_price_hold', request: { type: 'pause', payload: { days: 90 } }, price_hold_days: 365 })
      // the original keys keep working
      expect((await ret('not_satisfied')).data.alternatives[0]).toMatchObject({ alternative_id: 'swap_product', request: { payload: { product: 'metabolism' } } })
      await expect(ret('bored')).rejects.toMatchObject({ response: { status: 400 } })
      const d = await submit(a.email, { subscription_id: a.subId, type: 'retention_discount', reason: 'not_noticed', alternative: 'discount', payload: { discount_percent: 99 } })
      expect(d.data.request).toMatchObject({ reason: 'not_noticed', alternative: 'discount', payload: { discount_percent: 50, cycles: 1 } })
    })

    it('still cancel → pause instead: applying it pauses and keeps the renewal price (held 365 days); "cancel anyway" still records the cancel', async () => {
      const c = getContainer()
      const a = await subscribe()
      const before = await subRow(a.subId)
      const r = await submit(a.email, { subscription_id: a.subId, type: 'pause', reason: 'still_cancel', alternative: 'pause_price_hold', payload: { days: 90 } })
      const applied = await applyRequest(c, r.data.request.id, {})
      expect(applied.subscription).toMatchObject({ status: 'paused', renewal_price_minor: before.renewal_price_minor })
      expect(applied.request.result).toMatchObject({ applied: 'command', price_hold_days: 365, renewal_price_minor: before.renewal_price_minor })
      expect(Math.round((+new Date(applied.request.result.price_held_until) - Date.now()) / 86_400_000)).toBe(365)
      expect((await subRow(a.subId)).lines).toEqual(before.lines)
      const b = await subscribe()
      const cancel = await submit(b.email, { subscription_id: b.subId, type: 'cancel', reason: 'still_cancel' })
      expect(cancel.data.subscription.status).toBe('cancel_requested')
    })

    it('cancel request: recorded immediately, STOPS automatic charges at once; reject restores, apply cancels', async () => {
      const c = getContainer()
      const a = await subscribe()
      const r = await submit(a.email, { subscription_id: a.subId, type: 'cancel', reason: 'temporary', comment: 'De viaje' })
      expect(r.data.subscription.status).toBe('cancel_requested'); expect(r.data.request.status).toBe('pending')
      // the renewal job never charges it, even when overdue
      const rep = await runRenewals(c, addDays(new Date(), 40))
      expect(rep.charged).not.toContain(a.subId); expect(rep.failed).not.toContain(a.subId); expect(rep.reminded).not.toContain(a.subId)
      expect((await subRow(a.subId)).renewal_index).toBe(0)
      // no further requests while the cancellation is reviewed
      await expect(submit(a.email, { subscription_id: a.subId, type: 'skip_next' })).rejects.toMatchObject({ response: { status: 409, data: { code: 'cancellation_pending' } } })
      // team rejects (customer changed their mind): previous status restored
      const rej = await rejectRequest(c, r.data.request.id, { notes: 'customer called back', customer_note: 'Tu suscripción sigue activa.' })
      expect(rej.subscription.status).toBe('active'); expect(rej.request).toMatchObject({ status: 'rejected', notes: 'customer called back' })
      // second cancel → apply
      const r2 = await submit(a.email, { subscription_id: a.subId, type: 'cancel', reason: 'not_satisfied' })
      const ap = await applyRequest(c, r2.data.request.id, { notes: 'no open order', actor: 'user_1' })
      expect(ap.subscription).toMatchObject({ status: 'cancelled', cancel_reason: 'no_results', next_charge_at: null })
      expect(ap.request).toMatchObject({ status: 'completed', resolved_by: 'user_1' })
      await expect(applyRequest(c, r2.data.request.id, {})).rejects.toMatchObject({ code: 'request_resolved' })
      const mine = (await api.get('/store/dr/subscription-requests', bff(a.email))).data.requests
      expect(mine.find((x: any) => x.id === r.data.request.id)).toMatchObject({ status: 'rejected', customer_note: 'Tu suscripción sigue activa.' })
    })

    it('admin apply: supported types change the subscription; manual types need confirmation; list/filter; config edits', async () => {
      const c = getContainer()
      const a = await subscribe()
      const ids: Record<string, string> = {}
      for (const [type, payload] of [['skip_next', {}], ['change_frequency', { cadence_days: 42 }], ['swap_product', { product: 'metabolism' }], ['add_shipping_protection', {}]] as const) {
        ids[type] = (await submit(a.email, { subscription_id: a.subId, type, payload })).data.request.id
      }
      const before = await subRow(a.subId)
      const skip = await applyRequest(c, ids.skip_next, {})
      expect(+new Date(skip.subscription.next_charge_at)).toBeGreaterThan(+new Date(before.next_charge_at))
      expect((await applyRequest(c, ids.change_frequency, {})).subscription.cadence_days).toBe(42)
      const sw = await applyRequest(c, ids.swap_product, {})
      // v7 complementary pack: swapping 2 Vesper + 1 Baseline keeps the composition → 2 Baseline + 1 Vesper, same price
      expect(sw.subscription.items).toEqual([{ sku: 'RIT-METAB-POUCH-30-F2', qty: 2 }, { sku: 'RIT-RELAX-POUCH-30-F2', qty: 1 }]); expect(sw.subscription.renewal_price_minor).toBe(6999)
      expect(sw.subscription).toMatchObject({ offer_id: 'ritora-metabolism', offer_version: 7, tier_id: '2+1' })
      await expect(applyRequest(c, ids.add_shipping_protection, {})).rejects.toMatchObject({ code: 'manual_change_required' })
      expect((await applyRequest(c, ids.add_shipping_protection, { confirm_manual: true, notes: 'added in ops' })).request.result).toEqual({ applied: 'manual' })
      const pending = await submit(a.email, { subscription_id: a.subId, type: 'pause', payload: { days: 30 } })
      const l = await listRequestsAdmin(c, { status: 'pending', email: a.email })
      expect(l.requests.map((x: any) => x.id)).toEqual([pending.data.request.id]); expect(l.count).toBe(1)
      expect((await listRequestsAdmin(c, { type: 'skip_next,change_frequency', subscription_id: a.subId })).count).toBe(2)
      expect((await getRequestAdmin(c, pending.data.request.id)).subscription.id).toBe(a.subId)
      // admin routes are not public
      await expect(api.get('/admin/dr/subscription-requests')).rejects.toMatchObject({ response: { status: 401 } })
      await expect(api.post(`/admin/dr/subscription-requests/${pending.data.request.id}/apply`, {})).rejects.toMatchObject({ response: { status: 401 } })
      await expect(api.post('/admin/dr/retention-config', {})).rejects.toMatchObject({ response: { status: 401 } })
      // configurable retention offers
      const v0 = (await loadRetentionConfig(c)).version
      await expect(saveRetentionConfig(c, { discount: { enabled: true, percent: 90, cycles: 1 } })).rejects.toMatchObject({ code: 'invalid_retention_config' })
      const saved = await saveRetentionConfig(c, { discount: { enabled: true, percent: 20, cycles: 2 }, reasons: { temporary: ['pause', 'delay_next'] } as any }, 'user_1')
      expect(saved).toMatchObject({ version: v0 + 1, discount: { percent: 20, cycles: 2 } })
      const b = await subscribe()
      const ret = (await api.get(`/store/dr/subscription-requests/retention?subscription_id=${b.subId}&reason=temporary`, bff(b.email))).data
      expect(ret.alternatives.map((x: any) => x.alternative_id)).toEqual(['pause', 'delay_next'])
      // multi-cycle discount: applied for the next renewal, re-armed after it
      const disc = await submit(b.email, { subscription_id: b.subId, type: 'retention_discount', reason: 'not_noticed', alternative: 'discount' })
      expect((await applyRequest(c, disc.data.request.id, {})).subscription.next_discount_percent).toBe(20)
      expect(await carryRetentionDiscounts(c)).not.toContain(b.subId) // not consumed yet
      const rep = await runRenewals(c, addDays(new Date(), 31)); expect(rep.charged).toContain(b.subId)
      const ro = (await c.resolve('order').listOrders({ id: rep.orders[rep.charged.indexOf(b.subId)] }))[0]
      expect(ro.metadata.dr.total_minor).toBe(Math.round(6999 * 0.8))
      expect((await subRow(b.subId)).next_discount_percent).toBeNull()
      expect(await carryRetentionDiscounts(c)).toContain(b.subId)
      expect((await subRow(b.subId)).next_discount_percent).toBe(20)
      expect(await carryRetentionDiscounts(c)).not.toContain(b.subId) // idempotent; cycles used up
      await saveRetentionConfig(c, { discount: { enabled: true, percent: 50, cycles: 1 }, reasons: { temporary: ['pause'] } as any })
    })
  },
})
