import { readFileSync } from 'node:fs'
import { RITORA_CADENCE_DAYS, SHIPPING_PROTECTION_SKU, validateOffer, type OfferVersion } from '../../../contracts/offer'
import { bonusesFor, linesTotal, packRenewalLines, recurringLines, resolveAddons, splitByWeight, subscriptionLines, unitsOf } from '../addons'
import { renewalCharge } from '../promotions'
import { buildFulfilmentOrder } from '../fulfilment/order'
import { buildKlaviyoEvent } from '../../subscribers/klaviyo'
import { DrError } from '../offers'

const file = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8'))
const offers: OfferVersion[] = file.offers
const byId = (id: string) => offers.find(o => o.offer_id === id)!
/** relax / metabolism v6 (single-product packs), superseded by v7 but kept for their orders / subscriptions. */
const v6 = (id: string): OfferVersion => file.superseded_offers.find((o: OfferVersion) => o.offer_id === id)

// post-purchase-only offers (presentation 'post_purchase') are one-time steps, covered in post-purchase.unit.spec.ts
const sellable = offers.filter(o => o.presentation !== 'post_purchase')

describe('Ritora served offers (Formula 2: relax / metabolism v7 complementary packs, routine v6 — 2026-12-06)', () => {
  it('every tier of every offer renews every 28 days with the pack quantity (1/3/5); prices unchanged', () => {
    expect(Object.fromEntries(sellable.map(o => [o.offer_id, o.version]))).toEqual({ 'ritora-relax': 7, 'ritora-metabolism': 7, 'ritora-routine': 6 }) // served = Formula 2; relax / metabolism v7 = complementary packs (2026-12-06)
    for (const o of sellable) {
      expect(validateOffer(o)).toEqual([])
      expect(o.tiers.find(t => t.is_default)!.tier_id).toBe('2+1')
      for (const t of o.tiers) {
        const s = t.subscription!
        expect(s.renewal.cadence_days).toBe(RITORA_CADENCE_DAYS)
        expect(s.renewal.items).toEqual(s.acquisition.items) // renewal ships the SAME quantity as the pack bought
      }
    }
    const relax = byId('ritora-relax')
    const row = (tid: string) => { const t = relax.tiers.find(x => x.tier_id === tid)!; return [t.one_time!.price_minor, t.subscription!.acquisition.price_minor, t.subscription!.renewal.price_minor, t.one_time!.shipping_minor, t.subscription!.acquisition.shipping_minor, t.subscription!.renewal.items.reduce((n, i) => n + i.qty, 0)] }
    expect(row('1x')).toEqual([3999, 3299, 3799, 0, 0, 1]) // shipping always free (owner 2026-12-06)
    expect(row('2+1')).toEqual([7499, 4999, 6999, 0, 0, 3])
    expect(row('3+2')).toEqual([10999, 6799, 9999, 0, 0, 5])
  })
  it('add-ons: complement = the OTHER product (13.60 first order, 24.99 per refill from v5 — owner 2026-12-06; compare 39.99), protection 4.95; Routine has protection only', () => {
    expect(byId('ritora-relax').addons!.map(a => [a.addon_id, a.sku, a.acquisition.price_minor, a.renewal?.price_minor, a.recurring_on_subscription])).toEqual([
      ['complement-metabolism', 'RIT-METAB-POUCH-30-F2', 1360, 2499, true], ['shipping-protection', SHIPPING_PROTECTION_SKU, 495, 495, true]])
    expect(byId('ritora-metabolism').addons!.map(a => [a.addon_id, a.acquisition.price_minor, a.renewal?.price_minor])).toEqual([['complement-relax', 1360, 2499], ['shipping-protection', 495, 495]])
    expect(byId('ritora-metabolism').addons!.map(a => [a.addon_id, a.sku])).toEqual([['complement-relax', 'RIT-RELAX-POUCH-30-F2'], ['shipping-protection', SHIPPING_PROTECTION_SKU]])
    expect(byId('ritora-routine').addons!.map(a => a.addon_id)).toEqual(['shipping-protection'])
    expect(byId('ritora-relax').addons![0].acquisition.compare_at_minor).toBe(3999)
  })
  it('digital guide on 2+1 and 3+2 only, first order only', () => {
    for (const o of sellable) {
      expect(bonusesFor(o, '1x')).toEqual([])
      for (const t of ['2+1', '3+2']) expect(bonusesFor(o, t)).toEqual([expect.objectContaining({ kind: 'digital_guide', first_order_only: true })])
    }
  })
  it('shipping is always free: every tier, one-time and subscription, first order and renewals', () => {
    for (const o of sellable) for (const t of o.tiers) for (const b of [t.one_time!, t.subscription!.acquisition, t.subscription!.renewal]) expect(b.shipping_minor).toBe(0)
    for (const o of offers) for (const t of o.tiers) if (t.one_time) expect(t.one_time.shipping_minor).toBe(0) // post-purchase steps too
  })
  it('validator rejects a protection that is not one RIT-SHIP-PROTECT, and a recurring add-on without a renewal price', () => {
    const bad = structuredClone(byId('ritora-relax'))
    bad.addons![1].qty = 2; bad.addons![0].renewal = null
    expect(validateOffer(bad).join()).toMatch(/protection is one RIT-SHIP-PROTECT per order.*needs a renewal price|needs a renewal price.*protection/)
  })
})

