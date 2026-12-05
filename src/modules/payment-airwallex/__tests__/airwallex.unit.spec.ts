import { createHmac } from 'node:crypto'
import AirwallexProviderService from '../service'
import { awxChargeConsent, setAirwallexHttp, verifyAirwallexWebhook, awxBase } from '../../../lib/airwallex'
import { airwallexEnabled, enabledProviders } from '../../../lib/entities'

type Call = { url: string; method: string; body: any; headers: Record<string, string> }
let calls: Call[] = []
let routes: Array<[RegExp, (c: Call) => { status?: number; json: any }]> = []
beforeEach(() => {
  calls = []; routes = []
  process.env.AIRWALLEX_CLIENT_ID = 'cid'; process.env.AIRWALLEX_API_KEY = 'key'; delete process.env.AIRWALLEX_ENV
  routes.push([/authentication\/login/, () => ({ json: { token: 'tok', expires_at: 'x' } })])
  setAirwallexHttp((async (url: any, init: any = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers ?? {} }
    calls.push(c)
    const r = routes.find(([re]) => re.test(c.url))
    if (!r) return new Response(JSON.stringify({ message: 'no route' }), { status: 404 })
    const out = r[1](c)
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200 })
  }) as any)
})
afterEach(() => setAirwallexHttp(null))
const svc = () => new (AirwallexProviderService as any)({}, {}) as AirwallexProviderService
const call = (re: RegExp) => calls.find(c => re.test(c.url))!

describe('airwallex gating + environment', () => {
  it('is enabled only when both keys are set, demo host by default', () => {
    expect(airwallexEnabled()).toBe(true)
    delete process.env.AIRWALLEX_API_KEY
    expect(airwallexEnabled()).toBe(false)
    expect(enabledProviders().map(p => p.id)).not.toContain('airwallex')
    expect(awxBase()).toBe('https://api-demo.airwallex.com')
    process.env.AIRWALLEX_ENV = 'prod'; expect(awxBase()).toBe('https://api.airwallex.com')
  })
})

describe('airwallex payment intents', () => {
  it('one-time: intent in major units with session metadata, no customer/consent', async () => {
    routes.push([/payment_intents\/create/, () => ({ json: { id: 'int_1', client_secret: 'cs_1' } })])
    const out: any = await svc().initiatePayment({ amount: 49.99, currency_code: 'eur', data: { session_id: 'payses_1', cart_id: 'cart_1', return_url: 'https://ritora.shop/ok?session_token=t' }, context: { idempotency_key: 'k1' } } as any)
    expect(out.id).toBe('int_1'); expect(out.data.client_secret).toBe('cs_1'); expect(out.data.intent_id).toBe('int_1'); expect(out.data.payment_consent).toBeUndefined()
    const c = call(/payment_intents\/create/)
    expect(c.url).toContain('api-demo.airwallex.com'); expect(c.headers.Authorization).toBe('Bearer tok')
    expect(c.body).toMatchObject({ amount: 49.99, currency: 'EUR', merchant_order_id: 'cart_1', request_id: 'k1', metadata: { session_id: 'payses_1' }, return_url: 'https://ritora.shop/ok?session_token=t' })
    expect(c.body.customer_id).toBeUndefined()
    expect(calls.find(x => /customers\/create/.test(x.url))).toBeUndefined()
  })
  it('subscription: creates a customer and returns the merchant-initiated scheduled consent instruction', async () => {
    routes.push([/customers\/create/, () => ({ json: { id: 'cus_1' } })])
    routes.push([/payment_intents\/create/, () => ({ json: { id: 'int_2', client_secret: 'cs_2' } })])
    const out: any = await svc().initiatePayment({ amount: 37.99, currency_code: 'eur', data: { vault: true, email: 'a@b.c', session_id: 's' }, context: {} } as any)
    expect(out.data.customer_id).toBe('cus_1'); expect(out.data.payment_consent).toEqual({ next_triggered_by: 'merchant', merchant_trigger_reason: 'scheduled' })
    expect(call(/payment_intents\/create/).body.customer_id).toBe('cus_1')
    expect(call(/customers\/create/).body.email).toBe('a@b.c')
  })
  it('subscription without an email fails closed', async () => {
    await expect(svc().initiatePayment({ amount: 1, currency_code: 'eur', data: { vault: true }, context: {} } as any)).rejects.toThrow(/email required/)
  })
  it('authorize: SUCCEEDED => captured with the consent id for renewals', async () => {
    routes.push([/payment_intents\/int_2$/, () => ({ json: { id: 'int_2', status: 'SUCCEEDED', latest_payment_attempt: { id: 'att_1', payment_consent_id: 'cst_1' } } })])
    const r: any = await svc().authorizePayment({ data: { intent_id: 'int_2', customer_id: 'cus_1' } } as any)
    expect(r.status).toBe('captured'); expect(r.data.consent_id).toBe('cst_1'); expect(r.data.payment_id).toBe('att_1')
  })
  it('authorize: pending intent => requires_more, cancelled => canceled', async () => {
    routes.push([/payment_intents\/a$/, () => ({ json: { status: 'REQUIRES_PAYMENT_METHOD' } })])
    routes.push([/payment_intents\/b$/, () => ({ json: { status: 'CANCELLED' } })])
    expect(((await svc().authorizePayment({ data: { intent_id: 'a' } } as any)) as any).status).toBe('requires_more')
    expect(((await svc().authorizePayment({ data: { intent_id: 'b' } } as any)) as any).status).toBe('canceled')
  })
  it('refund hits /pa/refunds/create against the intent', async () => {
    routes.push([/refunds\/create/, () => ({ json: { id: 'ref_1' } })])
    await svc().refundPayment({ amount: 5, data: { intent_id: 'int_1' } } as any)
    expect(call(/refunds\/create/).body).toMatchObject({ payment_intent_id: 'int_1', amount: 5 })
  })
  it('reuses the auth token', async () => {
    routes.push([/payment_intents\/create/, () => ({ json: { id: 'i', client_secret: 'c' } })])
    await svc().initiatePayment({ amount: 1, currency_code: 'eur', data: {}, context: {} } as any)
    await svc().initiatePayment({ amount: 1, currency_code: 'eur', data: {}, context: {} } as any)
    expect(calls.filter(c => /login/.test(c.url)).length).toBe(1)
  })
})

