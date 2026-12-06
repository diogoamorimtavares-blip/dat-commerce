import { readFileSync } from 'node:fs'
import { FORMULA_SKUS, formulaOfSku, validateOffer, type OfferVersion } from '../../../contracts/offer'
import { activeF2Products, activeSku, addonInActiveGeneration, isServable, servedOffer } from '../formula'
import { pickOfferVersion } from '../offers'
import { buildFulfilmentOrder } from '../fulfilment/order'

const file = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8'))
// the F2 versions that mirror a Formula 1 version: v6 relax / metabolism (now superseded by the v7 complementary packs) + the
// routine v6 and pp v2 (still served). v7 changes the composition only and is covered by complementary-packs.unit.spec.ts.
const served: OfferVersion[] = [...file.superseded_offers, ...file.offers.filter((o: OfferVersion) => o.version !== 7)]
const f1: OfferVersion[] = file.formula1_offers
const records = [...file.offers, ...file.superseded_offers, ...f1].map(o => ({ offer_id: o.offer_id, version: o.version, status: o.status, data: o }))
const current = (id: string, active: Set<any>) => pickOfferVersion(records, id, undefined, o => isServable(o, active))
const env = (v?: string) => (v === undefined ? {} : { RITORA_F2_ACTIVE: v }) as NodeJS.ProcessEnv

describe('Formula 2 (owner 2026-12-06: the pouches shipping from today are Formula 2)', () => {
  it('SKUs: one F1 and one F2 pouch SKU per product', () => {
    expect(FORMULA_SKUS).toEqual({ relax: { 1: 'RIT-RELAX-POUCH-30', 2: 'RIT-RELAX-POUCH-30-F2' }, metabolism: { 1: 'RIT-METAB-POUCH-30', 2: 'RIT-METAB-POUCH-30-F2' } })
    expect(formulaOfSku('RIT-METAB-POUCH-30-F2')).toEqual({ product: 'metabolism', generation: 2 })
    expect(formulaOfSku('RIT-SHIP-PROTECT')).toBeNull()
  })

  it('switch: unset = both ON (default); "none" / empty = off; a list switches products one by one', () => {
    expect([...activeF2Products(env())].sort()).toEqual(['metabolism', 'relax'])
    expect([...activeF2Products(env('none'))]).toEqual([])
    expect([...activeF2Products(env(''))]).toEqual([])
    expect([...activeF2Products(env(' Relax '))]).toEqual(['relax'])
  })

  it('served offers file: v6 / pp v2 are Formula 2 with the SAME terms as their Formula 1 versions', () => {
    expect(served.map(o => [o.offer_id, o.version, o.formula_generation])).toEqual([
      ['ritora-relax', 6, 2], ['ritora-metabolism', 6, 2], ['ritora-routine', 6, 2], ['ritora-pp-metabolism', 2, 2], ['ritora-pp-relax', 2, 2]])
    const toF1 = (o: OfferVersion) => JSON.parse(JSON.stringify(o).replace(/-F2"/g, '"'))
    for (const o of served) {
      expect(validateOffer(o)).toEqual([])
      const old = f1.find(x => x.offer_id === o.offer_id)!
      const { version: _a, formula_generation: _b, ...same } = toF1(o)
      const { version: _c, ...was } = old as any
      expect(same).toEqual(was) // prices, tiers, cadence, shipping, gifts, add-ons, post-purchase list: unchanged
    }
    // a Formula 2 version carrying a Formula 1 pack is refused
    const bad = structuredClone(served[0]); bad.tiers[0].one_time!.items[0].sku = 'RIT-RELAX-POUCH-30'
    expect(validateOffer(bad).join()).toMatch(/RIT-RELAX-POUCH-30 is Formula 1 in a Formula 2 version/)
  })

  it('serving: default → v7 packs (both products on) / every other v6; switched off → the latest Formula 1 version; per product; the routine and v7 need both', () => {
    const both = activeF2Products(env())
    expect(['ritora-relax', 'ritora-metabolism', 'ritora-routine', 'ritora-pp-relax'].map(id => current(id, both).version)).toEqual([7, 7, 6, 2])
    const none = activeF2Products(env('none'))
    expect(['ritora-relax', 'ritora-metabolism', 'ritora-routine', 'ritora-pp-relax'].map(id => current(id, none).version)).toEqual([5, 5, 4, 1])
    const relaxOnly = activeF2Products(env('relax'))
    expect(['ritora-relax', 'ritora-metabolism', 'ritora-routine', 'ritora-pp-relax', 'ritora-pp-metabolism'].map(id => current(id, relaxOnly).version)).toEqual([6, 5, 4, 2, 1])
    // an exact version (order / subscription snapshot) always resolves
    expect(pickOfferVersion(records, 'ritora-relax', 6).version).toBe(6)
    expect(pickOfferVersion(records, 'ritora-relax', 5).version).toBe(5)
  })

  it('the complement add-on is sold in the generation its own product is switched to (same prices)', () => {
    const relaxOnly = activeF2Products(env('relax'))
    const r6 = servedOffer(current('ritora-relax', relaxOnly), relaxOnly)
    expect(r6.addons!.map(a => [a.addon_id, a.sku, a.acquisition.price_minor, a.renewal?.price_minor])).toEqual([
      ['complement-metabolism', 'RIT-METAB-POUCH-30', 1360, 2499], ['shipping-protection', 'RIT-SHIP-PROTECT', 495, 495]])
    const m5 = servedOffer(current('ritora-metabolism', relaxOnly), relaxOnly)
    expect(m5.formula_generation).toBe(1)
    expect(m5.addons![0].sku).toBe('RIT-RELAX-POUCH-30-F2')
    expect(addonInActiveGeneration(served[0].addons![1], relaxOnly).sku).toBe('RIT-SHIP-PROTECT')
  })

  it('fulfilment: an F1 line (e.g. an F1 subscription renewing) ships as the active SKU, the sold SKU kept as ordered_sku', () => {
    const order = { id: 'o1', metadata: { dr: { display_id: 'RIT-1', market: 'es' } }, email: 'a@b.c', shipping_address: { address_1: 'x', city: 'y', postal_code: '1', country_code: 'es' },
      items: [{ id: 'l1', variant_sku: 'RIT-METAB-POUCH-30', quantity: 3, unit_price: 23.33 }, { id: 'l2', variant_sku: 'RIT-RELAX-POUCH-30-F2', quantity: 1, unit_price: 24.99 }] }
    const prev = process.env.RITORA_F2_ACTIVE
    try {
      delete process.env.RITORA_F2_ACTIVE // default: both on
      expect(buildFulfilmentOrder(order).lines.map(l => [l.sku, l.ordered_sku ?? null, l.qty])).toEqual([['RIT-METAB-POUCH-30-F2', 'RIT-METAB-POUCH-30', 3], ['RIT-RELAX-POUCH-30-F2', null, 1]])
      process.env.RITORA_F2_ACTIVE = 'none' // switched back: Formula 1 ships
      expect(buildFulfilmentOrder(order).lines.map(l => [l.sku, l.ordered_sku ?? null])).toEqual([['RIT-METAB-POUCH-30', null], ['RIT-RELAX-POUCH-30', 'RIT-RELAX-POUCH-30-F2']])
      expect(activeSku('RIT-SHIP-PROTECT')).toBe('RIT-SHIP-PROTECT')
    } finally { if (prev === undefined) delete process.env.RITORA_F2_ACTIVE; else process.env.RITORA_F2_ACTIVE = prev }
  })
})
