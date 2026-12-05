import { resetBrandRegistry } from '../brand'
import { buildFulfilmentOrder, fulfilmentProblems } from '../fulfilment/order'
import { classify, noneAdapter, supplyAdapter, adapterFor, type FulfilmentAdapter } from '../fulfilment/adapters'
import { applyOutcome, backoffMs, dispatch, drain, enqueue, requeue, MAX_ATTEMPTS, type OutboxRow, type OutboxStore } from '../fulfilment/outbox'
import { sign, verify } from '../fulfilment/signature'
import { applyShipmentNotice, shipmentProblems } from '../fulfilment/shipments'

const ENV = ['FULFILMENT_TARGET', 'FULFILMENT_TARGET_RITORA', 'DR_BRAND_REGISTRY_JSON', 'DR_BRAND_REGISTRY_FILE', 'SUPPLY_INGEST_URL', 'SUPPLY_INGEST_SECRET']
const saved: Record<string, string | undefined> = {}
beforeEach(() => { ENV.forEach(k => { saved[k] = process.env[k]; delete process.env[k] }); resetBrandRegistry() })
afterEach(() => { ENV.forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }); resetBrandRegistry() })

const order = {
  id: 'order_1', display_id: 7, email: 'a@b.c', customer_id: 'cus_1', currency_code: 'eur', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:00:05Z',
  total: 49.99, shipping_total: 0, discount_total: 0,
  metadata: { dr: { display_id: 'RIT-10007', market: 'es', payment_provider: 'stripe', payment_reference: 'pi_1', seller_entity: 'uk', total_minor: 4999, tax_included_minor: 454, offer: { purchase: 'subscription' }, subscription_id: 'sub_1' } },
  shipping_address: { first_name: 'A', last_name: 'B', address_1: 'C 1', city: 'Madrid', postal_code: '28001', country_code: 'ES' },
  items: [{ id: 'li_1', variant_sku: 'RIT-RELAX-POUCH-30', title: 'Relax', quantity: 2, unit_price: 16.66 }, { id: 'li_2', variant_sku: 'RIT-RELAX-POUCH-30', quantity: 1, unit_price: 16.67 }],
}

function memStore(): OutboxStore & { rows: OutboxRow[] } {
  const rows: OutboxRow[] = []; let n = 0
  return {
    rows,
    async findByExternalId(e) { return rows.find(r => r.external_id === e) ?? null },
    async create(r) { const row = { ...r, id: `r${++n}` }; rows.push(row); return row },
    async update(id, p) { const r = rows.find(x => x.id === id)!; Object.assign(r, p); return r },
    async due(now, limit) { return rows.filter(r => (r.status === 'pending' && r.next_attempt_at <= now) || r.status === 'held').slice(0, limit) },
  }
}
const fixed = (out: any): FulfilmentAdapter & { calls: number } => { const a: any = { target: 'supply', calls: 0, send: async () => { a.calls++; return out } }; return a }

describe('FulfilmentOrder', () => {
  it('maps a paid Medusa order to the Supply contract (brand channel, exact money, real payment reference)', () => {
    const f = buildFulfilmentOrder(order)
    expect(f).toMatchObject({ schema: 'dat.fulfilment_order.v1', external_id: 'medusa:order_1', brand: 'ritora', channel_key: 'ritora_dat_commerce', store_domain: 'dat-commerce:ritora', display_id: 'RIT-10007', currency: 'EUR', market: 'es', subscription_id: 'sub_1', total_minor: 4999, tax_included_minor: 454 })
    expect(f.payment).toEqual({ provider: 'stripe', reference: 'pi_1', seller_entity: 'uk' })
    expect(f.shipping_address.country_code).toBe('es')
    expect(f.lines.map(l => l.external_line_id)).toEqual(['li_1', 'li_2'])
    expect(f.lines.reduce((n, l) => n + l.qty * l.unit_minor, 0)).toBe(4999)
    expect(f.tags).toEqual(['dat-commerce', 'dr', 'subscription'])
    expect(JSON.stringify(f)).not.toMatch(/shopify/i)
    expect(fulfilmentProblems(f)).toEqual([])
  })
  it('flags renewals and unshippable orders', () => {
    const r = buildFulfilmentOrder({ ...order, metadata: { dr: { ...order.metadata.dr, is_renewal: true, renewal_index: 2 } } })
    expect(r.tags).toEqual(['dat-commerce', 'dr', 'subscription', 'renewal-2']); expect(r.is_renewal).toBe(true)
    expect(fulfilmentProblems(buildFulfilmentOrder({ ...order, shipping_address: { ...order.shipping_address, address_1: '' } }))).toContain('no shippable address')
  })
})

