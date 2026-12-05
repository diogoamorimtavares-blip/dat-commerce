import { generateKey, hashKey, hashMatches, normaliseScopes, parseKey, presentedKey } from '../keys'
import { decodeCursor, encodeCursor, pageRows, parseParams, safeQuery } from '../params'
import { applyKeyBrands, rateCheck, resetRateLimits, toCsv } from '../http'
import { PLACEHOLDER_COSTS, computeOrderCost, pickCostConfig, shippingCostFor, validateCostConfig, type CostConfigRecord } from '../costs'
import {
  costFor, costRow, customerRows, dailySummaryRows, firstOrders, grossOf, isTestOrder, netExVatOf, orderRow, providerChargedOf, refundRows, sha256Email, upsellRow, type OrderFact,
} from '../rows'

// ---------- fixtures ----------
const cfgV1: CostConfigRecord = { brand: 'ritora', version: 1, status: 'active', effective_from: '2026-01-01T00:00:00Z', placeholder: true, source: 'PLACEHOLDER', data: PLACEHOLDER_COSTS }
const attribution = {
  attribution_id: 'att1', market: 'es', device: 'mobile', ad_id: 'ad_9', adset_id: 'as_9', campaign_id: 'cp_9', creative_id: 'RIT-RLX-ES-01',
  first_touch: { at: '2026-12-01T09:00:00Z', landing_path: '/relax', utm_source: 'facebook', utm_campaign: 'launch', fbclid: 'fbc1' },
  last_touch: { at: '2026-12-01T10:00:00Z', landing_path: '/relax?x', referrer: 'https://m.facebook.com/', utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'launch', utm_content: 'RIT-RLX-ES-01', utm_term: 't', fbc: 'fb.1.x', fbp: 'fb.1.y' },
}
function fact(id: string, at: string, o: Partial<OrderFact> & { meta?: any } = {}): OrderFact {
  const total = o.meta?.total_minor ?? 4999
  return {
    id, display_id: 1, created_at: new Date(at), email: 'Ana@Example.com', customer_id: 'cus_1', status: 'pending', top: {},
    items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3 }], total_minor: total, discount_minor: 0, shipping_minor: 0, tax_minor: Math.round(total / 11),
    payments: [{ provider_id: 'pp_stripe_stripe', amount_minor: total, captured: true, canceled: false }], refunds: [],
    ...o,
    meta: { brand: 'ritora', market: 'es', display_id: `RIT-${id}`, offer: { offer_id: 'ritora-relax', version: 3, tier_id: '2+1', purchase: 'subscription', snapshot: { post_purchase_offer_ids: ['ritora-metabolism'] } },
      funnel_id: 'ritora-funnel', funnel_version: 1, experiment: { arm: 'C_dr_pdp__dr_checkout', checkout_version: 'dr-onepage@1' }, attribution, attribution_id: 'att1',
      payment_provider: 'stripe', seller_entity: 'pt', total_minor: total, renewal_index: 0, is_renewal: false, payment_method_ref: 'cus|pm', ...(o.meta ?? {}) },
  }
}
// customer 1: subscription first order 49.99, its renewal 69.99 (off-session, no Medusa payment), a post-purchase upsell 19.99
const first = fact('o1', '2026-12-01T10:05:00Z')
const renewal = fact('o2', '2026-12-31T08:00:00Z', { payments: [], meta: { is_renewal: true, renewal_index: 1, subscription_id: 'sub1', total_minor: 6999, payment_reference: 'pi_r1' } })
const upsell = fact('o3', '2026-12-01T10:07:00Z', { payments: [], items: [{ sku: 'RIT-METAB-POUCH-30', qty: 1 }], meta: { post_purchase: true, parent_order_id: 'o1', is_renewal: false, total_minor: 1999, payment_reference: 'pi_u1', offer: { offer_id: 'ritora-metabolism', version: 1, tier_id: '1', purchase: 'subscription' } } })
// customer 2: one-time 74.99, half refunded on a later day; customer 3: test order (excluded upstream)
const oneTime = fact('o4', '2026-12-02T12:00:00Z', { customer_id: 'cus_2', email: 'b@example.com', refunds: [{ id: 'ref_1', amount_minor: 3000, created_at: new Date('2026-12-05T09:00:00Z'), source: 'payment' }], meta: { total_minor: 7499, offer: { offer_id: 'ritora-relax', version: 3, tier_id: '2+1', purchase: 'one_time' }, payment_provider: 'paypal', funnel_id: 'ritora-express', experiment: { arm: 'A', checkout_version: 'standard@1' } } })
const test = fact('o5', '2026-12-02T13:00:00Z', { customer_id: 'cus_3', top: { test: true }, meta: { test: true } })
const live = [first, renewal, upsell, oneTime]

