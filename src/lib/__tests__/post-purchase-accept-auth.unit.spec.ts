import { readFileSync } from 'node:fs'
import type { OfferVersion } from '../../../contracts/offer'

const offers: OfferVersion[] = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8')).offers
const chargeOffSession = jest.fn(async (_i: any) => ({ ok: true, reference: 'ch_1' }))
jest.mock('../charger', () => ({ chargeOffSession: (i: any) => chargeOffSession(i) }))
jest.mock('../events', () => ({ emitLifecycle: jest.fn(async () => undefined) }))
jest.mock('../funnels', () => ({ getFunnel: jest.fn(async () => null) }))
jest.mock('../checkout', () => ({ getOffer: jest.fn(async (_c: any, id: string) => { const o = offers.find(x => x.offer_id === id); if (!o) throw new Error('nf'); return o }) }))
let child = 0
jest.mock('../subscriptions', () => ({ createRenewalOrder: jest.fn(async () => ({ id: `order_child${++child}`, metadata: { dr: { display_id: `RIT-${child}` } } })) }))

// eslint-disable-next-line import/first
import { POST } from '../../api/store/dr/post-purchase/[order_id]/accept/route'
// eslint-disable-next-line import/first
import { POST_PURCHASE_WINDOW_MS, assertPostPurchaseBinding } from '../post-purchase'

const ORDER = 'order_parent1', CART = 'cart_buyer1'
function container(createdAt = new Date()) {
  const order: any = { id: ORDER, email: 'ana@example.com', customer_id: 'cus_1', created_at: createdAt.toISOString(), shipping_address: { country_code: 'es' },
    metadata: { dr: { offer: { offer_id: 'ritora-relax', version: 1 }, payment_method_ref: 'pm_1', payment_provider: 'stripe', market: 'es', locale: 'es-ES' } } }
  return {
    order,
    resolve(k: string) {
      if (k === 'query') return { graph: async ({ entity, filters }: any) => entity === 'order' ? { data: filters.id === ORDER ? [order] : [] } : { data: filters.order_id === ORDER ? [{ cart_id: CART }] : [] } }
      if (k === 'order') return { updateOrders: async (_id: string, u: any) => { order.metadata = u.metadata } }
      throw new Error(`unexpected resolve ${k}`)
    },
  }
}
async function call(scope: any, o: { orderId?: string; secret?: string; body?: any; headers?: Record<string, string> } = {}) {
  const res: any = { statusCode: 200, body: undefined, setHeader() {}, status(s: number) { this.statusCode = s; return this }, json(b: any) { this.body = b; return this } }
  const headers: Record<string, string> = { ...(o.secret !== undefined ? { 'x-dr-bff-secret': o.secret } : {}), ...(o.headers ?? {}) }
  await POST({ scope, params: { order_id: o.orderId ?? ORDER }, headers, body: { offer_id: 'ritora-pp-metabolism', tier_id: '1x', idempotency_key: 'pp-key-1', session_token: CART, ...(o.body ?? {}) } } as any, res)
  return res
}

describe('post-purchase accept: authentication + buyer binding', () => {
  const prev = process.env.DR_BFF_SECRET
  beforeEach(() => { process.env.DR_BFF_SECRET = 'test-bff'; chargeOffSession.mockClear() })
  afterAll(() => { process.env.DR_BFF_SECRET = prev })

  it('no / wrong BFF secret → 401, nothing charged', async () => {
    const c = container()
    expect((await call(c)).statusCode).toBe(401)
    expect((await call(c, { secret: 'nope-nope' })).statusCode).toBe(401)
    expect(chargeOffSession).not.toHaveBeenCalled()
  })
  it('fails closed when DR_BFF_SECRET is not configured', async () => {
    delete process.env.DR_BFF_SECRET
    expect((await call(container(), { secret: '' })).statusCode).toBe(401)
    expect(chargeOffSession).not.toHaveBeenCalled()
  })
  it('valid secret but no / wrong session token → 403; unknown order → 404', async () => {
    const c = container()
    expect((await call(c, { secret: 'test-bff', body: { session_token: undefined } })).body.code).toBe('post_purchase_forbidden')
    const wrong = await call(c, { secret: 'test-bff', body: { session_token: 'cart_someoneelse' } })
    expect(wrong.statusCode).toBe(403)
    expect((await call(c, { secret: 'test-bff', orderId: 'order_other' })).statusCode).toBe(404)
    // a customer header that does not match the order is not a binding either
    expect((await call(c, { secret: 'test-bff', body: { session_token: undefined }, headers: { 'x-dr-customer-email': 'eve@example.com' } })).statusCode).toBe(403)
    expect(chargeOffSession).not.toHaveBeenCalled()
  })
  it('session token outside the window → 403', async () => {
    const r = await call(container(new Date(Date.now() - POST_PURCHASE_WINDOW_MS - 60_000)), { secret: 'test-bff' })
    expect(r).toMatchObject({ statusCode: 403, body: { code: 'post_purchase_window_closed' } })
    expect(chargeOffSession).not.toHaveBeenCalled()
  })
  it('valid secret + session token → charges once; a replay returns the same order without charging again', async () => {
    const c = container()
    const a = await call(c, { secret: 'test-bff' })
    expect(a.statusCode).toBe(200)
    expect(a.body).toMatchObject({ status: 'completed', charged_minor: 1299 }) // v5: Vesper order → downsell = 1 pouch of [02] Baseline, 12.99 one-time, free shipping (spec §11 P20)
    const b = await call(c, { secret: 'test-bff' })
    expect(b.body.order_id).toBe(a.body.order_id)
    expect(chargeOffSession).toHaveBeenCalledTimes(1)
    expect(chargeOffSession.mock.calls[0][0]).toMatchObject({ payment_method_ref: 'pm_1', amount_minor: 1299, idempotency_key: `pp:${ORDER}:pp-key-1` })
  })
  it('account flow: BFF-verified customer matching the order is accepted without a session token', async () => {
    const r = await call(container(), { secret: 'test-bff', body: { session_token: undefined, idempotency_key: 'pp-key-acct' }, headers: { 'x-dr-customer-email': 'ANA@example.com' } })
    expect(r.body.status).toBe('completed')
    expect(chargeOffSession).toHaveBeenCalledTimes(1)
  })
  it('binding helper: id match, email match (case-insensitive), nothing else', () => {
    const p = { customer_id: 'cus_1', email: 'ana@example.com', created_at: new Date() }
    expect(() => assertPostPurchaseBinding(p, undefined, { customer: { id: 'cus_1' } })).not.toThrow()
    expect(() => assertPostPurchaseBinding(p, CART, { session_token: CART })).not.toThrow()
    expect(() => assertPostPurchaseBinding(p, undefined, { session_token: CART })).toThrow()
    expect(() => assertPostPurchaseBinding(p, CART, {})).toThrow()
  })
})
