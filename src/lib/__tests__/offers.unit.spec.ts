import { readFileSync } from 'node:fs'
import { validateOffer, type OfferVersion } from '../../../contracts/offer'
import { allocateLines, resolveTerms, pickOfferVersion, vatIncluded, DrError } from '../offers'
import { bridgeShop, buildFulfilmentOrder, buildOrderCreateVariables } from '../shopify-bridge'
import { buildCapiPayload } from '../../subscribers/meta-capi'
import { saveOffersFor } from '../subscriptions'
import { enabledProviders, sellerEntity, successUrl } from '../entities'

const offers: OfferVersion[] = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8')).offers

describe('offers', () => {
  it('every seeded offer validates', () => { for (const o of offers) expect(validateOffer(o)).toEqual([]) })
  it('rejects cadence shorter than supply unless multi_user', () => {
    const bad = structuredClone(offers[0]); const t = bad.tiers.find(x => x.tier_id === '1x')!
    t.subscription!.renewal.cadence_days = 28
    expect(validateOffer(bad).join()).toMatch(/renews every 28d/)
  })
  it('resolves acquisition vs renewal blocks separately', () => {
    const t = resolveTerms(offers[0], '2+1', 'subscription')
    expect(t.acquisition.price_minor).toBe(4999); expect(t.renewal!.price_minor).toBe(6999); expect(t.multi_user).toBe(true)
    expect(resolveTerms(offers[0], '2+1', 'one_time').renewal).toBeNull()
  })
  it('allocates exact cents across units', () => {
    for (const [items, p] of [[[{ sku: 'A', qty: 3 }], 4999], [[{ sku: 'A', qty: 3 }, { sku: 'B', qty: 3 }], 9491], [[{ sku: 'A', qty: 1 }], 3299]] as const) {
      const lines = allocateLines(items as any, p)
      expect(lines.reduce((n, l) => n + l.qty * l.unit_minor, 0)).toBe(p)
    }
  })
  it('picks latest non-retired version', () => {
    const recs = [{ offer_id: 'x', version: 1, status: 'approved', data: 1 }, { offer_id: 'x', version: 2, status: 'provisional', data: 2 }, { offer_id: 'x', version: 3, status: 'retired', data: 3 }]
    expect(pickOfferVersion(recs, 'x')).toBe(2); expect(pickOfferVersion(recs, 'x', 1)).toBe(1)
    expect(() => pickOfferVersion(recs, 'y')).toThrow(DrError)
  })
  it('vat included', () => { expect(vatIncluded(5000, 10)).toBe(455) })
  it('save offers filtered by reason', () => { expect(saveOffersFor({}, 'too_expensive').map(o => o.kind)).toContain('discount_next') })
})

describe('bridge shop guard', () => {
  afterEach(() => { delete process.env.SHOPIFY_BRIDGE_SHOP })
  it('defaults to the Ritora store and refuses TuttiBear', () => {
    expect(bridgeShop()).toBe('bjfgfa-xk.myshopify.com')
    process.env.SHOPIFY_BRIDGE_SHOP = 'dv1bk5-h9.myshopify.com'
    expect(() => bridgeShop()).toThrow(/TuttiBear/)
  })
})

