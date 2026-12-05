import { checkoutType, funnelDailyRows, sessionSteps, bumpValueOf, type CheckoutSessionFact, type UpsellOutcome } from '../funnel'
import { funnelStepRecord } from '../../funnel-events'
import {
  PLACEHOLDER_COSTS, SOURCED_COSTS, SOURCED_SEED_ACTOR, computeOrderCost, estimateItems, planSourcedCosts, provenanceOf, validateCostConfig, type CostConfigRecord,
} from '../costs'
import { costFor, costRow, dailySummaryRows, discountCodeOf, orderRow, type OrderFact } from '../rows'
import { discoveryDoc, PRODUCTION_BASE_URL, REPORTING_ENDPOINTS } from '../discovery'

const attribution = { attribution_id: 'a1', last_touch: { utm_source: 'facebook', utm_campaign: 'launch' } }
function session(id: string, at: string, o: Partial<CheckoutSessionFact> & { meta?: any } = {}): CheckoutSessionFact {
  return {
    cart_id: id, created_at: new Date(at), has_email: false, has_shipping_address: false, has_payment: false, order_id: null, step_events: [], submit_attempts: 0,
    funnel_checkout_variant: null, ...o,
    meta: { market: 'es', offer_id: 'ritora-relax', offer_version: 3, tier_id: '2+1', purchase: 'subscription', funnel_id: 'ritora-main', funnel_version: 2,
      experiment: { checkout_version: 'dr-onepage@1' }, attribution, bumps: [], purchase_event_id: `pe_${id}`, ...(o.meta ?? {}) },
  }
}
function order(id: string, o: Partial<OrderFact> & { meta?: any } = {}): OrderFact {
  return {
    id, display_id: 1, created_at: new Date('2026-12-01T10:00:00Z'), email: 'a@b.c', customer_id: 'cus_1', top: {},
    items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3, unit_minor: 1666 }], total_minor: 4999, discount_minor: 0, shipping_minor: 0, tax_minor: 455,
    payments: [{ provider_id: 'pp_stripe_stripe', amount_minor: 4999, captured: true, canceled: false }], refunds: [], ...o,
    meta: { brand: 'ritora', market: 'es', total_minor: 4999, offer: { offer_id: 'ritora-relax', version: 3, tier_id: '2+1', purchase: 'subscription' }, subscription_id: 'sub_1', payment_provider: 'stripe', ...(o.meta ?? {}) },
  }
}

