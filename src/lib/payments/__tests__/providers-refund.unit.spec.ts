import PayPalProviderService from '../../../modules/payment-paypal/service'
import AirwallexProviderService from '../../../modules/payment-airwallex/service'
import { resetPaypalTokenCache } from '../../paypal'
import { setAirwallexHttp } from '../../airwallex'
import { airwallexGateway, paypalGateway } from '../gateway'

const realFetch = global.fetch
let calls: { url: string; body: any; headers: any }[] = []
function mockHttp(routes: Array<[RegExp, any]>) {
  calls = []
  const f = (async (url: any, init: any = {}) => {
    const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body
    calls.push({ url: String(url), body, headers: init.headers ?? {} })
    const r = routes.find(([re]) => re.test(String(url)))
    return new Response(JSON.stringify(r ? r[1] : { message: 'no route' }), { status: r ? 200 : 404 })
  }) as any
  return f
}
afterEach(() => { global.fetch = realFetch; setAirwallexHttp(null) })
afterAll(() => { for (const k of ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_ENV', 'AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY']) delete process.env[k] })

describe('paypal refunds + webhooks', () => {
  beforeEach(() => { process.env.PAYPAL_CLIENT_ID = 'id'; process.env.PAYPAL_CLIENT_SECRET = 's'; delete process.env.PAYPAL_ENV; resetPaypalTokenCache() })
  it('Medusa-admin refund records the PayPal refund id; PAYPAL_ENV=live switches host', async () => {
    process.env.PAYPAL_ENV = 'live'
    global.fetch = mockHttp([[/oauth2/, { access_token: 't', expires_in: 3000 }], [/captures\/CAP1\/refund/, { id: 'RF1', status: 'COMPLETED', amount: { value: '10.00' } }]])
    const out: any = await new (PayPalProviderService as any)({}, {}).refundPayment({ amount: 10, data: { capture_id: 'CAP1', currency: 'EUR' }, context: { idempotency_key: 'ref_m1' } })
    expect(out.data.dr_refunds).toEqual([{ medusa_refund_id: 'ref_m1', provider_refund_id: 'RF1', amount_minor: 1000, status: 'completed' }])
    const c = calls.find(x => x.url.includes('/refund'))!
    expect(c.url.startsWith('https://api-m.paypal.com/')).toBe(true); expect(c.headers['PayPal-Request-Id']).toBe('refund:ref_m1')
    delete process.env.PAYPAL_ENV
  })
  it('renewal refund through the gateway (capture id), partial amount', async () => {
    global.fetch = mockHttp([[/oauth2/, { access_token: 't', expires_in: 3000 }], [/captures\/CAP9\/refund/, { id: 'RF9', status: 'COMPLETED', amount: { value: '5.00' } }]])
    expect(await paypalGateway.refund({ payment_id: 'CAP9', amount_minor: 500, idempotency_key: 'k' })).toMatchObject({ refund_id: 'RF9', amount_minor: 500, status: 'completed' })
    expect(calls.find(x => x.url.includes('/refund'))!.body.amount).toEqual({ value: '5.00', currency_code: 'EUR' })
  })
  it('order is created with custom_id = Medusa session id (webhook → cart mapping)', async () => {
    global.fetch = mockHttp([[/oauth2/, { access_token: 't', expires_in: 3000 }], [/\/v2\/checkout\/orders$/, { id: 'ORD1' }]])
    await new (PayPalProviderService as any)({}, {}).initiatePayment({ amount: 10, currency_code: 'eur', data: { session_id: 'payses_1' }, context: {} })
    expect(calls.find(x => x.url.endsWith('/orders'))!.body.purchase_units[0].custom_id).toBe('payses_1')
  })
})

describe('airwallex refunds', () => {
  it('Medusa-admin refund records the Airwallex refund id; gateway refunds a renewal intent', async () => {
    process.env.AIRWALLEX_CLIENT_ID = 'c'; process.env.AIRWALLEX_API_KEY = 'k'
    setAirwallexHttp(mockHttp([[/authentication\/login/, { token: 't' }], [/refunds\/create/, { id: 'rfd_1', status: 'RECEIVED', amount: 10 }]]))
    const out: any = await new (AirwallexProviderService as any)({}, {}).refundPayment({ amount: 10, data: { intent_id: 'int_1' }, context: { idempotency_key: 'ref_m1' } })
    expect(out.data.dr_refunds).toEqual([{ medusa_refund_id: 'ref_m1', provider_refund_id: 'rfd_1', amount_minor: 1000, status: 'received' }])
    expect(calls.find(x => x.url.includes('refunds/create'))!.body).toMatchObject({ payment_intent_id: 'int_1', amount: 10, request_id: 'refund:ref_m1' })
    expect(calls[0].url.startsWith('https://api-demo.airwallex.com')).toBe(true)
    expect(await airwallexGateway.refund({ payment_id: 'int_2', amount_minor: 250, idempotency_key: 'k2' })).toMatchObject({ refund_id: 'rfd_1' })
  })
  it('fees + settlement batch from the financial transactions API', async () => {
    setAirwallexHttp(mockHttp([[/authentication\/login/, { token: 't' }], [/financial_transactions\?source_id=int_1/, { items: [{ id: 'ft_1', source_id: 'int_1', transaction_type: 'PAYMENT', amount: 49.99, fee: 1.2, net: 48.79, batch_id: 'b_1' }] }]]))
    expect(await airwallexGateway.financials('int_1')).toMatchObject({ fee_minor: 120, net_minor: 4879, payout_id: 'b_1', balance_transaction_id: 'ft_1' })
  })
})
