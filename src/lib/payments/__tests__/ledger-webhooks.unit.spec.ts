import { createHmac } from 'node:crypto'
import { fakeContainer } from './fake-container'
import { recordOrderCharge } from '../record'
import { processPaymentEvent, normalizePaypal, normalizeAirwallex, parseWebhook, type ParsedEvent } from '../webhooks'
import { aggregateReconciliation } from '../reconciliation'
import { setStripeClient } from '../gateway'
import { vaultRef } from '../../subscriptions'
import { resetPaypalTokenCache } from '../../paypal'
import { setAirwallexHttp } from '../../airwallex'

const order = (id: string, over: any = {}) => ({ id, email: 'ana@example.com', customer_id: 'cus_m', created_at: '2026-12-01T10:00:00Z', total: 49.99,
  metadata: { dr: { brand: 'ritora', display_id: `RIT-${id}`, market: 'es', locale: 'es-ES', payment_provider: 'stripe', seller_entity: 'uk', total_minor: 4999, offer: { offer_id: 'o' }, ...over } } })

async function paidOrder(c: any, id = 'order_1', provider = 'stripe') {
  await recordOrderCharge(c, { order_id: id, provider, amount_minor: 4999, payment_id: `pi_${id}`, charge_id: `ch_${id}`, fee_minor: 172, seller_entity: 'uk', kind_detail: 'first_order' })
}
const refundEvt = (eventId: string, refundId: string, amount: number, extra: any = {}): ParsedEvent =>
  ({ provider: 'stripe', event_id: eventId, event_type: 'refund.created', event: { type: 'refund', refund_id: refundId, payment_id: 'pi_order_1', charge_id: 'ch_order_1', amount_minor: amount, status: 'succeeded', ...extra } })

describe('ledger + webhook idempotency', () => {
  afterEach(() => setStripeClient(null))
  it('records a charge once and mirrors fee / net onto order.metadata.dr.reconciliation', async () => {
    const c = fakeContainer([order('order_1')])
    await paidOrder(c); await paidOrder(c)
    expect(c.tables.ledger).toHaveLength(1)
    expect(c.tables.ledger[0]).toMatchObject({ kind: 'charge', ref_key: 'stripe:charge:pi_order_1', amount_minor: 4999, fee_minor: 172, net_minor: 4827 })
    expect(c.orders[0].metadata.dr.reconciliation).toMatchObject({ gross_minor: 4999, fee_minor: 172, net_minor: 4827, refunded_minor: 0, charge_ids: ['ch_order_1'] })
  })
  it('a replayed refund webhook (same event, and the same refund seen via charge.refunded) is recorded and emitted once', async () => {
    const c = fakeContainer([order('order_1')])
    await paidOrder(c)
    expect(await processPaymentEvent(c, refundEvt('evt_1', 're_1', 1000))).toBe('refund_recorded')
    expect(await processPaymentEvent(c, refundEvt('evt_1', 're_1', 1000))).toBe('duplicate')
    expect(await processPaymentEvent(c, { provider: 'stripe', event_id: 'evt_2', event_type: 'charge.refunded', event: { type: 'charge_refunded', payment_id: 'pi_order_1', charge_id: 'ch_order_1', refunds: [{ id: 're_1', amount: 1000, status: 'succeeded' }] } })).toBe('refund_known')
    const refunds = c.tables.ledger.filter(r => r.kind === 'refund')
    expect(refunds).toHaveLength(1)
    const ev = c.tables.events.filter(e => e.name === 'Refund Issued')
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ event_id: 'refund:stripe:re_1', order_id: 'order_1', value_minor: 1000, payment_provider: 'stripe', refund: { refund_id: 're_1', amount_minor: 1000, full: false, source: 'webhook' } })
    expect(c.orders[0].metadata.dr.reconciliation).toMatchObject({ refunded_minor: 1000, net_minor: 4999 - 172 - 1000 })
    // the remaining amount refunded later → a second, full refund event
    await processPaymentEvent(c, refundEvt('evt_3', 're_2', 3999))
    expect(c.tables.events.filter(e => e.name === 'Refund Issued').map(e => e.refund.full)).toEqual([false, true])
  })
  it('charge.refunded without embedded refunds lists them from Stripe', async () => {
    const c = fakeContainer([order('order_1')])
    await paidOrder(c)
    setStripeClient({ refunds: { list: async (p: any) => ({ data: p.charge === 'ch_order_1' ? [{ id: 're_9', amount: 4999, status: 'succeeded' }] : [] }) } })
    expect(await processPaymentEvent(c, { provider: 'stripe', event_id: 'evt_9', event_type: 'charge.refunded', event: { type: 'charge_refunded', payment_id: 'pi_order_1', charge_id: 'ch_order_1', refunds: null } })).toBe('refund_recorded')
    expect(c.tables.events.find(e => e.name === 'Refund Issued')).toMatchObject({ value_minor: 4999, refund: { full: true } })
  })
  it('a failed delivery releases its receipt so the retry re-runs', async () => {
    const c = fakeContainer([order('order_1')])
    await paidOrder(c)
    setStripeClient({ refunds: { list: async () => { throw new Error('stripe down') } } })
    const ev: ParsedEvent = { provider: 'stripe', event_id: 'evt_r', event_type: 'charge.refunded', event: { type: 'charge_refunded', payment_id: 'pi_order_1', charge_id: 'ch_order_1', refunds: null } }
    await expect(processPaymentEvent(c, ev)).rejects.toThrow('stripe down')
    setStripeClient({ refunds: { list: async () => ({ data: [{ id: 're_r', amount: 100, status: 'succeeded' }] }) } })
    expect(await processPaymentEvent(c, ev)).toBe('refund_recorded')
  })
  it('a dispute is recorded once, emits Dispute Opened once, and updates status on later events', async () => {
    const c = fakeContainer([order('order_1')])
    await paidOrder(c)
    const d = (id: string, status: string, opened: boolean): ParsedEvent => ({ provider: 'stripe', event_id: id, event_type: 'charge.dispute.x', event: { type: 'dispute', dispute_id: 'dp_1', charge_id: 'ch_order_1', payment_id: 'pi_order_1', amount_minor: 4999, reason: 'fraudulent', status, opened } })
    expect(await processPaymentEvent(c, d('evt_d1', 'needs_response', true))).toBe('dispute_recorded')
    expect(await processPaymentEvent(c, d('evt_d2', 'won', false))).toBe('dispute_updated')
    expect(c.tables.events.filter(e => e.name === 'Dispute Opened')).toHaveLength(1)
    expect(c.tables.ledger.find(r => r.kind === 'dispute').status).toBe('won')
  })
  it('fees arriving later (charge.updated) fill an unknown fee', async () => {
    const c = fakeContainer([order('order_2', { payment_provider: 'airwallex' })])
    setAirwallexHttp((async () => new Response('{}', { status: 503 })) as any) // not settled yet / unreachable: never a network call in unit tests
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    await recordOrderCharge(c, { order_id: 'order_2', provider: 'airwallex', amount_minor: 4999, payment_id: 'int_2', fee_minor: null, kind_detail: 'first_order' }).catch(() => null)
    // enrichment fails without credentials (never throws); fee stays unknown
    expect(c.tables.ledger[0].fee_minor).toBeNull()
    await processPaymentEvent(c, { provider: 'airwallex', event_id: 'awx_1', event_type: 'payment_attempt.settled', event: { type: 'charge_financials', payment_id: 'int_2', financials: { fee_minor: 150, net_minor: 4849, payout_id: 'batch_7', balance_transaction_id: 'ft_1' } } })
    expect(c.tables.ledger[0]).toMatchObject({ fee_minor: 150, net_minor: 4849, payout_id: 'batch_7' })
    warn.mockRestore(); setAirwallexHttp(null)
  })
})

