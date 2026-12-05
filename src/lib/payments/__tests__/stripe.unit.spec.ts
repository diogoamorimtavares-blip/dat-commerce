import Stripe from 'stripe'
import DrStripeProviderService from '../../../modules/payment-stripe-dr/service'
import { chargeOffSession } from '../../charger'
import { setStripeClient, stripeGateway } from '../gateway'
import { normalizeStripe, parseWebhook } from '../webhooks'

const charge = (over: any = {}) => ({ id: 'ch_1', object: 'charge', amount: 4999, amount_captured: 4999, payment_intent: 'pi_1', balance_transaction: { id: 'txn_1', fee: 172, net: 4827 }, ...over })

describe('stripe provider (pp_stripe_stripe)', () => {
  const make = () => {
    const calls: any[] = []
    const fake = {
      paymentIntents: { create: async (p: any, o: any) => { calls.push(['pi.create', p, o]); return { id: 'pi_new', status: 'requires_payment_method', client_secret: 'pi_new_secret', amount: p.amount, metadata: p.metadata } } },
      refunds: { create: async (p: any, o: any) => { calls.push(['refund', p, o]); return { id: 're_1', amount: p.amount, status: 'succeeded', created: 1 } } },
    }
    const svc: any = new (DrStripeProviderService as any)({}, { apiKey: 'sk_test_x', webhookSecret: 'whsec_x', capture: true, automaticPaymentMethods: true })
    svc.stripe_ = fake
    return { svc, calls }
  }
  it('saves the card for off-session use by default (renewals + one-click upsells) on the Medusa customer, with DR metadata', async () => {
    const { svc, calls } = make()
    const out = await svc.initiatePayment({ amount: 49.99, currency_code: 'eur', data: { session_id: 'payses_1', metadata: { cart_id: 'cart_1', dr_kind: 'checkout' } }, context: { account_holder: { data: { id: 'cus_1' } }, idempotency_key: 'k' } })
    const [, p, o] = calls[0]
    expect(p).toMatchObject({ amount: 4999, currency: 'eur', setup_future_usage: 'off_session', customer: 'cus_1', automatic_payment_methods: { enabled: true }, capture_method: 'automatic' })
    expect(p.metadata).toEqual({ cart_id: 'cart_1', dr_kind: 'checkout', session_id: 'payses_1' })
    expect(o.idempotencyKey).toBe('k')
    expect(out.id).toBe('pi_new')
  })
  it('refunds (partial) record the Stripe refund id against the Medusa refund for dedup', async () => {
    const { svc, calls } = make()
    const out = await svc.refundPayment({ amount: 10, data: { id: 'pi_1', currency: 'eur', dr_refunds: [] }, context: { idempotency_key: 'ref_medusa_1' } })
    expect(calls[0][1]).toMatchObject({ payment_intent: 'pi_1', amount: 1000 })
    expect(calls[0][2].idempotencyKey).toBe('ref_medusa_1')
    expect(out.data.dr_refunds).toEqual([{ medusa_refund_id: 'ref_medusa_1', provider_refund_id: 're_1', amount_minor: 1000, status: 'succeeded', created: 1 }])
  })
})

describe('stripe off-session charge (renewals / post-purchase)', () => {
  afterEach(() => setStripeClient(null))
  const input = { provider: 'stripe', payment_method_ref: 'cus_1|pm_1', amount_minor: 6999, currency: 'EUR' as const, email: 'a@b.c', idempotency_key: 'renewal:sub:1:0', description: 'x', metadata: { dr_kind: 'renewal', subscription_id: 'sub', renewal_index: '1' } }
  it('succeeds with fee + net from the balance transaction and tags the intent', async () => {
    let seen: any
    setStripeClient({ paymentIntents: { create: async (p: any, o: any) => { seen = { p, o }; return { id: 'pi_r', status: 'succeeded', latest_charge: charge({ id: 'ch_r' }) } } } })
    const r = await chargeOffSession(input)
    expect(r).toMatchObject({ ok: true, reference: 'pi_r', charge_id: 'ch_r', fee_minor: 172, net_minor: 4827, balance_transaction_id: 'txn_1' })
    expect(seen.p).toMatchObject({ customer: 'cus_1', payment_method: 'pm_1', off_session: true, confirm: true, metadata: { dr_kind: 'renewal', subscription_id: 'sub', renewal_index: '1', brand: 'ritora' } })
    expect(seen.o.idempotencyKey).toBe('renewal:sub:1:0')
  })
  it('SCA: authentication_required keeps the intent for on-session confirmation', async () => {
    setStripeClient({ paymentIntents: { create: async () => { throw Object.assign(new Error('auth'), { type: 'StripeCardError', code: 'authentication_required', raw: { payment_intent: { id: 'pi_sca', client_secret: 'pi_sca_secret', status: 'requires_payment_method', last_payment_error: { code: 'authentication_required' } } } }) } } })
    expect(await chargeOffSession(input)).toEqual({ ok: false, error_code: 'authentication_required', requires_action: true, intent_id: 'pi_sca', client_secret: 'pi_sca_secret' })
  })
  it('a plain decline is a failure (dunning), not an action', async () => {
    setStripeClient({ paymentIntents: { create: async () => { throw Object.assign(new Error('declined'), { code: 'card_declined', decline_code: 'insufficient_funds', raw: { payment_intent: { id: 'pi_d', status: 'requires_payment_method' } } }) } } })
    expect(await chargeOffSession(input)).toMatchObject({ ok: false, error_code: 'insufficient_funds', requires_action: false })
  })
  it('a malformed ref never reaches Stripe', async () => {
    setStripeClient({ paymentIntents: { create: async () => { throw new Error('should not be called') } } })
    expect(await chargeOffSession({ ...input, payment_method_ref: 'cus_1|' })).toEqual({ ok: false, error_code: 'payment_method_missing' })
  })
  it('gateway refunds a renewal intent directly with an idempotency key', async () => {
    let seen: any
    setStripeClient({ refunds: { create: async (p: any, o: any) => { seen = { p, o }; return { id: 're_9', status: 'succeeded', amount: p.amount } } } })
    expect(await stripeGateway.refund({ payment_id: 'pi_r', amount_minor: 2500, idempotency_key: 'dr-refund:o:0:2500', reason: 'requested_by_customer' })).toEqual({ refund_id: 're_9', status: 'succeeded', amount_minor: 2500 })
    expect(seen.p).toMatchObject({ payment_intent: 'pi_r', amount: 2500, reason: 'requested_by_customer' }); expect(seen.o.idempotencyKey).toBe('dr-refund:o:0:2500')
  })
})

