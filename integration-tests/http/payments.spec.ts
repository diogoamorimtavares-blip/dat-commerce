import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { createApiKeysWorkflow } from '@medusajs/medusa/core-flows'
import { randomUUID } from 'node:crypto'
import Stripe from 'stripe'
import { seedRitora } from '../../src/lib/seed-ritora'
import { runRenewals } from '../../src/lib/subscriptions'
import { addDays } from '../../src/lib/offers'
import { authenticateManualTestIntent } from '../../src/lib/payments/gateway'
import { refundOrder } from '../../src/lib/payments/refunds'
import { recordLedger } from '../../src/lib/payments/ledger'
import { reconciliationReport } from '../../src/lib/payments/reconciliation'
import drPaymentWebhookHandler from '../../src/subscribers/dr-payment-webhook'

/** Payments stream: first payment, renewal, renewal SCA failure + recovery, refunds (admin API + Medusa payment), webhook idempotency, reconciliation. Mocked providers (manual_test + signed Stripe payloads). */
jest.setTimeout(180_000)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 25_000): Promise<T> {
  const end = Date.now() + ms; let v = await fn()
  while (!ok(v) && Date.now() < end) { await wait(200); v = await fn() }
  return v
}

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let pk = ''
    let adminAuth: any = {}
    const hdr = () => ({ headers: { 'x-publishable-api-key': pk } })
    const bff = (email: string) => ({ headers: { 'x-publishable-api-key': pk, 'x-dr-bff-secret': 'test-bff', 'x-dr-customer-email': email } })
    const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
    const attribution = () => ({ attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/a' }, last_touch: { at: new Date().toISOString(), landing_path: '/a' }, market: 'es', device: 'mobile' })
    const experiment = { experiment_id: 'e1', arm: 'A', page_version: 'p@1', checkout_version: 'standard@1' }
    async function buy(o: { purchase: 'subscription' | 'one_time'; vault?: string }) {
      const email = `pay+${randomUUID().slice(0, 8)}@example.com`
      const s = await api.post('/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: '2+1', purchase: o.purchase, market: 'es', locale: 'es-ES', attribution: attribution(), experiment }, hdr())
      const id = s.data.session_id
      await api.patch(`/store/dr/checkout/sessions/${id}`, { email, shipping_address: addr }, hdr())
      await api.post(`/store/dr/checkout/sessions/${id}/payment`, { provider: 'manual_test', idempotency_key: 'p', test_vault: o.vault, subscription_consent: o.purchase === 'subscription' ? { accepted: true, text_key: 'k', shown_at: new Date().toISOString() } : undefined }, hdr())
      const c = await api.post(`/store/dr/checkout/sessions/${id}/complete`, { idempotency_key: 'c' }, hdr())
      expect(c.data.status).toBe('completed')
      return { email, order_id: c.data.order_id as string, subscription_id: c.data.subscription_id as string }
    }
    const C = () => getContainer()
    const ledger = (f: any) => (C().resolve('dr_event') as any).listDrPaymentLedgers(f)
    const events = (f: any) => (C().resolve('dr_event') as any).listDrEventLogs(f)
    const sub = async (id: string) => (await (C().resolve('dr_subscription') as any).listDrSubscriptions({ id }))[0]
    const order = async (id: string) => (await C().resolve('order').listOrders({ id }))[0]

    beforeAll(async () => {
      pk = (await seedRitora(C())).publishable_key
      const { result } = await createApiKeysWorkflow(C()).run({ input: { api_keys: [{ title: 'payments-it', type: 'secret', created_by: 'test' }] } })
      adminAuth = { headers: { Authorization: `Basic ${Buffer.from(`${(result[0] as any).token}:`).toString('base64')}` } }
    })

    it('first payment + renewal land in the ledger once; reconciliation mirrors onto the order', async () => {
      const r = await buy({ purchase: 'subscription' })
      const [ch] = await ledger({ order_id: r.order_id })
      expect(ch).toMatchObject({ kind: 'charge', provider: 'manual_test', amount_minor: 4999, fee_minor: 0, net_minor: 4999, subscription_id: r.subscription_id })
      expect((await order(r.order_id)).metadata.dr.reconciliation).toMatchObject({ gross_minor: 4999, refunded_minor: 0 })
      const rep = await runRenewals(C(), addDays(new Date(), 31))
      const renewalOrder = rep.orders[rep.charged.indexOf(r.subscription_id)]
      expect(await ledger({ order_id: renewalOrder })).toEqual([expect.objectContaining({ kind: 'charge', amount_minor: 6999, subscription_id: r.subscription_id, provider_payment_id: expect.stringMatching(/^test_ch_renewal:/) })])
    })

    it('renewal SCA failure: past_due + Payment Action Required (email hook) → customer authenticates → renewal completes once', async () => {
      const r = await buy({ purchase: 'subscription', vault: 'sca' })
      const t = addDays(new Date(), 31)
      const rep = await runRenewals(C(), t)
      expect(rep.failed).toContain(r.subscription_id)
      let s = await sub(r.subscription_id)
      expect(s).toMatchObject({ status: 'past_due', failed_attempts: 1, payment_action: { provider: 'manual_test', amount_minor: 6999, renewal_index: 1 } })
      const ev = await until(() => events({ subscription_id: r.subscription_id }), l => l.some((e: any) => e.name === 'Payment Action Required'))
      const par = ev.find((e: any) => e.name === 'Payment Action Required')
      expect(par.payload).toMatchObject({ action_url: `https://ritora.shop/es/account/?payment_action=${r.subscription_id}`, value_minor: 6999, failure: { code: 'authentication_required' } })
      expect(ev.some((e: any) => e.name === 'Payment Failed')).toBe(true)
      // the storefront fetches the client secret, confirms in Stripe.js, then completes
      const pa = await api.get(`/store/dr/subscriptions/${r.subscription_id}/payment-action`, bff(r.email))
      expect(pa.data).toMatchObject({ provider: 'manual_test', client_secret: expect.stringContaining('_secret_'), amount_minor: 6999, renewal_index: 1 })
      await expect(api.get(`/store/dr/subscriptions/${r.subscription_id}/payment-action`, bff('someone@else.com'))).rejects.toMatchObject({ response: { status: 404 } })
      const early = await api.post(`/store/dr/subscriptions/${r.subscription_id}/payment-action/complete`, {}, bff(r.email))
      expect(early.data.status).toBe('requires_action')
      authenticateManualTestIntent(s.payment_action.intent_id)
      const done = await api.post(`/store/dr/subscriptions/${r.subscription_id}/payment-action/complete`, {}, bff(r.email))
      expect(done.data).toMatchObject({ status: 'completed', order_id: expect.stringMatching(/^order_/) })
      const again = await api.post(`/store/dr/subscriptions/${r.subscription_id}/payment-action/complete`, {}, bff(r.email))
      expect(again.data.status).toBe('completed'); expect(again.data.order_id).toBeUndefined() // no second order
      s = await sub(r.subscription_id)
      expect(s).toMatchObject({ status: 'active', renewal_index: 1, failed_attempts: 0, payment_action: null })
      const ro = await order(done.data.order_id)
      expect(ro.metadata.dr).toMatchObject({ is_renewal: true, renewal_index: 1, subscription_id: r.subscription_id, total_minor: 6999 })
      expect(await ledger({ order_id: done.data.order_id })).toHaveLength(1)
      const ev2 = await until(() => events({ subscription_id: r.subscription_id }), l => l.some((e: any) => e.name === 'Payment Recovered'))
      expect(ev2.filter((e: any) => e.name === 'Renewal Succeeded')).toHaveLength(1)
    })

    it('renewal SCA: a dunning retry after the customer authenticated uses that payment (no second charge)', async () => {
      const r = await buy({ purchase: 'subscription', vault: 'sca' })
      await runRenewals(C(), addDays(new Date(), 31))
      const s = await sub(r.subscription_id)
      authenticateManualTestIntent(s.payment_action.intent_id)
      const rep = await runRenewals(C(), addDays(new Date(), 32.1))
      expect(rep.charged).toContain(r.subscription_id)
      const after = await sub(r.subscription_id)
      expect(after).toMatchObject({ status: 'active', renewal_index: 1, payment_action: null })
      const rows = await ledger({ subscription_id: r.subscription_id, kind: 'charge' })
      expect(rows.filter((x: any) => x.provider_payment_id === s.payment_action.intent_id)).toHaveLength(1)
    })

    it('refunds: partial then full through the admin API (Medusa payment for first orders, gateway for renewals); Refund Issued once each', async () => {
      const r = await buy({ purchase: 'one_time' })
      await expect(api.post(`/admin/dr/orders/${r.order_id}/refunds`, { amount_minor: 100 })).rejects.toMatchObject({ response: { status: 401 } })
      const part = await api.post(`/admin/dr/orders/${r.order_id}/refunds`, { amount_minor: 2000, reason: 'damaged pouch', idempotency_key: 'rf-1' }, adminAuth)
      expect(part.status).toBe(201)
      expect(part.data).toMatchObject({ order_id: r.order_id, refund: { amount_minor: 2000, provider: 'manual_test' }, refunded_total_minor: 2000, refundable_minor: 5499 })
      const replay = await api.post(`/admin/dr/orders/${r.order_id}/refunds`, { amount_minor: 2000, idempotency_key: 'rf-1' }, adminAuth)
      expect(replay.data.refunded_total_minor).toBe(2000) // same key → same refund
      await expect(api.post(`/admin/dr/orders/${r.order_id}/refunds`, { amount_minor: 99999 }, adminAuth)).rejects.toMatchObject({ response: { status: 422, data: { code: 'refund_exceeds_refundable' } } })
      const full = await api.post(`/admin/dr/orders/${r.order_id}/refunds`, {}, adminAuth)
      expect(full.data).toMatchObject({ refund: { amount_minor: 5499 }, refunded_total_minor: 7499, refundable_minor: 0 })
      // Medusa's own payment shows the refunds (Medusa admin view)
      const q = C().resolve('query')
      const { data } = await q.graph({ entity: 'order', fields: ['payment_collections.payments.refunds.*'], filters: { id: r.order_id } })
      expect(data[0].payment_collections[0].payments[0].refunds).toHaveLength(2)
      const ev = await until(() => events({ order_id: r.order_id, name: 'Refund Issued' }), l => l.length >= 2)
      expect(ev).toHaveLength(2)
      expect(ev.map((e: any) => [e.value_minor, e.payload.refund.full]).sort()).toEqual([[2000, false], [5499, true]])
      expect((await order(r.order_id)).metadata.dr.reconciliation).toMatchObject({ gross_minor: 7499, refunded_minor: 7499, net_minor: 0 })
      const pay = await api.get(`/admin/dr/orders/${r.order_id}/payments`, adminAuth)
      expect(pay.data.ledger.map((x: any) => x.kind).sort()).toEqual(['charge', 'refund', 'refund'])

      // renewal order: no Medusa payment → refunded at the provider directly
      const s = await buy({ purchase: 'subscription' })
      const rep = await runRenewals(C(), addDays(new Date(), 33))
      const ro = rep.orders[rep.charged.indexOf(s.subscription_id)]
      const rr = await refundOrder(C(), ro, { amount_minor: 1000 })
      expect(rr).toMatchObject({ refund: { amount_minor: 1000, provider: 'manual_test', refund_id: expect.stringMatching(/^test_re_/) }, refundable_minor: 5999 })
      const rev = await until(() => events({ order_id: ro, name: 'Refund Issued' }), l => l.length >= 1)
      expect(rev[0].payload).toMatchObject({ subscription_id: s.subscription_id, value_minor: 1000, refund: { source: 'admin' } })
    })

    it('Stripe webhook deliveries are verified and processed once (refund + dispute), whatever the replay', async () => {
      const r = await buy({ purchase: 'one_time' })
      // the order as if paid by Stripe: its charge row (pi/ch ids) is what the webhook maps back to
      await recordLedger(C(), { kind: 'charge', provider: 'stripe', provider_id: 'pi_it_1', order_id: r.order_id, amount_minor: 7499, fee_minor: 230, provider_payment_id: 'pi_it_1', provider_charge_id: 'ch_it_1' })
      process.env.STRIPE_WEBHOOK_SECRET = 'whsec_it'
      const deliver = async (ev: any) => {
        const payload = JSON.stringify(ev)
        const sig = new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret: 'whsec_it' })
        await drPaymentWebhookHandler({ event: { name: 'payment.webhook_received', data: { provider: 'stripe_stripe', payload: { data: ev, rawData: JSON.parse(JSON.stringify(Buffer.from(payload))), headers: { 'stripe-signature': sig } } } }, container: C() } as any)
      }
      const refundEv = { id: 'evt_it_r1', type: 'refund.created', data: { object: { id: 're_it_1', amount: 1500, payment_intent: 'pi_it_1', charge: 'ch_it_1', status: 'succeeded' } } }
      await deliver(refundEv); await deliver(refundEv)
      await deliver({ id: 'evt_it_r2', type: 'charge.refunded', data: { object: { id: 'ch_it_1', payment_intent: 'pi_it_1', refunds: { data: [{ id: 're_it_1', amount: 1500, status: 'succeeded' }] } } } })
      const dispute = { id: 'evt_it_d1', type: 'charge.dispute.created', data: { object: { id: 'dp_it_1', charge: 'ch_it_1', payment_intent: 'pi_it_1', amount: 7499, reason: 'fraudulent', status: 'needs_response' } } }
      await deliver(dispute); await deliver(dispute)
      // forged signature: ignored
      await drPaymentWebhookHandler({ event: { data: { provider: 'stripe_stripe', payload: { data: { ...refundEv, id: 'evt_forged' }, rawData: JSON.stringify({ ...refundEv, id: 'evt_forged', data: { object: { ...refundEv.data.object, id: 're_forged' } } }), headers: { 'stripe-signature': 't=1,v1=bad' } } } }, container: C() } as any)
      delete process.env.STRIPE_WEBHOOK_SECRET
      const rows = await ledger({ order_id: r.order_id })
      expect(rows.filter((x: any) => x.kind === 'refund')).toEqual([expect.objectContaining({ provider_refund_id: 're_it_1', amount_minor: 1500 })])
      expect(rows.filter((x: any) => x.kind === 'dispute')).toHaveLength(1)
      const receipts = await (C().resolve('dr_event') as any).listDrPaymentWebhooks({ provider: 'stripe' })
      expect(receipts.map((x: any) => x.event_id).sort()).toEqual(['evt_it_d1', 'evt_it_r1', 'evt_it_r2'])
      const ev = await until(() => events({ order_id: r.order_id }), l => l.some((e: any) => e.name === 'Dispute Opened') && l.some((e: any) => e.name === 'Refund Issued'))
      expect(ev.filter((e: any) => e.name === 'Refund Issued')).toHaveLength(1)
      expect(ev.filter((e: any) => e.name === 'Dispute Opened')).toHaveLength(1)
    })

    it('reconciliation report: admin-only, per-order gross / refunds / fees / net / provider / entity, test orders excluded', async () => {
      const a = await buy({ purchase: 'one_time' })
      const t = await buy({ purchase: 'one_time' })
      const om = C().resolve('order')
      const to = await order(t.order_id)
      await om.updateOrders(t.order_id, { metadata: { ...to.metadata, test: true, dr: { ...to.metadata.dr, test: true } } })
      await refundOrder(C(), a.order_id, { amount_minor: 499 })
      const from = addDays(new Date(), -1).toISOString().slice(0, 10), toDate = addDays(new Date(), 1).toISOString().slice(0, 10)
      await expect(api.get(`/admin/dr/reconciliation?from=${from}&to=${toDate}`)).rejects.toMatchObject({ response: { status: 401 } })
      const res = await api.get(`/admin/dr/reconciliation?from=${from}&to=${toDate}`, adminAuth)
      const ids = res.data.rows.map((x: any) => x.order_id)
      expect(ids).toContain(a.order_id); expect(ids).not.toContain(t.order_id)
      expect(res.data.rows.find((x: any) => x.order_id === a.order_id)).toMatchObject({ provider: 'manual_test', gross_minor: 7499, refunds_minor: 499, fees_minor: 0, net_minor: 7000, currency: 'EUR' })
      expect(res.data.totals.orders).toBe(res.data.rows.length)
      await expect(api.get(`/admin/dr/reconciliation?from=nope`, adminAuth)).rejects.toMatchObject({ response: { status: 400 } })
      const lib = await reconciliationReport(C(), { from, to: toDate }) // the reporting stream's entry point
      expect(lib.totals).toEqual(res.data.totals)
    })
  },
})