describe('funnel_daily', () => {
  it('steps are monotone: a later step implies the earlier ones', () => {
    expect(sessionSteps(session('c', '2026-12-01T10:00:00Z'))).toEqual({ started: true, contact: false, shipping: false, payment: false, submit: false, ordered: false })
    expect(sessionSteps(session('c', '2026-12-01T10:00:00Z', { step_events: ['Checkout Submitted'], submit_attempts: 1 }))).toMatchObject({ contact: true, shipping: true, payment: true, submit: true, ordered: false })
    expect(sessionSteps(session('c', '2026-12-01T10:00:00Z', { order_id: 'o1' }))).toMatchObject({ shipping: true, payment: true, submit: true, ordered: true })
    expect(sessionSteps(session('c', '2026-12-01T10:00:00Z', { has_shipping_address: true }))).toMatchObject({ contact: true, shipping: true, payment: false })
  })
  it('checkout_type: express flag / variant > funnel > standard', () => {
    expect(checkoutType(session('c', '2026-12-01T00:00:00Z'))).toBe('funnel')
    expect(checkoutType(session('c', '2026-12-01T00:00:00Z', { meta: { express: true } }))).toBe('express')
    expect(checkoutType(session('c', '2026-12-01T00:00:00Z', { meta: { funnel_id: undefined, experiment: {} } }))).toBe('standard')
  })
  it('aggregates by session day × dims, with values and rates', () => {
    const s = [
      session('c1', '2026-12-01T10:00:00Z', { has_email: true, has_shipping_address: true, has_payment: true, step_events: ['Checkout Submitted'], submit_attempts: 2, order_id: 'o1', meta: { bumps: ['ritora-metabolism'] } }),
      session('c2', '2026-12-01T11:00:00Z', { has_email: true, has_shipping_address: true }),
      session('c3', '2026-12-01T12:00:00Z'),
      session('c4', '2026-12-01T13:00:00Z', { has_payment: true, step_events: ['Checkout Submitted'], submit_attempts: 1 }),
      session('c5', '2026-12-02T09:00:00Z', { order_id: 'o2', meta: { purchase: 'one_time', tier_id: '1' } }),
    ]
    const o1 = order('o1', { items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3, unit_minor: 1666 }, { sku: 'RIT-METAB-POUCH-30', qty: 1, bump: 'ritora-metabolism', unit_minor: 999 }], meta: { total_minor: 5998, promotion: { code: 'WELCOME10', discount_minor: 500 } } })
    const o2 = order('o2', { meta: { offer: { offer_id: 'ritora-relax', version: 3, tier_id: '1', purchase: 'one_time' }, subscription_id: undefined, total_minor: 2499 } })
    const ups = new Map<string, UpsellOutcome>([['o1', { offered: true, accepted: true, declined: false, accepted_gross_minor: 1999 }], ['o2', { offered: true, accepted: false, declined: true, accepted_gross_minor: 0 }]])
    const rows = funnelDailyRows(s, new Map([['o1', o1], ['o2', o2]]), ups, new Map([['o1', bumpValueOf(o1.items)], ['o2', 0]]))
    expect(rows).toHaveLength(2)
    const d1 = rows[0]
    expect(d1).toMatchObject({
      date: '2026-12-01', brand: 'ritora', market: 'es', funnel_id: 'ritora-main', funnel_version: 2, checkout_type: 'funnel', checkout_variant: 'dr-onepage@1',
      offer_id: 'ritora-relax', tier_id: '2+1', purchase_mode: 'subscription', utm_source: 'facebook', utm_campaign: 'launch',
      sessions: 4, checkout_started: 4, contact_submitted: 3, shipping_submitted: 3, payment_info_submitted: 2, submit_attempted: 2, submit_attempts: 3,
      orders: 1, order_value_minor: 5998, aov_minor: 5998, orders_with_bump: 1, bump_value_minor: 999, bump_take_rate: 1,
      discount_minor: 500, orders_with_discount: 1,
      pp_offered: 1, pp_accepted: 1, pp_declined: 0, pp_accepted_value_minor: 1999, pp_take_rate: 1, total_value_minor: 7997,
      subscriptions_started: 1, conversion_rate: 0.25, shipping_rate: 0.75, payment_info_rate: 0.5, submit_rate: 0.5, submit_to_order_rate: 0.5,
    })
    expect(rows[1]).toMatchObject({ date: '2026-12-02', purchase_mode: 'one_time', tier_id: '1', sessions: 1, orders: 1, subscriptions_started: 0, pp_declined: 1, pp_take_rate: 0, bump_take_rate: 0 })
    // no orders → rates over orders are null, not 0/0
    const empty = funnelDailyRows([session('c9', '2026-12-03T00:00:00Z')], new Map(), new Map())
    expect(empty[0]).toMatchObject({ sessions: 1, orders: 0, aov_minor: null, bump_take_rate: null, pp_take_rate: null, conversion_rate: 0 })
    for (const r of rows) expect(Object.keys(r).length).toBeLessThanOrEqual(60)
  })
  it('step events are warehouse rows keyed for idempotency and carry test flags', () => {
    const r = funnelStepRecord('Checkout Submitted', 'cart_1', { purchase_event_id: 'pe1', market: 'fr', funnel_id: 'f', funnel_version: 1, offer_id: 'o', tier_id: 't', purchase: 'one_time', test: true }, 'submit:k1')
    expect(r).toMatchObject({ event_id: 'pe1:submit:k1', name: 'Checkout Submitted', market: 'fr', order_id: null })
    expect(r.payload).toMatchObject({ cart_id: 'cart_1', funnel_id: 'f', test: true, offer: { offer_id: 'o', tier_id: 't', purchase: 'one_time' } })
  })
})

describe('discount fields (coupons stream, tolerant of absence)', () => {
  it('reads the code from the snapshot, else the Medusa promotion link, else null', () => {
    expect(discountCodeOf({ meta: {} })).toBeNull()
    expect(discountCodeOf({ meta: { promotion: { code: 'WELCOME10' } } })).toBe('WELCOME10')
    expect(discountCodeOf({ meta: { discount_code: 'A' }, promotion_codes: ['B'] })).toBe('A')
    expect(discountCodeOf({ meta: {}, promotion_codes: ['B', 'B', 'C'] })).toBe('B,C')
    const o = order('o1', { discount_minor: 300, promotion_codes: ['SPRING'] })
    expect(orderRow(o)).toMatchObject({ discount_code: 'SPRING', discount_minor: 300 })
    expect(Object.keys(orderRow(o, { pii: true })).length).toBeLessThanOrEqual(60)
  })
})