describe('reporting keys', () => {
  it('generates prefixed keys, stores only a sha256, compares in constant time', () => {
    const g = generateKey()
    expect(g.key).toMatch(/^dcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/)
    expect(parseKey(g.key)?.prefix).toBe(g.prefix)
    expect(g.hash).toBe(hashKey(g.key)); expect(g.hash).not.toContain(g.key.slice(17))
    expect(hashMatches(g.key, g.hash)).toBe(true)
    expect(hashMatches(g.key + 'x', g.hash)).toBe(false)
    expect(hashMatches(g.key, '')).toBe(false)
    expect(parseKey('dcr_short')).toBeNull()
  })
  it('accepts Bearer, X-API-Key and Basic; query key only when explicitly enabled', () => {
    const { key } = generateKey()
    expect(presentedKey({ authorization: `Bearer ${key}` })).toBe(key)
    expect(presentedKey({ 'x-api-key': key })).toBe(key)
    expect(presentedKey({ authorization: `Basic ${Buffer.from(`reportslayer:${key}`).toString('base64')}` })).toBe(key)
    expect(presentedKey({ authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` })).toBe(key)
    expect(presentedKey({}, { api_key: key }, {})).toBeNull()
    expect(presentedKey({}, { api_key: key }, { REPORTING_ALLOW_QUERY_KEY: 'true' })).toBe(key)
  })
  it('scopes: read always, pii opt-in, unknown rejected', () => {
    expect(normaliseScopes(undefined)).toEqual(['read'])
    expect(normaliseScopes('pii')).toEqual(['read', 'pii'])
    expect(() => normaliseScopes(['admin'])).toThrow(/unknown scope/)
  })
  it('key brand restriction narrows or forbids', () => {
    const p = parseParams({}, new Date('2026-12-06T00:00:00Z'))
    const key: any = { brands: ['ritora'] }
    expect(applyKeyBrands(p, key).brands).toEqual(['ritora'])
    expect(() => applyKeyBrands({ ...p, brands: ['other'] }, key)).toThrow(/cannot read brand/)
    expect(applyKeyBrands(p, { brands: null } as any).brands).toBeNull()
  })
  it('rate limit: fixed one-minute window per key', () => {
    resetRateLimits()
    const t = Date.UTC(2026, 11, 6, 10, 0, 5)
    expect(rateCheck('k', 2, t).ok).toBe(true); expect(rateCheck('k', 2, t).ok).toBe(true)
    const third = rateCheck('k', 2, t); expect(third.ok).toBe(false); expect(third.resetSec).toBe(55)
    expect(rateCheck('other', 2, t).ok).toBe(true)
    expect(rateCheck('k', 2, t + 60_000).ok).toBe(true)
  })
})

describe('reporting params', () => {
  const now = new Date('2026-12-06T15:00:00Z')
  it('defaults to the last 30 UTC days inclusive', () => {
    const p = parseParams({}, now)
    expect(p.start_date).toBe('2026-11-07'); expect(p.end_date).toBe('2026-12-06')
    expect(p.end.toISOString()).toBe('2026-12-07T00:00:00.000Z')
    expect(p.include_test).toBe(false); expect(p.pii).toBe(false); expect(p.limit).toBe(1000); expect(p.envelope).toBe(true)
  })
  it('validates dates, limits, pagination and filters', () => {
    expect(() => parseParams({ start_date: '2026-13-01' }, now)).toThrow(/valid date|YYYY-MM-DD/)
    expect(() => parseParams({ start_date: '2026-12-05', end_date: '2026-12-01' }, now)).toThrow(/on or before/)
    expect(() => parseParams({ limit: '10001' }, now)).toThrow(/limit/)
    expect(() => parseParams({ cursor: 'x', page: '2' }, now)).toThrow(/either cursor or page/)
    expect(() => parseParams({ market: "es';drop" }, now)).toThrow(/invalid filter/)
    const p = parseParams({ start_date: '2026-12-01', end_date: '2026-12-01', brand: 'Ritora', market: 'es,fr', include_test: '1', envelope: '0', format: 'csv' }, now)
    expect(p.brands).toEqual(['ritora']); expect(p.markets).toEqual(['es', 'fr']); expect(p.include_test).toBe(true); expect(p.envelope).toBe(false); expect(p.format).toBe('csv')
  })
  it('cursor round trip + in-memory paging', () => {
    expect(decodeCursor(encodeCursor({ t: '2026-12-01T00:00:00.000Z', id: 'o1' }))).toEqual({ t: '2026-12-01T00:00:00.000Z', id: 'o1' })
    expect(() => decodeCursor('garbage')).toThrow(/cursor/)
    const rows = Array.from({ length: 5 }, (_, i) => i)
    const p1 = pageRows(rows, parseParams({ limit: '2' }, now)); expect(p1.rows).toEqual([0, 1]); expect(p1.next).toEqual({ o: 2 })
    const p3 = pageRows(rows, parseParams({ limit: '2', cursor: encodeCursor({ o: 4 }) }, now)); expect(p3.rows).toEqual([4]); expect(p3.next).toBeNull()
    expect(pageRows(rows, parseParams({ limit: '2', page: '2' }, now)).rows).toEqual([2, 3])
  })
  it('never echoes secrets in meta / audit', () => {
    expect(safeQuery({ api_key: 'dcr_x', start_date: '2026-12-01' })).toEqual({ start_date: '2026-12-01' })
  })
})

describe('order rows', () => {
  it('flat row with offer, funnel, checkout variant, attribution and hashed email only', () => {
    const r = orderRow(first, { firstOrderIds: new Set(['o1']) })
    expect(Object.keys(r).length).toBeLessThanOrEqual(60)
    expect(Object.values(r).every(v => v === null || ['string', 'number', 'boolean'].includes(typeof v))).toBe(true)
    expect(r).toMatchObject({
      order_id: 'o1', display_id: 'RIT-o1', date: '2026-12-01', brand: 'ritora', market: 'es', customer_id: 'cus_1', is_new_customer: true,
      offer_id: 'ritora-relax', offer_version: 3, tier_id: '2+1', purchase_type: 'subscription', funnel_id: 'ritora-funnel', checkout_variant: 'dr-onepage@1',
      is_renewal: false, renewal_index: 0, is_post_purchase: false, parent_order_id: null, gross_minor: 4999, gross: 49.99, net_minor: 4999, provider: 'stripe', seller_entity: 'pt',
      utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'launch', utm_content: 'RIT-RLX-ES-01', fbclid: null, has_fbc: true, has_fbp: true,
      ad_id: 'ad_9', adset_id: 'as_9', campaign_id: 'cp_9', creative_id: 'RIT-RLX-ES-01', landing_path: '/relax?x', first_touch_utm_source: 'facebook',
    })
    expect(r.email_sha256).toBe(sha256Email('ana@example.com')); expect(r).not.toHaveProperty('email')
    expect(orderRow(first, { pii: true }).email).toBe('Ana@Example.com')
  })
  it('renewal and upsell are their own rows, flagged; upsell is one-time with its parent', () => {
    expect(orderRow(renewal)).toMatchObject({ is_renewal: true, renewal_index: 1, subscription_id: 'sub1', purchase_type: 'subscription', gross_minor: 6999, provider_reference: 'pi_r1' })
    expect(orderRow(upsell)).toMatchObject({ is_post_purchase: true, parent_order_id: 'o1', purchase_type: 'one_time', is_renewal: false, gross_minor: 1999 })
    expect(isTestOrder(test)).toBe(true); expect(isTestOrder(first)).toBe(false)
    // acceptPostPurchase writes an idempotency map onto the PARENT's dr.post_purchase: the parent stays an acquisition order
    const parentAfterUpsell = { ...first, meta: { ...first.meta, post_purchase: { up1: 'o3' } } }
    expect(orderRow(parentAfterUpsell)).toMatchObject({ is_post_purchase: false, purchase_type: 'subscription', parent_order_id: null })
  })
  it('new customer = first acquisition order per customer (renewals/upsells never count)', () => {
    const f = firstOrders([renewal, upsell, first, oneTime])
    expect([...f.values()].map(x => x.id).sort()).toEqual(['o1', 'o4'])
  })
})

describe('no duplicate revenue: sums reconcile', () => {
  const sum = (rows: any[], k: string) => rows.reduce((n, r) => n + (r[k] ?? 0), 0)
  const orders = live.map(f => orderRow(f))
  const refunds = live.flatMap(refundRows)
  const daily = dailySummaryRows(live, live.flatMap(o => o.refunds.map(refund => ({ refund, order: o }))), [cfgV1], new Set(['o1', 'o4']))

  it('order gross == provider charges (captured checkout payments + off-session renewal / upsell charges)', () => {
    const charged = live.reduce((n, f) => n + providerChargedOf(f), 0)
    expect(sum(orders, 'gross_minor')).toBe(4999 + 6999 + 1999 + 7499)
    expect(sum(orders, 'gross_minor')).toBe(charged)
  })
  it('net = gross - refunds, and refunds rows sum to the refunded total', () => {
    expect(sum(refunds, 'amount_minor')).toBe(3000)
    expect(sum(orders, 'refunded_minor')).toBe(sum(refunds, 'amount_minor'))
    expect(sum(orders, 'net_minor')).toBe(sum(orders, 'gross_minor') - sum(refunds, 'amount_minor'))
    expect(refunds[0]).toMatchObject({ refund_id: 'ref_1', order_id: 'o4', date: '2026-12-05', provider: 'paypal', is_full_refund: false })
  })
  it('daily_summary totals == orders / refunds totals; refund lands on the refund date', () => {
    expect(sum(daily, 'gross_minor')).toBe(sum(orders, 'gross_minor'))
    expect(sum(daily, 'refunds_minor')).toBe(sum(refunds, 'amount_minor'))
    expect(sum(daily, 'net_minor')).toBe(sum(orders, 'net_minor'))
    expect(sum(daily, 'orders')).toBe(4)
    expect(sum(daily, 'renewals')).toBe(1); expect(sum(daily, 'upsell_orders')).toBe(1)
    expect(sum(daily, 'new_subscriptions')).toBe(1); expect(sum(daily, 'one_time_orders')).toBe(1); expect(sum(daily, 'new_customers')).toBe(2)
    const refundDay = daily.find(d => d.date === '2026-12-05')!
    expect(refundDay).toMatchObject({ orders: 0, gross_minor: 0, refunds_minor: 3000, net_minor: -3000, funnel_id: 'ritora-express' })
    expect(sum(daily, 'net_ex_vat_minor')).toBeCloseTo(live.reduce((n, f) => n + netExVatOf(f), 0), -1)
  })
  it('contribution = net ex VAT - costs, and daily contribution == per-order cost rows', () => {
    const costs = live.map(f => costRow(f, [cfgV1]))
    expect(sum(daily, 'total_cost_minor')).toBe(sum(costs, 'total_cost_minor'))
    expect(sum(daily, 'cogs_minor')).toBe(sum(costs, 'cogs_minor'))
    expect(Math.abs(sum(daily, 'contribution_minor') - sum(costs, 'contribution_minor'))).toBeLessThanOrEqual(live.length)
  })
  it('customers: LTV sums to all net revenue of the cohort, renewals + upsells included once', () => {
    const cust = customerRows(live, [{ id: 'sub1', brand: 'ritora', customer_id: 'cus_1', status: 'active' }], [cfgV1])
    expect(cust).toHaveLength(2)
    const c1 = cust.find(c => c.customer_id === 'cus_1')!
    expect(c1).toMatchObject({ first_order_id: 'o1', orders_count: 3, renewals_count: 1, upsell_orders: 1, gross_minor: 4999 + 6999 + 1999, ltv_minor: 13997, has_active_subscription: true, cohort_month: '2026-12', first_utm_campaign: 'launch' })
    expect(sum(cust, 'ltv_minor')).toBe(sum(orders, 'net_minor'))
    expect(c1.contribution_uses_placeholder_costs).toBe(true)
  })
})

describe('upsells', () => {
  const now = new Date('2026-12-06T00:00:00Z')
  it('accepted when a post-purchase child exists; declined after the window when inferred-offered; not offered without a saved method', () => {
    expect(upsellRow(first, [upsell], {}, ['ritora-metabolism'], now)).toMatchObject({ offered: true, offer_signal: 'inferred', status: 'accepted', accepted_count: 1, accepted_gross_minor: 1999, accepted_offer_ids: 'ritora-metabolism' })
    expect(upsellRow(oneTime, [upsell], {}, ['ritora-metabolism'], now)).toMatchObject({ status: 'declined', declined: true, accepted: false })
    const fresh = { ...oneTime, created_at: new Date(+now - 5 * 60_000) }
    expect(upsellRow(fresh, [], {}, ['ritora-metabolism'], now).status).toBe('pending')
    const noVault = { ...oneTime, meta: { ...oneTime.meta, payment_method_ref: undefined } }
    expect(upsellRow(noVault, [], {}, ['ritora-metabolism'], now)).toMatchObject({ offered: false, status: 'not_offered', offer_signal: 'none' })
    expect(upsellRow(fresh, [], { offered: { at: now, offer_ids: ['x'] }, declined: now }, [], now)).toMatchObject({ offer_signal: 'event', status: 'declined', offered_offer_ids: 'x' })
  })
})

describe('costs', () => {
  it('placeholder config is valid and prices an order deterministically', () => {
    expect(validateCostConfig(PLACEHOLDER_COSTS)).toEqual([])
    const c = computeOrderCost(cfgV1, { market: 'es', provider: 'stripe', gross_minor: 4999, items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3 }] })
    expect(c).toMatchObject({ cogs_minor: 600, packaging_minor: 60, fulfilment_minor: 180, shipping_cost_minor: 380, payment_fee_minor: Math.round(4999 * 0.015) + 25, cost_placeholder: true, cogs_complete: true })
    expect(c.total_cost_minor).toBe(600 + 60 + 180 + 380 + c.payment_fee_minor)
    expect(shippingCostFor(PLACEHOLDER_COSTS, 'fr', 8)).toBe(400)
    expect(shippingCostFor(PLACEHOLDER_COSTS, 'es', 12)).toBe(440)
  })
  it('unknown SKU falls back to default COGS and is reported', () => {
    const c = computeOrderCost(cfgV1, { market: 'es', provider: 'x', gross_minor: 1000, items: [{ sku: 'NEW', qty: 1 }] })
    expect(c.cogs_complete).toBe(false); expect(c.missing_cogs_skus).toEqual(['NEW']); expect(c.cogs_minor).toBe(200)
    expect(c.payment_fee_minor).toBe(Math.round(1000 * 0.0225) + 27)
  })
  it('picks the version effective at the order date', () => {
    const v2: CostConfigRecord = { ...cfgV1, version: 2, effective_from: '2026-12-15T00:00:00Z', placeholder: false, source: 'Finance', data: { ...PLACEHOLDER_COSTS, sku_cogs_minor: { 'RIT-RELAX-POUCH-30': 250 } } }
    expect(pickCostConfig([cfgV1, v2], 'ritora', new Date('2026-12-01'))!.version).toBe(1)
    expect(pickCostConfig([cfgV1, v2], 'ritora', new Date('2026-12-20'))!.version).toBe(2)
    expect(costRow(renewal, [cfgV1, v2])).toMatchObject({ cost_version: 2, cost_placeholder: false, cogs_minor: 750, cost_source: 'Finance' })
    expect(pickCostConfig([cfgV1], 'other', new Date())).toBeNull()
  })
  it('a provider-reported fee (payments ledger) replaces the modelled fee', () => {
    const withFee = { ...first, actual_fee_minor: 101 }
    const c = costFor(withFee, [cfgV1])!
    expect(c.payment_fee_minor).toBe(101); expect(c.fee_source).toBe('provider')
    expect(c.total_cost_minor).toBe(c.cogs_minor + c.packaging_minor + c.fulfilment_minor + c.shipping_cost_minor + 101)
  })
  it('rejects invalid configs', () => {
    expect(validateCostConfig({ ...PLACEHOLDER_COSTS, sku_cogs_minor: { A: 1.5 } }).join()).toMatch(/minor units/)
    expect(validateCostConfig({ ...PLACEHOLDER_COSTS, payment_fees: { stripe: { pct: 2, fixed_minor: 1 } } }).join()).toMatch(/fraction/)
  })
})

describe('csv', () => {
  it('escapes and guards against spreadsheet formula injection', () => {
    const csv = toCsv([{ a: 'x,y', b: '=HYPERLINK("x")', c: -5, d: null, e: true }])
    expect(csv).toBe('a,b,c,d,e\n"x,y","\'=HYPERLINK(""x"")",-5,,true\n')
  })
  it('gross helper prefers the recorded charge', () => {
    expect(grossOf({ ...first, total_minor: 1 })).toBe(4999)
  })
})