describe('signature', () => {
  it('signs and verifies within the window, rejects tampering, wrong secret and replays', () => {
    const now = 1_765_000_000_000, ts = Math.floor(now / 1000), body = '{"a":1}'
    const h = sign('s3cret', ts, body)
    expect(h).toMatch(/^sha256=[0-9a-f]{64}$/)
    expect(verify('s3cret', String(ts), body, h, now)).toBe(true)
    expect(verify('s3cret', String(ts), '{"a":2}', h, now)).toBe(false)
    expect(verify('other', String(ts), body, h, now)).toBe(false)
    expect(verify('s3cret', String(ts), body, h, now + 301_000)).toBe(false)
    expect(verify(undefined, String(ts), body, h, now)).toBe(false)
  })
})

describe('Supply adapter', () => {
  it('classifies Supply answers: 2xx/409 sent, 400/422 dead, 401/429/5xx retry', () => {
    expect(classify(201, { channel_order_id: 'co1', created: true })).toMatchObject({ kind: 'sent', response: { channel_order_id: 'co1' } })
    expect(classify(409, {})).toMatchObject({ kind: 'sent', response: { duplicate: true } })
    for (const s of [400, 422]) expect(classify(s, { error: 'x' }).kind).toBe('dead')
    for (const s of [401, 403, 408, 429, 500, 503]) expect(classify(s, 'x').kind).toBe('retry')
  })
  it('posts the signed contract with the idempotency key', async () => {
    let seen: any
    const fetchImpl: any = async (url: string, init: any) => { seen = { url, init }; return new Response(JSON.stringify({ channel_order_id: 'co1', created: true }), { status: 201 }) }
    const a = supplyAdapter({ url: 'https://supply.test/api/channel/ingest/dat-commerce', secret: 'k', fetchImpl, now: () => 1_765_000_000_000 })
    const f = buildFulfilmentOrder(order)
    expect(await a.send(f)).toMatchObject({ kind: 'sent' })
    expect(seen.url).toBe('https://supply.test/api/channel/ingest/dat-commerce')
    expect(seen.init.headers['idempotency-key']).toBe('medusa:order_1')
    expect(verify('k', seen.init.headers['x-dat-timestamp'], seen.init.body, seen.init.headers['x-dat-signature'], 1_765_000_000_000)).toBe(true)
    expect(JSON.parse(seen.init.body).external_id).toBe('medusa:order_1')
  })
  it('network errors and missing config are retried, never dropped', async () => {
    const boom: any = async () => { throw new Error('ECONNREFUSED') }
    expect(await supplyAdapter({ url: 'https://x', secret: 'k', fetchImpl: boom }).send(buildFulfilmentOrder(order))).toMatchObject({ kind: 'retry' })
    expect(await supplyAdapter({ url: '', secret: '' }).send(buildFulfilmentOrder(order))).toMatchObject({ kind: 'retry', error: expect.stringMatching(/not configured/) })
  })
  it('adapterFor follows the brand target: default none; FULFILMENT_TARGET=supply switches', () => {
    expect(adapterFor('ritora').target).toBe('none')
    process.env.FULFILMENT_TARGET = 'supply'; resetBrandRegistry()
    expect(adapterFor('ritora').target).toBe('supply')
    process.env.FULFILMENT_TARGET = 'shopify'; resetBrandRegistry()
    expect(() => adapterFor('ritora')).toThrow(/supply\|none/)
  })
})