describe('stripe webhooks', () => {
  const secret = 'whsec_test_secret'
  beforeEach(() => { process.env.STRIPE_WEBHOOK_SECRET = secret })
  afterEach(() => { delete process.env.STRIPE_WEBHOOK_SECRET })
  const signed = (ev: any) => {
    const payload = JSON.stringify(ev)
    const sig = new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret })
    return { data: ev, rawData: Buffer.from(payload), headers: { 'stripe-signature': sig } }
  }
  it('verifies the signature (Buffer and event-bus-serialised raw body) and rejects tampering / missing secret', async () => {
    const ev = { id: 'evt_1', type: 'charge.dispute.created', data: { object: { id: 'dp_1', charge: 'ch_1', payment_intent: 'pi_1', amount: 4999, reason: 'fraudulent', status: 'needs_response' } } }
    const p = signed(ev)
    expect(await parseWebhook('stripe', p)).toMatchObject({ provider: 'stripe', event_id: 'evt_1', event: { type: 'dispute', dispute_id: 'dp_1', charge_id: 'ch_1', amount_minor: 4999, opened: true } })
    const serialised = { ...p, rawData: JSON.parse(JSON.stringify(p.rawData)) } // {type:'Buffer',data:[…]} after Redis
    expect(await parseWebhook('stripe', serialised)).not.toBeNull()
    expect(await parseWebhook('stripe', { ...p, rawData: Buffer.from(JSON.stringify({ ...ev, id: 'evt_forged' })) })).toBeNull()
    delete process.env.STRIPE_WEBHOOK_SECRET
    expect(await parseWebhook('stripe', p)).toBeNull()
  })
  it('normalises the events the DR layer acts on', () => {
    expect(normalizeStripe({ type: 'payment_intent.succeeded', data: { object: { id: 'pi_1', amount_received: 4999, latest_charge: charge(), metadata: { dr_kind: 'renewal', subscription_id: 's' } } } }))
      .toMatchObject({ type: 'charge_succeeded', payment_id: 'pi_1', charge_id: 'ch_1', amount_minor: 4999, financials: { fee_minor: 172, net_minor: 4827 }, metadata: { dr_kind: 'renewal' } })
    expect(normalizeStripe({ type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_1', refunds: { data: [{ id: 're_1', amount: 1000, status: 'succeeded' }] } } } }))
      .toEqual({ type: 'charge_refunded', payment_id: 'pi_1', charge_id: 'ch_1', refunds: [{ id: 're_1', amount: 1000, status: 'succeeded', reason: null }] })
    expect(normalizeStripe({ type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_1' } } })).toMatchObject({ refunds: null }) // listed via API
    expect(normalizeStripe({ type: 'refund.created', data: { object: { id: 're_2', amount: 500, payment_intent: 'pi_1', charge: 'ch_1', status: 'pending' } } })).toMatchObject({ type: 'refund', refund_id: 're_2', amount_minor: 500, status: 'pending' })
    expect(normalizeStripe({ type: 'charge.updated', data: { object: charge() } })).toMatchObject({ type: 'charge_financials', payment_id: 'pi_1', financials: { fee_minor: 172, balance_transaction_id: 'txn_1' } })
    expect(normalizeStripe({ type: 'payout.paid', data: { object: { id: 'po_1' } } })).toEqual({ type: 'payout', payout_id: 'po_1' })
    expect(normalizeStripe({ type: 'customer.created', data: { object: {} } })).toEqual({ type: 'ignored' })
  })
})