describe('cost provenance', () => {
  const sourced: CostConfigRecord = { brand: 'ritora', version: 2, status: 'active', effective_from: '2026-01-01T00:00:00Z', placeholder: true, source: 'S', data: SOURCED_COSTS }
  it('the sourced table validates and only COGS / manual_test are confirmed', () => {
    expect(validateCostConfig(SOURCED_COSTS)).toEqual([])
    expect(provenanceOf(SOURCED_COSTS, 'cogs_per_unit', 'RIT-RELAX-POUCH-30').status).toBe('confirmed')
    expect(provenanceOf(SOURCED_COSTS, 'packaging_per_order', 'es').status).toBe('estimate') // wildcard
    expect(provenanceOf(SOURCED_COSTS, 'payment_fee', 'stripe')).toMatchObject({ status: 'estimate', basis: 'published_rate', url: 'https://stripe.com/ie/pricing' })
    for (const p of ['stripe', 'paypal', 'airwallex']) expect(provenanceOf(SOURCED_COSTS, 'payment_fee', p).source).toMatch(/verify against your contract/)
    expect(estimateItems(SOURCED_COSTS)).toEqual(expect.arrayContaining(['packaging_per_order:default', 'fulfilment_per_order:default', 'shipping_cost_by_units:default', 'payment_fee:stripe', 'cogs_per_unit:*default']))
    expect(estimateItems(SOURCED_COSTS)).not.toContain('cogs_per_unit:RIT-RELAX-POUCH-30')
    // no provenance at all → every item is an estimate
    expect(estimateItems(PLACEHOLDER_COSTS).length).toBeGreaterThan(5)
  })
  it('rejects malformed provenance', () => {
    expect(validateCostConfig({ ...SOURCED_COSTS, provenance: { 'bogus:x': { status: 'sure', source: '', as_of: 'today' } } }).join(';'))
      .toMatch(/<component>:<key>.*status must be.*source required.*as_of/)
  })
  it('orders list the estimated items that priced them; a provider-reported fee is not an estimate', () => {
    const c = computeOrderCost(sourced, { market: 'es', provider: 'stripe', gross_minor: 4999, items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3 }] })
    expect(c.estimate_items.sort()).toEqual(['fulfilment_per_order:default', 'packaging_per_order:default', 'payment_fee:stripe', 'shipping_cost_by_units:default'])
    expect(c.payment_fee_minor).toBe(Math.round(4999 * 0.015) + 25)
    const withFee = costFor(order('o1', { actual_fee_minor: 100 }), [sourced])!
    expect(withFee.estimate_items).not.toContain('payment_fee:stripe')
    const row = costRow(order('o1'), [sourced])
    expect(row).toMatchObject({ cost_all_confirmed: false, cost_version: 2 })
    expect(row.cost_estimate_items).toMatch(/packaging_per_order:default/)
    const daily = dailySummaryRows([order('o1')], [], [sourced], new Set())
    expect(daily[0].estimate_cost_orders).toBe(1)
  })
  it('the sourced seed never overrides an owner-authored version', () => {
    expect(planSourcedCosts([]).apply).toBe(true)
    expect(planSourcedCosts([{ version: 1, created_by: 'system:seed' }]).apply).toBe(true)
    expect(planSourcedCosts([{ version: 1, created_by: SOURCED_SEED_ACTOR }])).toMatchObject({ apply: false, reason: 'already applied' })
    expect(planSourcedCosts([{ version: 1, created_by: 'system:seed' }, { version: 2, created_by: 'user_123' }]).apply).toBe(false)
    expect(planSourcedCosts([{ version: 2, created_by: 'user_123' }], true).apply).toBe(true)
  })
})

describe('discovery', () => {
  it('advertises the permanent production host and every endpoint incl. funnel_daily', () => {
    const d = discoveryDoc()
    expect(PRODUCTION_BASE_URL).toBe('https://medusa.datops.dev')
    expect(d.base_url).toBe('https://medusa.datops.dev/reporting/v1')
    expect(d.endpoints).toContain('/reporting/v1/funnel_daily')
    expect(d.endpoint_urls).toHaveLength(REPORTING_ENDPOINTS.length)
    expect(JSON.stringify(d)).not.toMatch(/staging|localhost|commerce\.datops/)
  })
})
