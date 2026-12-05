import { buildCapiPayload, default as capi } from '../../subscribers/meta-capi'
import klaviyo, { buildKlaviyoEvent } from '../../subscribers/klaviyo'
import { resolveTestMode, validTestToken, isFulfilmentExcluded, manualTestAllowed } from '../test-mode'

const base: any = { event_id: 'e1', name: 'Subscription Started', occurred_at: '2026-12-05T10:00:00Z', brand: 'ritora', market: 'es', locale: 'es-ES', value_minor: 6999,
  customer: { id: 'c1', email: 'A@b.c', phone: '+34 600 111 222', marketing_consent: true } }
const attribution = { last_touch: { fbc: 'fb.1.1.x', fbp: 'fb.1.2.y', landing_path: '/relax' }, client_ip_address: '203.0.113.9', client_user_agent: 'UA/1' }
const sha = (s: string) => require('node:crypto').createHash('sha256').update(s).digest('hex')

describe('capi payloads', () => {
  it('Subscription Started -> Subscribe WITHOUT value (revenue is on the Purchase only), shared event_id and full user_data', () => {
    const p: any = buildCapiPayload(base, attribution)
    expect(p.event_name).toBe('Subscribe'); expect(p.event_id).toBe('e1'); expect(p.custom_data.currency).toBe('EUR'); expect(p.custom_data).not.toHaveProperty('value')
    expect(p.user_data).toMatchObject({ em: [sha('a@b.c')], ph: [sha('34600111222')], fbc: 'fb.1.1.x', fbp: 'fb.1.2.y', client_ip_address: '203.0.113.9', client_user_agent: 'UA/1' })
  })
  it('user_data adds hashed fn/ln/zp/ct/country (normalised) and event_source_url is the checkout URL', () => {
    const p: any = buildCapiPayload({ ...base, event_source_url: 'https://ritora.shop/checkout', customer: { ...base.customer, first_name: ' Ana ', last_name: 'Prueba', postal_code: '28 001', city: 'Madrid!', country_code: 'ES' } }, attribution)
    expect(p.user_data).toMatchObject({ fn: [sha('ana')], ln: [sha('prueba')], zp: [sha('28001')], ct: [sha('madrid')], country: [sha('es')] })
    expect(p.event_source_url).toBe('https://ritora.shop/checkout')
  })
  it('Post Purchase Accepted -> its own Purchase: event_id purchase:<upsell order id>, upsell value only; ph omitted when absent', () => {
    const p: any = buildCapiPayload({ ...base, name: 'Post Purchase Accepted', order_id: 'order_up1', event_id: 'pp:order_1:k', value_minor: 1999, customer: { ...base.customer, phone: undefined } }, attribution)
    expect(p.event_name).toBe('Purchase'); expect(p.event_id).toBe('purchase:order_up1'); expect(p.custom_data.value).toBe(19.99); expect(p.user_data.ph).toBeUndefined()
  })
  it('renewals, failed payments, cancellations and retention events NEVER reach Meta (no flag can enable them)', async () => {
    const calls: any[] = []; const real = global.fetch; global.fetch = (async (...a: any[]) => { calls.push(a); return new Response('{}') }) as any
    Object.assign(process.env, { META_PIXEL_ID: 'p', META_CAPI_TOKEN: 't', META_CAPI_SEND_RENEWALS: 'true' })
    for (const name of ['Renewal Succeeded', 'Renewal Failed', 'Payment Failed', 'Subscription Cancelled', 'Subscription Paused', 'Subscription Resumed', 'Renewal Upcoming', 'Save Offer Accepted'])
      await (capi as any)({ event: { data: { ...base, name } }, container: { resolve: () => ({ listDrEventLogs: async () => [] }) } })
    expect(calls).toHaveLength(0)
    global.fetch = real; for (const k of ['META_PIXEL_ID', 'META_CAPI_TOKEN', 'META_CAPI_SEND_RENEWALS']) delete process.env[k]
  })
  it('test / controlled_test never reach Meta (test only with META_TEST_EVENT_CODE)', async () => {
    const calls: any[] = []; const real = global.fetch; global.fetch = (async (...a: any[]) => { calls.push(a); return new Response('{}') }) as any
    Object.assign(process.env, { META_PIXEL_ID: 'p', META_CAPI_TOKEN: 't' }); delete process.env.META_TEST_EVENT_CODE
    const run = (ev: any) => (capi as any)({ event: { data: { ...base, name: 'Order Placed', ...ev } }, container: { resolve: () => ({ listDrEventLogs: async () => [] }) } })
    await run({ test: true }); await run({ controlled_test: true }); expect(calls).toHaveLength(0)
    process.env.META_TEST_EVENT_CODE = 'TEST1'; await run({ test: true }); expect(calls).toHaveLength(1); expect(JSON.parse(calls[0][1].body).test_event_code).toBe('TEST1')
    await run({ controlled_test: true }); expect(calls).toHaveLength(1)
    global.fetch = real; for (const k of ['META_PIXEL_ID', 'META_CAPI_TOKEN', 'META_TEST_EVENT_CODE']) delete process.env[k]
  })
})