describe('add-on resolution', () => {
  const relax = byId('ritora-relax')
  it('nothing is pre-selected: no ids → no add-ons', () => { expect(resolveAddons(relax, undefined, 'subscription')).toEqual([]) })
  it('duplicates collapse (one protection per order); unknown id → 422 addon_not_allowed', () => {
    expect(resolveAddons(relax, ['shipping-protection', 'shipping-protection'], 'one_time')).toHaveLength(1)
    expect(() => resolveAddons(byId('ritora-routine'), ['complement-relax'], 'subscription')).toThrow(DrError)
    try { resolveAddons(relax, ['nope'], 'subscription') } catch (e: any) { expect([e.code, e.status]).toEqual(['addon_not_allowed', 422]) }
  })
  it('add-ons recur only on subscriptions', () => {
    expect(resolveAddons(relax, ['complement-metabolism'], 'one_time')[0].recurring).toBe(false)
    expect(resolveAddons(relax, ['complement-metabolism'], 'subscription')[0].recurring).toBe(true)
  })
  it('recurring lines = pack + recurring add-ons; next payment sums every line (single-product pack, v6)', () => {
    const r = v6('ritora-relax').tiers.find(t => t.tier_id === '2+1')!.subscription!.renewal
    const lines = recurringLines(r, resolveAddons(v6('ritora-relax'), ['complement-metabolism', 'shipping-protection'], 'subscription'))
    expect(lines).toEqual([
      { sku: 'RIT-RELAX-POUCH-30-F2', qty: 3, renewal_price_minor: 6999, kind: 'pack' },
      { sku: 'RIT-METAB-POUCH-30-F2', qty: 1, renewal_price_minor: 2499, kind: 'addon', addon_id: 'complement-metabolism' },
      { sku: SHIPPING_PROTECTION_SKU, qty: 1, renewal_price_minor: 495, kind: 'addon', addon_id: 'shipping-protection' },
    ])
    expect(linesTotal(lines)).toBe(6999 + 2499 + 495); expect(unitsOf(lines)).toBe(4) // protection is not a pouch
    expect(renewalCharge({ renewal_price_minor: 6999, shipping_minor: 0, lines }, 1).amount_minor).toBe(9993)
  })
  it('routine pack splits per SKU, cent-exact', () => {
    const r = byId('ritora-routine').tiers.find(t => t.tier_id === '1x')!.subscription!.renewal
    const p = packRenewalLines(r); expect(p.map(l => l.sku)).toEqual(['RIT-RELAX-POUCH-30-F2', 'RIT-METAB-POUCH-30-F2']); expect(linesTotal(p)).toBe(r.price_minor)
  })
  it('splitByWeight is exact', () => {
    for (const [t, w] of [[7853, [6999, 1360, 495]], [100, [1, 1, 1]], [0, [5, 5]]] as const) expect(splitByWeight(t, [...w]).reduce((a, b) => a + b, 0)).toBe(t)
  })
})

describe('existing subscription records are never silently changed', () => {
  // a record created before 2026-12-06: monthly (30 d), no stored lines
  const legacy = { renewal_price_minor: 6999, shipping_minor: 0, items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3 }], cadence_days: 30, lines: null }
  it('charges exactly items × renewal_price_minor (no add-on, no cadence change)', () => {
    expect(renewalCharge(legacy, 1).amount_minor).toBe(6999)
    expect(subscriptionLines(legacy)).toEqual([{ sku: 'RIT-RELAX-POUCH-30', qty: 3, renewal_price_minor: 6999, kind: 'pack' }])
    expect(legacy.cadence_days).toBe(30)
  })
})

describe('service lines + events', () => {
  it('shipping protection is on the order but never sent to the warehouse', () => {
    const f = buildFulfilmentOrder({ id: 'order_1', display_id: 1, email: 'a@b.c', created_at: '2026-12-06T00:00:00Z', currency_code: 'eur', total: 63.54, shipping_total: 0,
      metadata: { dr: { display_id: 'RIT-1', offer: { purchase: 'subscription' } } }, shipping_address: { address_1: 'x', city: 'y', postal_code: '1', country_code: 'es' },
      items: [{ id: 'i1', variant_sku: 'RIT-RELAX-POUCH-30', quantity: 3, unit_price: 16.66 }, { id: 'i2', variant_sku: SHIPPING_PROTECTION_SKU, quantity: 1, unit_price: 4.95 }] })
    // only Formula 2 is produced: an F1 line ships as the active F2 SKU, the sold SKU is kept as ordered_sku
    expect(f.lines.map(l => [l.sku, l.ordered_sku])).toEqual([['RIT-RELAX-POUCH-30-F2', 'RIT-RELAX-POUCH-30']])
  })
  it('Klaviyo event carries every line and the recurring total', () => {
    const ev: any = buildKlaviyoEvent({ event_id: 'e', name: 'Order Placed', occurred_at: '2026-12-06T00:00:00Z', brand: 'ritora', market: 'es', locale: 'es-ES', customer: { id: 'c', email: 'a@b.c', marketing_consent: false },
      value_minor: 6854, recurring_total_minor: 8854, cadence_days: 28,
      items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3, unit_minor: 1666, kind: 'pack', recurring: true }, { sku: 'RIT-METAB-POUCH-30', qty: 1, unit_minor: 1360, kind: 'addon', addon_id: 'complement-metabolism', recurring: true }] } as any)
    const p = ev.data.attributes.properties
    expect(p.recurring_total).toBe(88.54); expect(p.cadence_days).toBe(28); expect(p.items).toHaveLength(2)
  })
})