describe('outbox', () => {
  const t0 = new Date('2026-12-05T10:00:00Z')
  it('enqueue is idempotent per external_id; a newer state replaces the payload', async () => {
    const s = memStore(); const f = buildFulfilmentOrder(order)
    await enqueue(s, f, 'order_1', 'supply', t0); await enqueue(s, f, 'order_1', 'supply', t0)
    expect(s.rows).toHaveLength(1)
    const newer = { ...f, updated_at: '2026-12-05T11:00:00.000Z', cancelled_at: '2026-12-05T11:00:00.000Z' }
    await enqueue(s, newer, 'order_1', 'supply', t0)
    expect(s.rows[0].payload.cancelled_at).toBe(newer.cancelled_at)
  })
  it('target none holds the order (kept, not sent); switching to supply sends held rows on the next drain', async () => {
    const s = memStore(); const row = await enqueue(s, buildFulfilmentOrder(order), 'order_1', 'none', t0)
    expect((await dispatch(s, row, noneAdapter, t0)).status).toBe('held')
    expect(await drain(s, () => noneAdapter, t0)).toEqual({ sent: 0, pending: 0, held: 1, dead: 0 })
    const ok = fixed({ kind: 'sent', response: { status: 201 } })
    expect(await drain(s, () => ok, t0)).toEqual({ sent: 1, pending: 0, held: 0, dead: 0 })
    expect(s.rows[0]).toMatchObject({ status: 'sent', target: 'supply', attempts: 1 })
    expect(await drain(s, () => ok, t0)).toEqual({ sent: 0, pending: 0, held: 0, dead: 0 })
    expect(ok.calls).toBe(1)
  })
  it('transient failures back off exponentially and give up to dead after MAX_ATTEMPTS', async () => {
    const s = memStore(); let row = await enqueue(s, buildFulfilmentOrder(order), 'order_1', 'supply', t0)
    const down = fixed({ kind: 'retry', error: 'supply 503' })
    row = await dispatch(s, row, down, t0)
    expect(row.status).toBe('pending'); expect(row.next_attempt_at.getTime() - t0.getTime()).toBe(60_000)
    expect(await drain(s, () => down, t0)).toEqual({ sent: 0, pending: 0, held: 0, dead: 0 }) // not due yet
    expect(backoffMs(2)).toBe(120_000); expect(backoffMs(30)).toBe(6 * 3600_000)
    expect(applyOutcome({ ...row, attempts: MAX_ATTEMPTS - 1 }, { kind: 'retry', error: 'x' }, t0)).toMatchObject({ status: 'dead' })
  })
  it('permanent refusals and unshippable orders go dead; requeue brings them back', async () => {
    const s = memStore()
    const bad = await enqueue(s, buildFulfilmentOrder({ ...order, id: 'order_2', shipping_address: { ...order.shipping_address, city: '' } }), 'order_2', 'supply', t0)
    const ok = fixed({ kind: 'sent', response: {} })
    expect((await dispatch(s, bad, ok, t0))).toMatchObject({ status: 'dead', last_error: expect.stringMatching(/not shippable/) })
    expect(ok.calls).toBe(0)
    const r = await enqueue(s, buildFulfilmentOrder(order), 'order_1', 'supply', t0)
    expect((await dispatch(s, r, fixed({ kind: 'dead', error: 'supply 422: unmapped sku' }), t0)).status).toBe('dead')
    expect((await requeue(s, 'medusa:order_1', t0)).status).toBe('pending')
  })
})

describe('Supply shipment notices', () => {
  const n = { external_id: 'medusa:order_1', shipment_id: 'shp_1', status: 'shipped' as const, carrier: 'CTT', tracking_numbers: ['EA123PT'] }
  it('validates', () => {
    expect(shipmentProblems(n)).toEqual([])
    expect(shipmentProblems({ ...n, external_id: 'x', status: 'lost' })).toHaveLength(2)
  })
  it('is idempotent, never regresses, and reports the first shipment once', () => {
    const a = applyShipmentNotice({ dr: { x: 1 } }, n)
    expect(a).toMatchObject({ changed: true, newlyShipped: true }); expect(a.metadata.dr).toEqual({ x: 1 }); expect(a.metadata.fulfilment.status).toBe('shipped')
    expect(applyShipmentNotice(a.metadata, n)).toMatchObject({ changed: false, newlyShipped: false })
    const d = applyShipmentNotice(a.metadata, { ...n, status: 'delivered' })
    expect(d).toMatchObject({ changed: true, newlyShipped: false }); expect(d.metadata.fulfilment.status).toBe('delivered')
    expect(applyShipmentNotice(d.metadata, n).changed).toBe(false)
    expect(applyShipmentNotice(d.metadata, { ...n, status: 'cancelled', tracking_numbers: [] }).metadata.fulfilment.status).toBe('unfulfilled')
  })
})