describe('vault refs', () => {
  it('Stripe: works with the expanded payment_method Medusa stores after authorization', () => {
    expect(vaultRef('stripe', { customer: 'cus_1', payment_method: { id: 'pm_1', type: 'card' } }, {}, 'cart').ref).toBe('cus_1|pm_1')
    expect(vaultRef('stripe', { customer: 'cus_1', payment_method: 'pm_1' }, {}, 'cart').ref).toBe('cus_1|pm_1')
  })
})

describe('reconciliation report core', () => {
  it('per order gross / refunds / fees / net / provider / entity / payout; excludes test + controlled_test and non-DR orders', () => {
    const orders = [order('o1'), order('o2', { payment_provider: 'paypal', seller_entity: 'hk', is_renewal: true, subscription_id: 'sub_1' }), order('o3', { test: true }), order('o4', { controlled_test: true }),
      { id: 'o5', created_at: '2026-12-01T09:00:00Z', total: 10, metadata: {} }, order('o6', { payment_provider: 'airwallex' })]
    const L = (o: string, kind: string, amount: number, extra: any = {}) => ({ order_id: o, kind, amount_minor: amount, provider: 'stripe', fee_minor: null, status: 'succeeded', ...extra })
    const ledger = [
      L('o1', 'charge', 4999, { fee_minor: 172, provider_charge_id: 'ch_1', payout_id: 'po_1', seller_entity: 'uk' }), L('o1', 'refund', 1000),
      L('o2', 'charge', 6999, { provider: 'paypal', fee_minor: 270, provider_charge_id: 'CAP1', seller_entity: 'hk' }),
      L('o3', 'charge', 100, { test: true }), L('o4', 'charge', 4999, { fee_minor: 1 }),
      L('o6', 'charge', 4999, { provider: 'airwallex', provider_payment_id: 'int_6' }), L('o6', 'refund', 500, { provider: 'airwallex', status: 'failed' }),
    ]
    const r = aggregateReconciliation(orders, ledger, { from: 'f', to: 't' })
    expect(r.rows.map(x => x.order_id)).toEqual(['o1', 'o2', 'o6'])
    expect(r.rows[0]).toMatchObject({ provider: 'stripe', seller_entity: 'uk', gross_minor: 4999, refunds_minor: 1000, fees_minor: 172, net_minor: 3827, payout_ids: ['po_1'], charge_ids: ['ch_1'], reconciled: true })
    expect(r.rows[1]).toMatchObject({ provider: 'paypal', seller_entity: 'hk', is_renewal: true, subscription_id: 'sub_1', net_minor: 6729 })
    expect(r.rows[2]).toMatchObject({ provider: 'airwallex', fees_minor: null, refunds_minor: 0, net_minor: 4999, reconciled: false })
    expect(r.totals).toMatchObject({ orders: 3, gross_minor: 16997, refunds_minor: 1000, fees_minor: 442 })
    expect(r.by_provider.stripe.orders).toBe(1); expect(r.by_entity.hk.gross_minor).toBe(6999)
  })
})