describe('klaviyo', () => {
  it('"Ritora <Event>" metric, idempotent unique_id; no-op without key; skips test records', async () => {
    const k: any = buildKlaviyoEvent({ ...base, name: 'Order Placed' })
    expect(k.data.attributes.metric.data.attributes.name).toBe('Ritora Order Placed'); expect(k.data.attributes.unique_id).toBe('e1'); expect(k.data.attributes.value).toBe(69.99)
    const pa: any = buildKlaviyoEvent({ ...base, name: 'Payment Action Required', action_url: 'https://ritora.shop/es/account/?payment_action=sub_1', payment_provider: 'stripe' } as any)
    expect(pa.data.attributes.properties).toMatchObject({ action_url: 'https://ritora.shop/es/account/?payment_action=sub_1', payment_provider: 'stripe' })
    const rf: any = buildKlaviyoEvent({ ...base, name: 'Refund Issued', refund: { refund_id: 're_1', amount_minor: 1500, full: false, source: 'admin' } } as any)
    expect(rf.data.attributes.properties).toMatchObject({ refund_amount: 15, refund_full: false })
    const calls: any[] = []; const real = global.fetch; global.fetch = (async (...a: any[]) => { calls.push(a); return new Response('{}', { status: 202 }) }) as any
    const run = (ev: any = {}) => (klaviyo as any)({ event: { data: { ...base, ...ev } } })
    delete process.env.KLAVIYO_PRIVATE_KEY; await run(); expect(calls).toHaveLength(0)
    process.env.KLAVIYO_PRIVATE_KEY = 'pk_x'; await run({ test: true }); await run({ controlled_test: true }); expect(calls).toHaveLength(0)
    await run({ customer: { ...base.customer, marketing_consent: false } }); expect(calls).toHaveLength(1); expect(calls[0][0]).toBe('https://a.klaviyo.com/api/events/'); expect(calls[0][1].headers.Authorization).toBe('Klaviyo-API-Key pk_x')
    global.fetch = real; delete process.env.KLAVIYO_PRIVATE_KEY
  })
})

describe('test-mode primitives', () => {
  afterEach(() => { delete process.env.DR_TEST_TOKEN })
  it('token compare is exact; unset secret never matches; wrong token throws 403', () => {
    expect(validTestToken('x')).toBe(false); process.env.DR_TEST_TOKEN = 'abc'
    expect(validTestToken('abc')).toBe(true); expect(validTestToken('abd')).toBe(false); expect(validTestToken('abcd')).toBe(false)
    expect(resolveTestMode({})).toBeNull(); expect(resolveTestMode({ headerToken: 'abc' })).toBe('test'); expect(resolveTestMode({ headerToken: 'abc', real: '1' })).toBe('controlled')
    expect(resolveTestMode({ flag: { token: 'abc', real: true } })).toBe('controlled')
    expect(() => resolveTestMode({ headerToken: 'zzz' })).toThrow(/invalid test token/)
  })
  it('fulfilment exclusion + manual_test gating', () => {
    expect(isFulfilmentExcluded({ metadata: { test: true } })).toBe(true); expect(isFulfilmentExcluded({ metadata: { controlled_test: true } })).toBe(true)
    expect(isFulfilmentExcluded({ metadata: { controlled_test: true, fulfilment_release: 'x' } })).toBe(false); expect(isFulfilmentExcluded({ metadata: { dr: {} } })).toBe(false)
    const prev = process.env.NODE_ENV; process.env.NODE_ENV = 'production'
    expect(manualTestAllowed(null)).toBe(false); expect(manualTestAllowed('controlled')).toBe(false); expect(manualTestAllowed('test')).toBe(true)
    process.env.NODE_ENV = prev
  })
})
