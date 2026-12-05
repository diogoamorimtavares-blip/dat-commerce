import PayPalProviderService from '../service'
import { paypalChargeVault, resetPaypalTokenCache } from '../../../lib/paypal'

type Call = { url: string; method: string; body: any; headers: Record<string, string> }
let calls: Call[] = []
let routes: Array<[RegExp, (c: Call) => { status?: number; json: any }]> = []
const realFetch = global.fetch
beforeEach(() => {
  calls = []; routes = []; resetPaypalTokenCache()
  process.env.PAYPAL_CLIENT_ID = 'id'; process.env.PAYPAL_CLIENT_SECRET = 'secret'; delete process.env.PAYPAL_ENV
  routes.push([/oauth2\/token/, () => ({ json: { access_token: 'tok', expires_in: 3000 } })])
  global.fetch = (async (url: any, init: any = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body, headers: init.headers ?? {} }
    calls.push(c)
    const r = routes.find(([re]) => re.test(c.url))
    if (!r) return new Response(JSON.stringify({ message: 'no route' }), { status: 404 })
    const out = r[1](c)
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200 })
  }) as any
})
afterEach(() => { global.fetch = realFetch })
const svc = () => new (PayPalProviderService as any)({}, {}) as PayPalProviderService

describe('paypal provider', () => {
  it('creates a v2 order; subscription carts request vaulting; uses sandbox host', async () => {
    routes.push([/\/v2\/checkout\/orders$/, () => ({ json: { id: 'ORD1', links: [{ rel: 'payer-action', href: 'https://pp/approve' }] } })])
    const out: any = await svc().initiatePayment({ amount: 49.99, currency_code: 'eur', data: { vault: true, return_url: 'https://ritora.shop/ok?session_token=abc' }, context: { idempotency_key: 'k1' } } as any)
    expect(out.id).toBe('ORD1'); expect(out.data.paypal_order_id).toBe('ORD1'); expect(out.data.vault).toBe(true)
    const o = calls.find(c => c.url.endsWith('/v2/checkout/orders'))!
    expect(o.url).toContain('api-m.sandbox.paypal.com')
    expect(o.body.purchase_units[0].amount).toEqual({ currency_code: 'EUR', value: '49.99' })
    expect(o.body.payment_source.paypal.attributes.vault.store_in_vault).toBe('ON_SUCCESS')
    expect(o.body.payment_source.paypal.experience_context.return_url).toBe('https://ritora.shop/ok?session_token=abc')
    expect(o.headers['PayPal-Request-Id']).toBe('k1')
  })
  it('one-time carts do not request vaulting', async () => {
    routes.push([/\/v2\/checkout\/orders$/, () => ({ json: { id: 'ORD2' } })])
    await svc().initiatePayment({ amount: 10, currency_code: 'eur', data: {}, context: {} } as any)
    expect(calls.find(c => c.url.endsWith('/orders'))!.body.payment_source.paypal.attributes).toBeUndefined()
  })
  it('captures an APPROVED order and records the vault id', async () => {
    routes.push([/orders\/ORD1$/, () => ({ json: { id: 'ORD1', status: 'APPROVED' } })])
    routes.push([/orders\/ORD1\/capture$/, () => ({ json: { id: 'ORD1', status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'CAP1' }] } }], payment_source: { paypal: { attributes: { vault: { id: 'V1', status: 'VAULTED' } } } } } })])
    const r: any = await svc().authorizePayment({ data: { paypal_order_id: 'ORD1' } } as any)
    expect(r.status).toBe('captured'); expect(r.data.capture_id).toBe('CAP1'); expect(r.data.vault_id).toBe('V1')
  })
  it('does not capture an order that is not approved yet', async () => {
    routes.push([/orders\/ORD1$/, () => ({ json: { id: 'ORD1', status: 'CREATED' } })])
    const r: any = await svc().authorizePayment({ data: { paypal_order_id: 'ORD1' } } as any)
    expect(r.status).toBe('requires_more'); expect(calls.some(c => c.url.endsWith('/capture'))).toBe(false)
  })
  it('refunds the capture in the order currency', async () => {
    routes.push([/captures\/CAP1\/refund$/, () => ({ json: { id: 'R1' } })])
    await svc().refundPayment({ amount: 5, data: { capture_id: 'CAP1', currency: 'EUR' } } as any)
    expect(calls.find(c => c.url.endsWith('/refund'))!.body.amount).toEqual({ value: '5.00', currency_code: 'EUR' })
    await expect(svc().refundPayment({ amount: 5, data: {} } as any)).rejects.toThrow(/no PayPal capture/)
  })
  it('caches the access token across calls', async () => {
    routes.push([/\/orders$/, () => ({ json: { id: 'O' } })])
    await svc().initiatePayment({ amount: 1, currency_code: 'eur', data: {}, context: {} } as any)
    await svc().initiatePayment({ amount: 1, currency_code: 'eur', data: {}, context: {} } as any)
    expect(calls.filter(c => /oauth2/.test(c.url)).length).toBe(1)
  })
  it('surfaces PayPal errors', async () => {
    routes.push([/\/orders$/, () => ({ status: 422, json: { message: 'bad' } })])
    await expect(svc().initiatePayment({ amount: 1, currency_code: 'eur', data: {}, context: {} } as any)).rejects.toThrow('bad')
  })
})

describe('paypal off-session charge (renewals)', () => {
  const input = { provider: 'paypal', payment_method_ref: 'vault:V1', amount_minor: 3799, currency: 'EUR' as const, email: 'a@b.c', idempotency_key: 'renew:1', description: 'Ritora renewal' }
  it('charges the vaulted token as a merchant-initiated subsequent payment', async () => {
    routes.push([/\/orders$/, () => ({ json: { status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'CAP9' }] } }] } })])
    const r = await paypalChargeVault(input)
    expect(r).toMatchObject({ ok: true, reference: 'CAP9', charge_id: 'CAP9' })
    const b = calls.find(c => c.url.endsWith('/orders'))!.body
    expect(b.payment_source.paypal.vault_id).toBe('V1'); expect(b.payment_source.paypal.stored_credential.payment_initiator).toBe('MERCHANT')
    expect(b.purchase_units[0].amount.value).toBe('37.99')
  })
  it('reports a decline without throwing', async () => {
    routes.push([/\/orders$/, () => ({ status: 422, json: { message: 'x', details: [{ issue: 'INSTRUMENT_DECLINED' }] } })])
    expect(await paypalChargeVault(input)).toEqual({ ok: false, error_code: 'INSTRUMENT_DECLINED' })
  })
})