describe('airwallex merchant-initiated renewal', () => {
  const input = { provider: 'airwallex', payment_method_ref: 'awx:cus_1|cst_1', amount_minor: 3799, currency: 'EUR' as const, email: 'a@b.c', idempotency_key: 'renew:sub1:1', description: 'x' }
  it('creates an intent and confirms it with the stored consent', async () => {
    routes.push([/payment_intents\/create/, () => ({ json: { id: 'int_r' } })])
    routes.push([/payment_intents\/int_r\/confirm/, () => ({ json: { id: 'int_r', status: 'SUCCEEDED' } })])
    expect(await awxChargeConsent(input)).toMatchObject({ ok: true, reference: 'int_r' })
    expect(call(/payment_intents\/create/).body).toMatchObject({ amount: 37.99, customer_id: 'cus_1', request_id: 'renew:sub1:1:intent' })
    expect(call(/confirm/).body).toMatchObject({ customer_id: 'cus_1', payment_consent_reference: { id: 'cst_1' }, request_id: 'renew:sub1:1:confirm' })
  })
  it('maps a failure / customer-action requirement without throwing', async () => {
    routes.push([/payment_intents\/create/, () => ({ json: { id: 'int_r' } })])
    routes.push([/confirm/, () => ({ json: { id: 'int_r', status: 'REQUIRES_CUSTOMER_ACTION' } })])
    expect(await awxChargeConsent(input)).toEqual({ ok: false, error_code: 'airwallex_requires_customer_action', requires_action: true, intent_id: 'int_r' })
    routes.pop(); routes.push([/confirm/, () => ({ status: 400, json: { code: 'issuer_declined', message: 'no' } })])
    expect(await awxChargeConsent(input)).toMatchObject({ ok: false, error_code: 'issuer_declined' })
  })
})

describe('airwallex webhook signature', () => {
  const secret = 'whsec_test', now = 1_800_000_000_000
  const body = JSON.stringify({ name: 'payment_intent.succeeded', data: { object: { id: 'int_1', amount: 49.99, metadata: { session_id: 'payses_1' } } } })
  const sign = (ts: string, b = body, sec = secret) => createHmac('sha256', sec).update(ts + b).digest('hex')
  it('accepts a valid signature, rejects tampering, wrong secret, stale or missing headers', () => {
    const ts = String(now)
    expect(verifyAirwallexWebhook(body, { 'x-timestamp': ts, 'x-signature': sign(ts) }, secret, now)).toBe(true)
    expect(verifyAirwallexWebhook(body + ' ', { 'x-timestamp': ts, 'x-signature': sign(ts) }, secret, now)).toBe(false)
    expect(verifyAirwallexWebhook(body, { 'x-timestamp': ts, 'x-signature': sign(ts, body, 'other') }, secret, now)).toBe(false)
    expect(verifyAirwallexWebhook(body, { 'x-timestamp': ts, 'x-signature': sign(ts) }, secret, now + 10 * 60_000)).toBe(false)
    expect(verifyAirwallexWebhook(body, { 'x-timestamp': ts }, secret, now)).toBe(false)
    expect(verifyAirwallexWebhook(body, { 'x-timestamp': ts, 'x-signature': sign(ts) }, '', now)).toBe(false)
    expect(verifyAirwallexWebhook(body, { 'x-timestamp': ts, 'x-signature': 'zz' }, secret, now)).toBe(false)
  })
  it('provider maps verified events to actions and ignores unverified ones', async () => {
    process.env.AIRWALLEX_WEBHOOK_SECRET = secret
    const ts = String(Date.now())
    const mk = (b: string, sig: string) => ({ data: JSON.parse(b), rawData: Buffer.from(b), headers: { 'x-timestamp': ts, 'x-signature': sig } }) as any
    const ok: any = await svc().getWebhookActionAndData(mk(body, sign(ts)))
    expect(ok).toEqual({ action: 'captured', data: { session_id: 'payses_1', amount: 49.99 } })
    expect((await svc().getWebhookActionAndData(mk(body, 'deadbeef'))).action).toBe('not_supported')
    const cancelled = JSON.stringify({ name: 'payment_intent.cancelled', data: { object: { id: 'i', metadata: { session_id: 's2' } } } })
    expect(((await svc().getWebhookActionAndData(mk(cancelled, sign(ts, cancelled)))) as any).action).toBe('failed')
    delete process.env.AIRWALLEX_WEBHOOK_SECRET
  })
})
