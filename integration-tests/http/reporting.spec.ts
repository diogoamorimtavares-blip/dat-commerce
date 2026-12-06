import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { capturePaymentWorkflow, refundPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { seedRitora } from '../../src/lib/seed-ritora'
import { runRenewals } from '../../src/lib/subscriptions'
import { addDays } from '../../src/lib/offers'
import { saveFunnelVersion } from '../../src/lib/funnels'
import { emitLifecycle } from '../../src/lib/events'
import { createReportingKey, revokeReportingKey } from '../../src/lib/reporting/keys'

jest.setTimeout(240_000)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 25_000): Promise<T> {
  const end = Date.now() + ms; let v = await fn()
  while (!ok(v) && Date.now() < end) { await wait(200); v = await fn() }
  return v
}
const sum = (rows: any[], k: string) => rows.reduce((n, r) => n + (r[k] ?? 0), 0)

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    let key = ''
    let piiKey = ''
    const hdr = () => ({ headers: { 'x-publishable-api-key': pk } })
    const auth = (k = key) => ({ headers: { authorization: `Bearer ${k}` } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const experiment = { experiment_id: 'e1', arm: 'C_dr_pdp__dr_checkout', page_version: 'p@1', checkout_version: 'dr-onepage@1' }
    const attribution = () => ({
      attribution_id: randomUUID(), market: 'es', device: 'mobile', ad_id: 'ad_123', adset_id: 'as_1', campaign_id: 'cp_1', creative_id: 'RIT-RLX-ES-01',
      first_touch: { at: new Date().toISOString(), landing_path: '/relax', utm_source: 'facebook', utm_campaign: 'launch' },
      last_touch: { at: new Date().toISOString(), landing_path: '/relax', utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'launch', utm_content: 'RIT-RLX-ES-01', fbc: 'fb.1.x', fbp: 'fb.1.y', fbclid: 'abc' },
    })
    async function buy(o: { offer?: string; tier?: string; purchase: 'subscription' | 'one_time'; vault?: string; email?: string; funnel?: string; testToken?: string }) {
      const email = o.email ?? `r+${randomUUID().slice(0, 8)}@example.com`
      const h = o.testToken ? { headers: { 'x-publishable-api-key': pk, 'x-dr-test-token': o.testToken } } : hdr()
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: o.offer ?? 'ritora-relax', tier_id: o.tier ?? '2+1', purchase: o.purchase, market: 'es', locale: 'es-ES', attribution: attribution(), experiment, ...(o.funnel ? { funnel_id: o.funnel } : {}) }, h)
      const id = s.data.session_id
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', test_vault: o.vault, subscription_consent: o.purchase === 'subscription' ? { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } : undefined }, hdr())
      const c = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      expect(c.data.status).toBe('completed')
      return { email, session_id: id, ...c.data }
    }
    const today = () => new Date().toISOString().slice(0, 10)
    const range = () => `start_date=${addDays(new Date(), -2).toISOString().slice(0, 10)}&end_date=${addDays(new Date(), 2).toISOString().slice(0, 10)}`

    const ids: Record<string, string> = {}
    beforeAll(async () => {
      const c = getContainer()
      pk = (await seedRitora(c)).publishable_key
      key = (await createReportingKey(c, { name: 'reportslayer-test' })).key
      piiKey = (await createReportingKey(c, { name: 'pii-test', scopes: ['pii'] })).key
      await saveFunnelVersion(c, { funnel_id: 'rep-funnel', status: 'approved', brand: 'ritora', offer_ids: ['ritora-relax', 'ritora-metabolism'], default_offer_id: 'ritora-relax', checkout_variant: 'mobile_dr@1', order_bump_offer_ids: [], post_purchase_offer_ids: ['ritora-metabolism'] } as any)
      // 1) subscription first order through the funnel + a one-click upsell + one renewal
      const sub = await buy({ purchase: 'subscription', funnel: 'rep-funnel', email: 'sub@example.com' })
      ids.subOrder = sub.order_id; ids.sub = sub.subscription_id
      const step = (await api.get(`/store/dr/post-purchase/${sub.order_id}/offers`, hdr())).data.steps[0] // the tier the page shows
      const up = await api.post(`/store/dr/post-purchase/${sub.order_id}/accept`, { offer_id: step.offer_id, tier_id: step.tier_id, idempotency_key: 'up1', session_token: sub.session_id }, { headers: { ...hdr().headers, 'x-dr-bff-secret': 'test-bff' } })
      expect(up.data.status).toBe('completed'); ids.upsell = up.data.order_id
      const rep = await runRenewals(c, addDays(new Date(), 31)); ids.renewal = rep.orders[rep.charged.indexOf(ids.sub)]
      expect(ids.renewal).toBeTruthy()
      // 2) one-time order, partially refunded through the Medusa payment module
      const one = await buy({ purchase: 'one_time', email: 'one@example.com' }); ids.oneTime = one.order_id
      const { data } = await c.resolve('query').graph({ entity: 'order', fields: ['payment_collections.payments.id'], filters: { id: one.order_id } })
      const paymentId = data[0].payment_collections[0].payments[0].id
      await capturePaymentWorkflow(c).run({ input: { payment_id: paymentId } }).catch(() => null)
      await refundPaymentWorkflow(c).run({ input: { payment_id: paymentId, amount: 10, created_by: 'test' } as any })
      // 3) the renewal refunded off-session (no Medusa payment) → 'Order Refunded' lifecycle event
      await emitLifecycle(c, { name: 'Order Refunded', market: 'es', locale: 'es-ES', customer: { id: '', email: 'sub@example.com', marketing_consent: false }, order_id: ids.renewal, value_minor: 1000, currency: 'EUR' } as any)
      // 4) a dunning failure
      const bad = await buy({ purchase: 'subscription', vault: 'decline' }); ids.badSub = bad.subscription_id
      await runRenewals(c, addDays(new Date(), 31))
      // 5) a test order (excluded by default)
      process.env.DR_TEST_TOKEN = 'tok-rep'
      const t = await buy({ purchase: 'one_time', testToken: 'tok-rep' }); ids.test = t.order_id
      await until(() => (c.resolve('dr_event') as any).listDrEventLogs({ name: 'Order Refunded' }), (l: any[]) => l.length > 0)
      await until(() => (c.resolve('dr_event') as any).listDrEventLogs({ name: 'Payment Failed' }), (l: any[]) => l.length > 0)
    })

    it('auth: no key / bad key / revoked key → 401; pii without scope → 403; every call audited', async () => {
      const c = getContainer()
      expect((await api.get('/reporting/v1')).data.endpoints).toContain('/reporting/v1/orders')
      await expect(api.get('/reporting/v1/orders')).rejects.toMatchObject({ response: { status: 401, data: { code: 'unauthorized' } } })
      await expect(api.get('/reporting/v1/orders', auth('dcr_000000000000_' + 'a'.repeat(43)))).rejects.toMatchObject({ response: { status: 401 } })
      await expect(api.get('/reporting/v1/orders?pii=1', auth())).rejects.toMatchObject({ response: { status: 403, data: { code: 'pii_scope_required' } } })
      const tmp = await createReportingKey(c, { name: 'tmp' }); await revokeReportingKey(c, tmp.key_prefix)
      await expect(api.get('/reporting/v1/orders', auth(tmp.key))).rejects.toMatchObject({ response: { status: 401, data: { code: 'key_revoked' } } })
      const ok = await api.get('/reporting/v1/orders', { headers: { 'x-api-key': key } }); expect(ok.status).toBe(200)
      const logs = await (c.resolve('dr_reporting') as any).listDrReportingAccessLogs({})
      expect(logs.filter((l: any) => l.status === 401).length).toBeGreaterThanOrEqual(3)
      expect(logs.some((l: any) => l.status === 403 && l.error_code === 'pii_scope_required')).toBe(true)
      expect(logs.some((l: any) => l.status === 200 && l.endpoint === 'orders' && l.rows > 0 && l.key_prefix)).toBe(true)
      expect(JSON.stringify(logs)).not.toContain(key.slice(17)) // never the secret
      const pii = await api.get(`/reporting/v1/orders?pii=1&${range()}`, auth(piiKey)); expect(pii.data.data.find((r: any) => r.order_id === ids.oneTime).email).toBe('one@example.com')
    })

    it('orders: renewal + upsell are their own rows; test orders excluded unless include_test=1; gross reconciles with charges', async () => {
      const r = await api.get(`/reporting/v1/orders?${range()}`, auth())
      const rows = r.data.data; const by = (id: string) => rows.find((x: any) => x.order_id === id)
      expect(r.data.meta).toMatchObject({ currency: 'EUR', include_test: false })
      expect(by(ids.test)).toBeUndefined()
      expect(by(ids.subOrder)).toMatchObject({ is_renewal: false, is_post_purchase: false, purchase_type: 'subscription', funnel_id: 'rep-funnel', checkout_variant: 'dr-onepage@1', is_new_customer: true, utm_source: 'facebook', utm_content: 'RIT-RLX-ES-01', ad_id: 'ad_123', has_fbc: true, fbclid: 'abc', provider: 'manual_test', gross_minor: 4999 })
      expect(by(ids.upsell)).toMatchObject({ is_post_purchase: true, parent_order_id: ids.subOrder, purchase_type: 'one_time', is_new_customer: false })
      expect(by(ids.renewal)).toMatchObject({ is_renewal: true, renewal_index: 1, subscription_id: ids.sub, is_new_customer: false, gross_minor: 6999, refunded_minor: 1000, net_minor: 5999 })
      expect(by(ids.oneTime)).toMatchObject({ purchase_type: 'one_time', refunded_minor: 1000, gross_minor: 7499 })
      expect(new Set(rows.map((x: any) => x.order_id)).size).toBe(rows.length) // no duplicate rows
      for (const x of rows) { expect(x.email_sha256).toMatch(/^[0-9a-f]{64}$/); expect(x).not.toHaveProperty('email'); expect(Object.keys(x).length).toBeLessThanOrEqual(60) }
      // gross == what the providers charged: Medusa payments for checkout orders + the off-session charges (renewal, upsell)
      const c = getContainer()
      const { data } = await c.resolve('query').graph({ entity: 'order', fields: ['id', 'metadata', 'payment_collections.payments.amount'], filters: { id: rows.map((x: any) => x.order_id) } })
      const charged = data.reduce((n: number, o: any) => n + (o.payment_collections?.[0]?.payments?.length ? Math.round(o.payment_collections[0].payments.reduce((a: number, p: any) => a + Number(p.amount), 0) * 100) : o.metadata.dr.total_minor), 0)
      expect(sum(rows, 'gross_minor')).toBe(charged)
      const withTest = (await api.get(`/reporting/v1/orders?${range()}&include_test=1`, auth())).data.data
      expect(withTest.find((x: any) => x.order_id === ids.test)).toMatchObject({ is_test: true })
    })

    it('pagination: cursor walk == page walk == full list; envelope=0 and csv', async () => {
      const full = (await api.get(`/reporting/v1/orders?${range()}`, auth())).data.data.map((x: any) => x.order_id)
      const seen: string[] = []; let cursor = ''
      for (let i = 0; i < 50; i++) {
        const r = await api.get(`/reporting/v1/orders?${range()}&limit=2${cursor ? `&cursor=${cursor}` : ''}`, auth())
        seen.push(...r.data.data.map((x: any) => x.order_id))
        if (!r.data.pagination.has_more) break
        expect(r.headers['link']).toContain('rel="next"'); cursor = r.data.pagination.next_cursor
      }
      expect(seen).toEqual(full)
      const pages: string[] = []
      for (let p = 1; p < 50; p++) { const r = await api.get(`/reporting/v1/orders?${range()}&limit=3&page=${p}`, auth()); pages.push(...r.data.data.map((x: any) => x.order_id)); if (!r.data.pagination.has_more) break }
      expect(pages).toEqual(full)
      const bare = await api.get(`/reporting/v1/orders?${range()}&limit=1&envelope=0`, auth())
      expect(Array.isArray(bare.data)).toBe(true); expect(bare.headers['x-has-more']).toBe('true'); expect(bare.headers['x-next-cursor']).toBeTruthy()
      const csv = await api.get(`/reporting/v1/orders?${range()}&format=csv`, auth())
      expect(csv.headers['content-type']).toContain('text/csv'); expect(String(csv.data).split('\n')[0]).toContain('order_id,display_id,created_at')
    })

    it('daily_summary / refunds / customers reconcile with orders', async () => {
      const orders = (await api.get(`/reporting/v1/orders?${range()}`, auth())).data.data
      const refunds = (await api.get(`/reporting/v1/refunds?${range()}`, auth())).data.data
      const daily = (await api.get(`/reporting/v1/daily_summary?${range()}`, auth())).data.data
      const customers = (await api.get(`/reporting/v1/customers?${range()}`, auth())).data.data
      expect(refunds.map((r: any) => r.source).sort()).toEqual(['event', 'payment'])
      expect(sum(refunds, 'amount_minor')).toBe(2000)
      expect(sum(daily, 'gross_minor')).toBe(sum(orders, 'gross_minor'))
      expect(sum(daily, 'refunds_minor')).toBe(sum(refunds, 'amount_minor'))
      expect(sum(daily, 'net_minor')).toBe(sum(orders, 'gross_minor') - sum(refunds, 'amount_minor'))
      expect(sum(daily, 'orders')).toBe(orders.length)
      expect(sum(daily, 'renewals')).toBe(orders.filter((o: any) => o.is_renewal).length)
      expect(sum(daily, 'upsell_orders')).toBe(1)
      expect(sum(daily, 'new_customers')).toBe(orders.filter((o: any) => o.is_new_customer).length)
      expect(daily.every((d: any) => d.placeholder_cost_orders === d.orders)).toBe(true)
      expect(sum(customers, 'ltv_minor')).toBe(sum(orders, 'net_minor'))
      const c1 = customers.find((x: any) => x.first_order_id === ids.subOrder)
      expect(c1).toMatchObject({ orders_count: 3, renewals_count: 1, upsell_orders: 1, has_active_subscription: true, first_funnel_id: 'rep-funnel', first_utm_campaign: 'launch' })
    })

    it('subscriptions, renewals + dunning, upsells, costs', async () => {
      const subs = (await api.get(`/reporting/v1/subscriptions?${range()}`, auth())).data.data
      const s = subs.find((x: any) => x.subscription_id === ids.sub)
      expect(s).toMatchObject({ status: 'active', renewals_count: 1, orders_count: 2, total_paid_minor: 4999 + 6999, refunded_minor: 1000, cadence_days: 28, quantity: 3, plan: expect.stringMatching(/^ritora-relax@\d+:2\+1$/), funnel_id: 'rep-funnel' })
      expect(subs.find((x: any) => x.subscription_id === ids.badSub)).toMatchObject({ status: 'past_due', failed_attempts: 1, is_past_due: true })
      const ren = (await api.get(`/reporting/v1/renewals?start_date=${today()}&end_date=${addDays(new Date(), 40).toISOString().slice(0, 10)}`, auth())).data.data
      expect(ren.find((r: any) => r.subscription_id === ids.sub && r.outcome === 'succeeded')).toMatchObject({ renewal_index: 1, order_id: ids.renewal, amount_minor: 6999 })
      expect(ren.find((r: any) => r.subscription_id === ids.badSub)).toMatchObject({ outcome: 'failed', attempt: 1, failure_code: 'card_declined', is_dunning: true })
      const dun = (await api.get(`/reporting/v1/dunning?start_date=${today()}&end_date=${addDays(new Date(), 40).toISOString().slice(0, 10)}`, auth())).data.data
      expect(dun.every((r: any) => r.outcome !== 'succeeded')).toBe(true); expect(dun.length).toBeGreaterThan(0)
      const ups = (await api.get(`/reporting/v1/upsells?${range()}`, auth())).data.data
      expect(ups.find((u: any) => u.parent_order_id === ids.subOrder)).toMatchObject({ offered: true, status: 'accepted', accepted_order_ids: ids.upsell, accepted_gross_minor: expect.any(Number), offered_offer_ids: 'ritora-metabolism' })
      expect(ups.find((u: any) => u.parent_order_id === ids.upsell)).toBeUndefined() // upsell orders are not parents
      const costs = await api.get(`/reporting/v1/costs?${range()}`, auth())
      // Ritora is seeded with the SOURCED table: COGS owner-stated (confirmed), the rest estimates with provenance
      expect(costs.data.meta.cost_configs[0]).toMatchObject({ brand: 'ritora', version: 1, placeholder: true, source: expect.stringContaining('Sourced'), estimate_items: expect.arrayContaining(['packaging_per_order:default']) })
      const cr = costs.data.data.find((r: any) => r.order_id === ids.subOrder)
      expect(cr).toMatchObject({ cogs_minor: 600, cost_placeholder: true, cost_version: 1, payment_fee_source: 'provider', cost_all_confirmed: false, discount_code: null })
      // the payments ledger recorded the (manual_test) charge with its fee → provider fee, so the PSP fee is not an estimate
      expect(cr.cost_estimate_items).toContain('shipping_cost_by_units:default')
      expect(cr.cost_estimate_items).not.toContain('payment_fee')
      // the order sold Formula 2 pouches: their COGS is an estimate until Finance states the F2 cost (F1 stays owner-confirmed)
      expect(cr.cost_estimate_items).toContain('cogs_per_unit:RIT-RELAX-POUCH-30-F2')
      expect(cr.cost_estimate_items).not.toContain('cogs_per_unit:*default')
      const cfg = (await api.get('/reporting/v1/costs/config', auth())).data.data
      expect(cfg.find((r: any) => r.component === 'cogs_per_unit' && r.key === 'RIT-RELAX-POUCH-30')).toMatchObject({ value_minor: 200, placeholder: true, item_status: 'confirmed', is_estimate: false, item_basis: 'owner_stated', item_as_of: '2026-12-05' })
      expect(cfg.find((r: any) => r.component === 'payment_fee' && r.key === 'stripe')).toMatchObject({ pct: 0.015, value_minor: 25, item_status: 'estimate', item_basis: 'published_rate', item_url: 'https://stripe.com/ie/pricing' })
      expect(cfg.filter((r: any) => r.component === 'shipping_cost_by_units').every((r: any) => r.is_estimate)).toBe(true)
    })

    it('funnel_daily: sessions → steps → orders, post-purchase and subscriptions; test sessions excluded', async () => {
      // one session abandoned after the address, one after payment info
      const a = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'one_time', market: 'es', locale: 'es-ES', attribution: attribution(), experiment }, hdr())
      await api.patch(`/store/dr/checkout/sessions/${a.data.session_id}`, { email: 'abandon@example.com', shipping_address: addr }, hdr())
      const b = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '2+1', purchase: 'one_time', market: 'es', locale: 'es-ES', attribution: attribution(), experiment }, hdr())
      await api.patch(`/store/dr/checkout/sessions/${b.data.session_id}`, { email: 'pay@example.com', shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${b.data.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'p', express: true }, hdr())
      const r = await api.get(`/reporting/v1/funnel_daily?${range()}`, auth())
      expect(r.status).toBe(200)
      const rows = r.data.data
      const orders = (await api.get(`/reporting/v1/orders?${range()}`, auth())).data.data
      const acq = orders.filter((o: any) => !o.is_renewal && !o.is_post_purchase)
      expect(sum(rows, 'sessions')).toBe(acq.length + 2) // every acquisition order came from a session, + 2 abandoned; test session excluded
      expect(sum(rows, 'orders')).toBe(acq.length)
      expect(sum(rows, 'order_value_minor')).toBe(sum(acq, 'gross_minor'))
      expect(sum(rows, 'shipping_submitted')).toBe(acq.length + 2)
      expect(sum(rows, 'payment_info_submitted')).toBe(acq.length + 1)
      expect(sum(rows, 'submit_attempted')).toBe(acq.length)
      expect(sum(rows, 'subscriptions_started')).toBe(acq.filter((o: any) => o.purchase_type === 'subscription').length)
      expect(sum(rows, 'pp_accepted')).toBe(1)
      const f = rows.find((x: any) => x.funnel_id === 'rep-funnel')
      expect(f).toMatchObject({ checkout_type: 'funnel', checkout_variant: 'dr-onepage@1', purchase_mode: 'subscription', utm_source: 'facebook', utm_campaign: 'launch', orders: 1, pp_offered: 1, pp_accepted: 1, pp_take_rate: 1, subscriptions_started: 1 })
      expect(rows.find((x: any) => x.checkout_type === 'express')).toMatchObject({ sessions: 1, payment_info_submitted: 1, orders: 0, conversion_rate: 0 })
      for (const x of rows) expect(Object.keys(x).length).toBeLessThanOrEqual(60)
      const withTest = (await api.get(`/reporting/v1/funnel_daily?${range()}&include_test=1`, auth())).data.data
      expect(sum(withTest, 'sessions')).toBe(sum(rows, 'sessions') + 1)
      // step events are warehouse rows only (never on the lifecycle bus)
      const evs = await (getContainer().resolve('dr_event') as any).listDrEventLogs({ name: ['Checkout Submitted', 'Checkout Payment Info', 'Checkout Shipping Submitted'] })
      expect(evs.length).toBeGreaterThan(0)
      expect((await api.get('/reporting/v1')).data).toMatchObject({ base_url: 'https://medusa.datops.dev/reporting/v1', endpoints: expect.arrayContaining(['/reporting/v1/funnel_daily']) })
    })

    it('scripts/reporting-smoke.sh passes against the running API and never prints the key', async () => {
      const smokeKey = (await createReportingKey(getContainer(), { name: 'smoke' })).key
      const base = String((api as any).defaults?.baseURL ?? '').replace(/\/$/, '')
      expect(base).toMatch(/^http/)
      // async spawn: the API runs in THIS process, so a blocking spawnSync would starve it
      const r = await new Promise<{ status: number | null; out: string }>(resolve => {
        const ch = spawn('bash', ['scripts/reporting-smoke.sh'], { env: { ...process.env, DCR_KEY: smokeKey, BASE: base, START: addDays(new Date(), -2).toISOString().slice(0, 10), END: addDays(new Date(), 2).toISOString().slice(0, 10) } })
        let out = ''
        ch.stdout.on('data', d => { out += d }); ch.stderr.on('data', d => { out += d })
        ch.on('close', status => resolve({ status, out }))
      })
      const out = r.out
      if (r.status !== 0) console.log(out)
      expect(r.status).toBe(0)
      expect(out).toMatch(/13 passed, 0 failed/)
      expect(out).not.toContain(smokeKey.slice(4))
    })

    it('rate limiting per key → 429 with Retry-After', async () => {
      const k = (await createReportingKey(getContainer(), { name: 'slow', rate_limit_per_minute: 2 })).key
      await api.get('/reporting/v1/costs/config', auth(k)); await api.get('/reporting/v1/costs/config', auth(k))
      await expect(api.get('/reporting/v1/costs/config', auth(k))).rejects.toMatchObject({ response: { status: 429, headers: expect.objectContaining({ 'retry-after': expect.any(String) }) } })
    })
  },
})