describe('bridge + capi payloads', () => {
  const order = { id: 'order_1', display_id: 7, email: 'a@b.c', created_at: '2026-12-05T10:00:00Z', total: 49.99, shipping_total: 0,
    metadata: { dr: { display_id: 'RIT-10007', payment_provider: 'stripe', payment_reference: 'pi_1', offer: { purchase: 'subscription' } } },
    shipping_address: { first_name: 'A', last_name: 'B', address_1: 'C 1', city: 'Madrid', postal_code: '28001', country_code: 'es' },
    items: [{ variant_sku: 'RIT-RELAX-POUCH-30', quantity: 2, unit_price: 16.66 }, { variant_sku: 'RIT-RELAX-POUCH-30', quantity: 1, unit_price: 16.67 }] }
  it('builds a paid, idempotent-tagged orderCreate payload whose total equals the charge', () => {
    const f = buildFulfilmentOrder(order); expect(f.external_id).toBe('medusa:order_1'); expect(f.total_minor).toBe(4999)
    const v: any = buildOrderCreateVariables(f)
    expect(v.order.financialStatus).toBe('PAID'); expect(v.options.sendReceipt).toBe(false)
    expect(v.order.tags[0]).toMatch(/^medusa-[0-9a-f]{20}$/)
    expect(v.order.transactions[0].amountSet.shopMoney.amount).toBe('49.99')
    const lines = v.order.lineItems.reduce((n: number, l: any) => n + l.quantity * Number(l.priceSet.shopMoney.amount), 0)
    expect(Math.round(lines * 100) + (v.order.shippingLines?.[0] ? Math.round(Number(v.order.shippingLines[0].priceSet.shopMoney.amount) * 100) : 0)).toBe(4999)
  })
  it('refuses an unshippable order', () => {
    const f = buildFulfilmentOrder({ ...order, shipping_address: { ...order.shipping_address, address_1: '' } })
    expect(() => buildOrderCreateVariables(f)).toThrow(/shippable/)
  })
  it('capi payload hashes email and carries event_id', () => {
    const p: any = buildCapiPayload({ event_id: 'e1', name: 'Order Placed', occurred_at: '2026-12-05T10:00:00Z', brand: 'ritora', market: 'es', locale: 'es-ES', customer: { id: 'c', email: 'A@b.c', marketing_consent: true }, value_minor: 4999 } as any, { last_touch: { fbc: 'fb.1', landing_path: '/x' } })
    expect(p.event_id).toBe('e1'); expect(p.event_name).toBe('Purchase'); expect(p.user_data.em[0]).toMatch(/^[0-9a-f]{64}$/); expect(p.custom_data.value).toBe(49.99)
  })
})

describe('provider entities + order + success url', () => {
  const keys = ['STRIPE_API_KEY', 'AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'DR_PAYMENT_PROVIDER_ORDER', 'DR_PAYMENT_ENTITY_STRIPE', 'DR_PAYMENT_ENTITY_AIRWALLEX', 'DR_PAYMENT_ENTITY_PAYPAL', 'DR_CHECKOUT_SUCCESS_URL']
  const saved: Record<string, string | undefined> = {}
  beforeEach(() => { keys.forEach(k => { saved[k] = process.env[k]; delete process.env[k] }) })
  afterEach(() => { keys.forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }) })
  it('boots with no keys: only manual_test', () => { expect(enabledProviders().map(p => p.id)).toEqual(['manual_test']) })
  it('default order stripe,airwallex,paypal; only configured providers; custom order respected', () => {
    Object.assign(process.env, { STRIPE_API_KEY: 'x', AIRWALLEX_CLIENT_ID: 'a', AIRWALLEX_API_KEY: 'b', PAYPAL_CLIENT_ID: 'c', PAYPAL_CLIENT_SECRET: 'd' })
    expect(enabledProviders().map(p => p.id)).toEqual(['stripe', 'airwallex', 'paypal', 'manual_test'])
    process.env.DR_PAYMENT_PROVIDER_ORDER = 'paypal, stripe'
    expect(enabledProviders().map(p => p.id)).toEqual(['paypal', 'stripe', 'manual_test'])
  })
  it('seller entity only accepts uk|hk (case-insensitive)', () => {
    process.env.DR_PAYMENT_ENTITY_STRIPE = 'UK'; process.env.DR_PAYMENT_ENTITY_PAYPAL = 'hk'; process.env.DR_PAYMENT_ENTITY_AIRWALLEX = 'pt'
    expect([sellerEntity('stripe'), sellerEntity('paypal'), sellerEntity('airwallex'), sellerEntity('manual_test')]).toEqual(['uk', 'hk', null, null])
  })
  it('success url appends the session token', () => {
    expect(successUrl('cart_1')).toBe('https://ritora.shop/checkout/success?session_token=cart_1')
    process.env.DR_CHECKOUT_SUCCESS_URL = 'https://x.test/thanks?a=1'; expect(successUrl('c 1')).toBe('https://x.test/thanks?a=1&session_token=c%201')
  })
  it('save offers: save-qty-1 is swap_product and first for too_much_product', () => {
    expect(saveOffersFor({}, 'too_much_product')[0]).toEqual({ save_offer_id: 'save-qty-1', kind: 'swap_product' })
  })
})