describe('paypal + airwallex webhooks', () => {
  const realFetch = global.fetch
  afterEach(() => { global.fetch = realFetch; for (const k of ['PAYPAL_WEBHOOK_ID', 'AIRWALLEX_WEBHOOK_SECRET', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET']) delete process.env[k] })
  it('paypal: verified through verify-webhook-signature (fails closed without PAYPAL_WEBHOOK_ID); refund maps to its capture', async () => {
    const ev = { id: 'WH-1', event_type: 'PAYMENT.CAPTURE.REFUNDED', resource: { id: 'RF1', status: 'COMPLETED', amount: { value: '10.00', currency_code: 'EUR' }, links: [{ rel: 'up', href: 'https://api-m.paypal.com/v2/payments/captures/CAP1' }], seller_payable_breakdown: { paypal_fee: { value: '0.35' } } } }
    const headers = { 'paypal-transmission-id': 't', 'paypal-transmission-sig': 's', 'paypal-cert-url': 'u', 'paypal-auth-algo': 'a', 'paypal-transmission-time': 'x' }
    expect(await parseWebhook('paypal', { data: ev, headers })).toBeNull()
    process.env.PAYPAL_WEBHOOK_ID = 'WHID'; process.env.PAYPAL_CLIENT_ID = 'id'; process.env.PAYPAL_CLIENT_SECRET = 's'; resetPaypalTokenCache()
    let verifyBody: any
    global.fetch = (async (url: any, init: any) => {
      if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3000 }))
      verifyBody = JSON.parse(init.body); return new Response(JSON.stringify({ verification_status: verifyBody.webhook_id === 'WHID' ? 'SUCCESS' : 'FAILURE' }))
    }) as any
    expect(await parseWebhook('paypal', { data: ev, headers })).toMatchObject({ event_id: 'WH-1', event: { type: 'refund', refund_id: 'RF1', payment_id: 'CAP1', amount_minor: 1000, fee_minor: 35 } })
    expect(verifyBody).toMatchObject({ transmission_id: 't', webhook_event: ev })
    expect(normalizePaypal({ event_type: 'CUSTOMER.DISPUTE.CREATED', resource: { dispute_id: 'PP-D-1', dispute_amount: { value: '49.99' }, disputed_transactions: [{ seller_transaction_id: 'CAP1' }], reason: 'MERCHANDISE_OR_SERVICE_NOT_RECEIVED', status: 'OPEN' } }))
      .toMatchObject({ type: 'dispute', dispute_id: 'PP-D-1', charge_id: 'CAP1', amount_minor: 4999, opened: true })
    expect(normalizePaypal({ event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP1', amount: { value: '49.99' }, seller_receivable_breakdown: { paypal_fee: { value: '1.74' }, net_amount: { value: '48.25' } } } }))
      .toMatchObject({ type: 'charge_succeeded', payment_id: 'CAP1', financials: { fee_minor: 174, net_minor: 4825 } })
  })
  it('airwallex: HMAC(x-timestamp + body) with AIRWALLEX_WEBHOOK_SECRET; refund + dispute normalised', async () => {
    process.env.AIRWALLEX_WEBHOOK_SECRET = 'awx_secret'
    const body = JSON.stringify({ id: 'awx_evt_1', name: 'refund.settled', data: { object: { id: 'rfd_1', payment_intent_id: 'int_1', amount: 12.5, status: 'SETTLED' } } })
    const ts = String(Date.now())
    const sig = createHmac('sha256', 'awx_secret').update(ts + body).digest('hex')
    expect(await parseWebhook('airwallex', { rawData: Buffer.from(body), headers: { 'x-timestamp': ts, 'x-signature': sig } })).toMatchObject({ event_id: 'awx_evt_1', event: { type: 'refund', refund_id: 'rfd_1', payment_id: 'int_1', amount_minor: 1250, status: 'settled' } })
    expect(await parseWebhook('airwallex', { rawData: Buffer.from(body), headers: { 'x-timestamp': ts, 'x-signature': 'bad' } })).toBeNull()
    expect(normalizeAirwallex({ name: 'payment_dispute.requires_response', data: { object: { id: 'dsp_1', payment_intent_id: 'int_1', amount: 49.99, reason: { type: 'fraud' }, status: 'REQUIRES_RESPONSE' } } }))
      .toMatchObject({ type: 'dispute', dispute_id: 'dsp_1', amount_minor: 4999, reason: 'fraud', opened: true })
  })
})
