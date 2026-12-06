import { readFileSync } from 'node:fs'
import { validateOffer, isPostPurchaseOnly, type OfferVersion } from '../../../contracts/offer'
import { buildFulfilmentOrder } from '../fulfilment/order'
import { postPurchaseStep, postPurchaseTier } from '../post-purchase'
import { resolveTerms } from '../offers'
import { maskEmail } from '../order-summary'

const offers: OfferVersion[] = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8')).offers
const byId = (id: string) => offers.find(o => o.offer_id === id)!

describe('post-purchase steps', () => {
  it('upsell (step 0) = default tier, downsell (step 1+) = cheapest one-time tier', () => {
    expect(postPurchaseTier(byId('ritora-relax'), 0)!.tier_id).toBe('2+1')
    expect(postPurchaseTier(byId('ritora-relax'), 1)!.tier_id).toBe('1x')
    expect(postPurchaseTier(byId('ritora-relax'), 2)!.tier_id).toBe('1x')
  })
  it('displayed total is exactly what accept charges (one-time price + shipping)', () => {
    for (const o of offers) for (const i of [0, 1]) {
      const s = postPurchaseStep(o, i)!
      const t = resolveTerms(o, s.tier_id, 'one_time').acquisition
      expect(s.total_minor).toBe(t.price_minor + t.shipping_minor)
      expect(s.purchase).toBe('one_time')
    }
    // v3: Relax 3 pouches one-time €74.99 (free shipping) — the €49.99 subscription first-order price is never a post-purchase price
    expect(postPurchaseStep(byId('ritora-relax'), 0)).toMatchObject({ tier_id: '2+1', units: 3, total_minor: 7499, compare_at_minor: 11997 })
    expect(postPurchaseStep(byId('ritora-metabolism'), 1)).toMatchObject({ tier_id: '1x', units: 1, price_minor: 3999, shipping_minor: 0, total_minor: 3999 })
    expect(postPurchaseStep(byId('ritora-metabolism'), 1)!.compare_at_minor).toBeUndefined()
  })
  it('an offer with no one-time tier has no step', () => {
    const o = structuredClone(byId('ritora-relax')); for (const t of o.tiers) t.one_time = null
    expect(postPurchaseStep(o, 0)).toBeNull()
  })
  it('masks the email', () => { expect(maskEmail('diogo@example.com')).toBe('d***@example.com'); expect(maskEmail('')).toBe('') })
})

describe('P20 one-click post-purchase (owner spec §11, served offers v6 / pp v2)', () => {
  const steps = (parent: string) => byId(parent).post_purchase_offer_ids.map((id, i) => postPurchaseStep(byId(id), i, 'en')!)
  it('after a [01] Vesper order: 2 pouches of [02] Baseline at 29.99, decline → 1 pouch at 12.99; one-time, free shipping', () => {
    expect(byId('ritora-relax').post_purchase_offer_ids).toEqual(['ritora-pp-metabolism', 'ritora-pp-metabolism'])
    expect(steps('ritora-relax').map(s => [s.index, s.offer_id, s.tier_id, s.items, s.price_minor, s.shipping_minor, s.total_minor, s.purchase, s.title])).toEqual([
      [0, 'ritora-pp-metabolism', '2x', [{ sku: 'RIT-METAB-POUCH-30-F2', qty: 2 }], 2999, 0, 2999, 'one_time', '[02] Baseline — 2 pouches'],
      [1, 'ritora-pp-metabolism', '1x', [{ sku: 'RIT-METAB-POUCH-30-F2', qty: 1 }], 1299, 0, 1299, 'one_time', '[02] Baseline — 1 pouch'],
    ])
  })
  it('symmetric after a [02] Baseline order: 2 pouches of [01] Vesper at 29.99, downsell 1 pouch at 12.99', () => {
    expect(steps('ritora-metabolism').map(s => [s.offer_id, s.tier_id, s.items[0].sku, s.units, s.total_minor])).toEqual([
      ['ritora-pp-relax', '2x', 'RIT-RELAX-POUCH-30-F2', 2, 2999], ['ritora-pp-relax', '1x', 'RIT-RELAX-POUCH-30-F2', 1, 1299]])
    // no invented reference price: 2 × 12.99 = 25.98 is below 29.99, so no struck price
    expect(steps('ritora-metabolism')[0].compare_at_minor).toBeUndefined()
  })
  it('the routine has no post-purchase list; pp offers are valid, one-time only, and refused as anything else', () => {
    expect(byId('ritora-routine').post_purchase_offer_ids).toEqual([])
    for (const id of ['ritora-pp-relax', 'ritora-pp-metabolism']) {
      const o = byId(id)
      expect(isPostPurchaseOnly(o)).toBe(true); expect(validateOffer(o)).toEqual([])
      const bad = structuredClone(o); bad.tiers[0].subscription = structuredClone(byId('ritora-relax').tiers[0].subscription); bad.addons = structuredClone(byId('ritora-relax').addons)
      expect(validateOffer(bad).join()).toMatch(/one-time tiers only.*no add-ons/)
    }
  })
  it('v5 changes nothing else on the sellable offers: pack prices, cadence, shipping, bonuses as v4', () => {
    for (const id of ['ritora-relax', 'ritora-metabolism']) {
      const o = byId(id)
      expect(o.tiers.map(t => [t.tier_id, t.one_time!.price_minor, t.subscription!.acquisition.price_minor, t.subscription!.renewal.price_minor, t.subscription!.renewal.cadence_days])).toEqual([
        ['1x', 3999, 3299, 3799, 28], ['2+1', 7499, 4999, 6999, 28], ['3+2', 10999, 6799, 9999, 28]])
      expect(o.bonuses).toEqual([{ bonus_id: 'guide-routine', kind: 'digital_guide', first_order_only: true, tier_ids: ['2+1', '3+2'] }])
    }
  })
  it('the accepted add-on order ships in the parent parcel: ship_with_external_id + tags, no postage', () => {
    const f = buildFulfilmentOrder({ id: 'order_child', display_id: 9, email: 'a@b.c', currency_code: 'eur', created_at: '2026-12-06T10:00:00Z', total: 29.99, shipping_total: 0, discount_total: 0,
      metadata: { dr: { display_id: 'RIT-10009', market: 'es', post_purchase: true, one_off: true, is_renewal: false, parent_order_id: 'order_parent', parent_display_id: 'RIT-10008', offer: { offer_id: 'ritora-pp-metabolism', purchase: 'one_time' } } },
      shipping_address: { first_name: 'A', last_name: 'B', address_1: 'C 1', city: 'Madrid', postal_code: '28001', country_code: 'ES' },
      items: [{ id: 'li_1', variant_sku: 'RIT-METAB-POUCH-30', title: 'Ritora [02] Baseline', quantity: 2, unit_price: 14.995 }] })
    expect(f.ship_with_external_id).toBe('medusa:order_parent')
    expect(f.tags).toEqual(expect.arrayContaining(['post-purchase', 'ship-with:RIT-10008']))
    expect(f.shipping_minor).toBe(0)
    expect(buildFulfilmentOrder({ id: 'o', metadata: { dr: {} }, items: [], shipping_address: {} }).ship_with_external_id).toBeUndefined()
  })
})
