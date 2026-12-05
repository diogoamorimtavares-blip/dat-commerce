import klaviyo, { buildKlaviyoEvent } from '../../subscribers/klaviyo'
import { _resetSubscribed, buildSubscribeJob, marketProfileProps, shouldSubscribe } from '../klaviyo'
import { trackingOf } from '../fulfilment/shipments'
import { checkoutStartedWithEmail } from '../events'
import { initialStockQuantity } from '../seed-ritora'

const ev: any = { event_id: 'purchase:order_1', name: 'Order Placed', occurred_at: '2026-12-05T10:00:00Z', brand: 'ritora', market: 'fr', locale: 'fr-FR', value_minor: 3999,
  customer: { id: 'c1', email: 'ana@example.com', marketing_consent: true } }

function mockFetch() {
  const calls: any[] = []; const real = global.fetch
  global.fetch = (async (...a: any[]) => { calls.push(a); return new Response('{}', { status: 202 }) }) as any
  return { calls, restore: () => { global.fetch = real } }
}
const run = (e: any) => (klaviyo as any)({ event: { data: e } })
const urls = (calls: any[]) => calls.map(c => c[0])

describe('klaviyo consent subscribe', () => {
  beforeEach(() => { _resetSubscribed(); process.env.KLAVIYO_PRIVATE_KEY = 'pk_x'; delete process.env.KLAVIYO_RITORA_LIST_ID })
  afterAll(() => { delete process.env.KLAVIYO_PRIVATE_KEY })

  it('consent true + email on Order Placed -> one bulk subscribe job on list UxfbmE with consented_at', async () => {
    const f = mockFetch()
    await run(ev)
    expect(urls(f.calls)).toEqual(['https://a.klaviyo.com/api/events/', 'https://a.klaviyo.com/api/profile-subscription-bulk-create-jobs/'])
    const body = JSON.parse(f.calls[1][1].body)
    expect(body.data.relationships.list.data.id).toBe('UxfbmE')
    expect(body.data.attributes.profiles.data[0].attributes).toEqual({ email: 'ana@example.com', subscriptions: { email: { marketing: { consent: 'SUBSCRIBED', consented_at: '2026-12-05T10:00:00Z' } } } })
    // idempotent: the same email is not re-submitted (e.g. Subscription Started right after Order Placed)
    await run({ ...ev, name: 'Subscription Started', event_id: 'subscribe:order_1' })
    expect(urls(f.calls).filter(u => u.includes('subscription'))).toHaveLength(1)
    f.restore()
  })
  it('list id from KLAVIYO_RITORA_LIST_ID', () => {
    process.env.KLAVIYO_RITORA_LIST_ID = 'L123'
    expect(buildSubscribeJob(ev).data.relationships.list.data.id).toBe('L123')
  })
  it('consent false / missing / truthy-but-not-true -> no subscribe job', async () => {
    const f = mockFetch()
    await run({ ...ev, customer: { ...ev.customer, marketing_consent: false } })
    await run({ ...ev, customer: { id: 'c1', email: 'ana@example.com' } })
    await run({ ...ev, customer: { ...ev.customer, marketing_consent: 'yes' } })
    expect(urls(f.calls).filter(u => u.includes('subscription'))).toHaveLength(0)
    f.restore()
  })
  it('test / controlled_test records -> nothing at all', async () => {
    const f = mockFetch()
    await run({ ...ev, test: true }); await run({ ...ev, controlled_test: true })
    expect(f.calls).toHaveLength(0)
    expect(shouldSubscribe({ ...ev, test: true })).toBe(false)
    f.restore()
  })
  it('no KLAVIYO_PRIVATE_KEY -> no-op', async () => {
    delete process.env.KLAVIYO_PRIVATE_KEY
    const f = mockFetch(); await run(ev); expect(f.calls).toHaveLength(0); f.restore()
  })
  it('non-order events never subscribe, even with consent', () => {
    expect(shouldSubscribe({ ...ev, name: 'Checkout Started' })).toBe(false)
    expect(shouldSubscribe({ ...ev, name: 'Order Fulfilled' })).toBe(false)
  })
})

describe('klaviyo profile + event properties', () => {
  it('Market / ritora_lang on the profile', () => {
    expect(marketProfileProps({ market: 'es', locale: 'es-ES' })).toEqual({ Market: 'ES', ritora_lang: 'es' })
    const k: any = buildKlaviyoEvent(ev)
    expect(k.data.attributes.profile.data.attributes.properties).toEqual({ Market: 'FR', ritora_lang: 'fr' })
  })
  it('Order Fulfilled carries tracking_url / tracking_number / carrier when the notice has them', () => {
    const t = trackingOf({ tracking_url: 'https://track.example/1Z9', tracking_numbers: ['1Z9', '1Z8'], carrier: 'CTT' })
    expect(t).toEqual({ url: 'https://track.example/1Z9', number: '1Z9', carrier: 'CTT' })
    const k: any = buildKlaviyoEvent({ ...ev, name: 'Order Fulfilled', tracking: t })
    expect(k.data.attributes.properties).toMatchObject({ tracking_url: 'https://track.example/1Z9', tracking_number: '1Z9', carrier: 'CTT' })
    expect(trackingOf({ tracking_numbers: [] })).toBeUndefined()
    const bare: any = buildKlaviyoEvent({ ...ev, name: 'Order Fulfilled' })
    expect(bare.data.attributes.properties).not.toHaveProperty('tracking_url')
  })
})

describe('Checkout Started with email', () => {
  const dr: any = { purchase_event_id: 'pe1', market: 'es', locale: 'es-ES', offer_id: 'ritora-relax', offer_version: 1, tier_id: 't1', purchase: 'subscription', checkout_url: 'https://ritora.shop/es/checkout', attribution: { attribution_id: 'a1' } }
  it('emitted once per session with the stable event_id and the email', () => {
    const e: any = checkoutStartedWithEmail(dr, 'ana@example.com', 'cus_1')
    expect(e).toMatchObject({ name: 'Checkout Started', event_id: 'pe1:cs', customer: { id: 'cus_1', email: 'ana@example.com', marketing_consent: false }, event_source_url: 'https://ritora.shop/es/checkout', attribution_id: 'a1' })
    expect(checkoutStartedWithEmail({ ...dr, checkout_started_identified: true }, 'ana@example.com')).toBeNull()
    expect(checkoutStartedWithEmail(dr, undefined)).toBeNull()
    expect(checkoutStartedWithEmail(null, 'ana@example.com')).toBeNull()
  })
  it('reaches Klaviyo as "Ritora Checkout Started" with the email; test sessions stay flagged', async () => {
    const k: any = buildKlaviyoEvent({ ...checkoutStartedWithEmail(dr, 'ana@example.com')!, occurred_at: 'x', brand: 'ritora' } as any)
    expect(k.data.attributes.metric.data.attributes.name).toBe('Ritora Checkout Started')
    expect(k.data.attributes.profile.data.attributes.email).toBe('ana@example.com')
    expect(k.data.attributes.unique_id).toBe('pe1:cs')
    expect(checkoutStartedWithEmail({ ...dr, test: true }, 'a@b.c')).toMatchObject({ test: true })
  })
})

describe('seed initial stock', () => {
  it('defaults to 0, reads a non-negative integer env', () => {
    expect(initialStockQuantity(undefined)).toBe(0); expect(initialStockQuantity('')).toBe(0)
    expect(initialStockQuantity('500')).toBe(500); expect(initialStockQuantity('-3')).toBe(0); expect(initialStockQuantity('abc')).toBe(0)
  })
})
