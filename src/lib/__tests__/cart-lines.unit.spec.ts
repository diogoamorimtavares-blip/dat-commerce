import { readFileSync } from 'node:fs'
import { SHIPPING_PROTECTION_SKU, type OfferVersion } from '../../../contracts/offer'
import { MAX_LINE_QTY, MAX_SESSION_LINES } from '../../../contracts/store-api'
import { linesTotal, recurringLines, resolveAddons, unitsOf } from '../addons'
import { mergeLines, normalizeLineInputs, orderShipping, planMixedCart, type SessionLine } from '../cart-lines'
import { allocateLines, DrError, resolveTerms } from '../offers'
import { renewalCharge } from '../promotions'

// pinned to the single-product packs (relax / metabolism v6, superseded by the v7 complementary packs but still resolvable);
// a mixed cart holding a v7 complementary pack is covered in complementary-packs.unit.spec.ts
const file = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8'))
const offers: OfferVersion[] = [...file.superseded_offers, ...file.offers.filter((o: OfferVersion) => o.version !== 7)]
const byId = (id: string) => offers.find(o => o.offer_id === id)!
const VESPER = 'RIT-RELAX-POUCH-30-F2', BASELINE = 'RIT-METAB-POUCH-30-F2'

let n = 0
const line = (offer_id: string, tier_id: string, purchase: 'one_time' | 'subscription', qty = 1, offer = byId(offer_id)): SessionLine & { offer: OfferVersion } =>
  ({ line_index: n++, offer_id, offer_version: offer.version, tier_id, purchase, qty, offer })
const plan = (ls: (SessionLine & { offer: OfferVersion })[], addons: string[] = []) => planMixedCart(ls.map((l, i) => ({ ...l, line_index: i })), addons)
const goods = (p: ReturnType<typeof planMixedCart>) => p.lines.reduce((s, l) => s + l.qty * l.unit_minor, 0)
const code = (fn: () => unknown) => { try { fn() } catch (e) { return e instanceof DrError ? [e.code, e.status] : String(e) } return null }
/** A copy of an offer with a few terms changed (shipping fee / cadence / brand) — for the order-level rules today's offers never hit. */
function variant(o: OfferVersion, patch: { shipping?: number; renewShipping?: number; cadence?: number; brand?: string; id?: string }): OfferVersion {
  const c: OfferVersion = JSON.parse(JSON.stringify(o))
  if (patch.id) c.offer_id = patch.id
  if (patch.brand) c.brand = patch.brand as any
  for (const t of c.tiers) {
    if (patch.shipping !== undefined) { if (t.one_time) t.one_time.shipping_minor = patch.shipping; if (t.subscription) t.subscription.acquisition.shipping_minor = patch.shipping }
    if (t.subscription && patch.renewShipping !== undefined) t.subscription.renewal.shipping_minor = patch.renewShipping
    if (t.subscription && patch.cadence !== undefined) t.subscription.renewal.cadence_days = patch.cadence
  }
  return c
}

describe('mixed cart: request lines', () => {
  it('validates shape, qty and size; qty defaults to 1', () => {
    expect(normalizeLineInputs([{ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription' }])).toEqual([{ offer_id: 'ritora-relax', tier_id: '3+2', purchase: 'subscription', qty: 1 }])
    expect(normalizeLineInputs([{ offer_id: 'a', tier_id: '1x', purchase: 'one_time', qty: 2, offer_version: 6 }])[0]).toMatchObject({ qty: 2, offer_version: 6 })
    for (const bad of [[], null, 'x', [{}], [{ offer_id: 'a', tier_id: '1x', purchase: 'monthly', qty: 1 }], [{ offer_id: 'a', tier_id: '1x', purchase: 'one_time', qty: 0 }],
      [{ offer_id: 'a', tier_id: '1x', purchase: 'one_time', qty: 1.5 }], [{ offer_id: 'a', tier_id: '1x', purchase: 'one_time', qty: MAX_LINE_QTY + 1 }], [{ offer_id: 'a', tier_id: '1x', purchase: 'one_time', qty: 1, offer_version: -1 }],
      Array.from({ length: MAX_SESSION_LINES + 1 }, () => ({ offer_id: 'a', tier_id: '1x', purchase: 'one_time', qty: 1 }))])
      expect(code(() => normalizeLineInputs(bad))).toEqual(['invalid_lines', 422])
  })
  it('merges the same offer@version + tier + purchase (qty summed, first-seen order); different purchase types stay separate', () => {
    const m = mergeLines([
      { offer_id: 'ritora-relax', offer_version: 6, tier_id: '2+1', purchase: 'one_time' as const, qty: 1 },
      { offer_id: 'ritora-metabolism', offer_version: 6, tier_id: '1x', purchase: 'subscription' as const, qty: 1 },
      { offer_id: 'ritora-relax', offer_version: 6, tier_id: '2+1', purchase: 'one_time' as const, qty: 2 },
      { offer_id: 'ritora-relax', offer_version: 6, tier_id: '2+1', purchase: 'subscription' as const, qty: 1 },
    ])
    expect(m.map(l => [l.line_index, l.offer_id, l.purchase, l.qty])).toEqual([[0, 'ritora-relax', 'one_time', 3], [1, 'ritora-metabolism', 'subscription', 1], [2, 'ritora-relax', 'subscription', 1]])
    expect(code(() => mergeLines(Array.from({ length: 3 }, () => ({ offer_id: 'a', offer_version: 1, tier_id: '1x', purchase: 'one_time' as const, qty: 8 }))))).toEqual(['invalid_lines', 422])
  })
})

describe('mixed cart: pricing (each line = its single-offer price × qty)', () => {
  it('one line is priced exactly like the single-offer session of that offer / tier / purchase', () => {
    for (const o of offers.filter(x => x.presentation !== 'post_purchase')) for (const t of o.tiers) for (const purchase of ['one_time', 'subscription'] as const) {
      const p = plan([line(o.offer_id, t.tier_id, purchase)], ['shipping-protection'])
      const terms = resolveTerms(o, t.tier_id, purchase)
      const addons = resolveAddons(o, ['shipping-protection'], purchase)
      const single = [...allocateLines(terms.acquisition.items, terms.acquisition.price_minor), ...allocateLines([{ sku: SHIPPING_PROTECTION_SKU, qty: 1 }], 495)]
      expect(p.lines.map(l => [l.sku, l.qty, l.unit_minor, l.recurring])).toEqual(single.map((l, i) => [l.sku, l.qty, l.unit_minor, i < single.length - 1 ? purchase === 'subscription' : purchase === 'subscription']))
      expect(p.shipping_minor).toBe(terms.acquisition.shipping_minor)
      expect(p.recurring.map(r => [r.sku, r.qty, r.renewal_price_minor, r.kind])).toEqual(terms.renewal ? recurringLines(terms.renewal, addons).map(r => [r.sku, r.qty, r.renewal_price_minor, r.kind]) : [])
      expect(p.renewal?.cadence_days ?? null).toBe(terms.renewal?.cadence_days ?? null)
      expect(p.purchase).toBe(purchase)
    }
  })

  it('2 products × different packs (one-time): both packs, pack prices, free shipping, ONE guide, nothing recurs', () => {
    const p = plan([line('ritora-relax', '3+2', 'one_time'), line('ritora-metabolism', '1x', 'one_time')])
    expect(p.cart.map(c => [c.offer_id, c.tier_id, c.qty, c.units, c.unit_minor, c.total_minor, c.recurring])).toEqual([['ritora-relax', '3+2', 1, 5, 10999, 10999, false], ['ritora-metabolism', '1x', 1, 1, 3999, 3999, false]])
    expect(goods(p)).toBe(10999 + 3999)
    expect(p.shipping_minor).toBe(0)
    expect(p.gifts.map(g => g.bonus_id)).toEqual(['guide-routine']) // the 3+2 line's tier rule
    expect(p.renewal).toBeNull(); expect(p.recurring).toEqual([]); expect(p.purchase).toBe('one_time'); expect(p.primary_subscription).toBeNull()
    expect(unitsOf(p.lines)).toBe(6)
  })

  it('owner example: Vesper 3+2 subscription ×1 + Baseline 2+1 one-time ×2 + protection → 222.92 today, 104.94 every 28 days', () => {
    const p = plan([line('ritora-relax', '3+2', 'subscription', 1), line('ritora-metabolism', '2+1', 'one_time', 2)], ['shipping-protection'])
    expect(p.cart.map(c => [c.line_index, c.offer_id, c.tier_id, c.purchase, c.qty, c.units, c.unit_minor, c.total_minor, c.renewal_total_minor, c.compare_at_minor])).toEqual([
      [0, 'ritora-relax', '3+2', 'subscription', 1, 5, 6799, 6799, 9999, 10999], // compare = the same pack's one-time price
      [1, 'ritora-metabolism', '2+1', 'one_time', 2, 6, 7499, 14998, null, undefined],
    ])
    expect(goods(p)).toBe(6799 + 14998 + 495)
    expect(p.shipping_minor).toBe(0)
    // the pack lines of each cart line add up to its total, cent-exact
    for (const c of p.cart) expect(p.lines.filter(l => l.line_index === c.line_index).reduce((s, l) => s + l.qty * l.unit_minor, 0)).toBe(c.total_minor)
    expect(p.lines.filter(l => l.line_index === 1).map(l => [l.sku, l.qty, l.unit_minor])).toEqual([[BASELINE, 4, 2500], [BASELINE, 2, 2499]])
    // protection once, resolved on the subscription line's offer → recurs
    const prot = p.lines.filter(l => l.sku === SHIPPING_PROTECTION_SKU)
    expect(prot).toEqual([expect.objectContaining({ qty: 1, unit_minor: 495, kind: 'addon', addon_id: 'shipping-protection', recurring: true, offer_id: 'ritora-relax' })])
    // ONLY the subscription line (+ recurring add-on) renews
    expect(p.recurring.map(r => [r.sku, r.qty, r.renewal_price_minor, r.kind, r.line_index ?? null])).toEqual([[VESPER, 5, 9999, 'pack', 0], [SHIPPING_PROTECTION_SKU, 1, 495, 'addon', null]])
    expect(p.renewal).toEqual({ items: [{ sku: VESPER, qty: 5 }], price_minor: 9999, shipping_minor: 0, cadence_days: 28, multi_user: true })
    expect(renewalCharge({ renewal_price_minor: p.renewal!.price_minor, shipping_minor: p.renewal!.shipping_minor, lines: p.recurring }, 1).amount_minor).toBe(10494)
    expect(p.gifts.map(g => g.bonus_id)).toEqual(['guide-routine']) // both lines qualify: one guide per order
    expect(p.purchase).toBe('subscription'); expect(p.primary_subscription).toMatchObject({ offer_id: 'ritora-relax', tier_id: '3+2', line_index: 0 })
    expect(p.lines.filter(l => l.line_index === 1).every(l => !l.recurring)).toBe(true)
  })

  it('qty > 1 on a subscription line: qty × acquisition today, qty × renewal at every renewal', () => {
    const p = plan([line('ritora-relax', '1x', 'subscription', 3)])
    expect(goods(p)).toBe(3 * 3299)
    expect(p.recurring).toEqual([{ sku: VESPER, qty: 3, renewal_price_minor: 3 * 3799, kind: 'pack', line_index: 0, offer_id: 'ritora-relax', offer_version: 6, tier_id: '1x' }])
    expect(p.cart[0]).toMatchObject({ qty: 3, units: 3, unit_minor: 3299, total_minor: 9897, renewal_total_minor: 11397, compare_at_minor: 11997 })
    expect(p.gifts).toEqual([]) // 1x earns no guide
  })

  it('two subscription lines: one renewal (cadence 28) summing both; record items merge by SKU', () => {
    const p = plan([line('ritora-relax', '2+1', 'subscription'), line('ritora-routine', '1x', 'subscription', 2), line('ritora-metabolism', '1x', 'one_time')], ['complement-metabolism', 'shipping-protection'])
    expect(goods(p)).toBe(4999 + 2 * 5499 + 3999 + 1360 + 495)
    expect(linesTotal(p.recurring)).toBe(6999 + 2 * 6499 + 2499 + 495)
    expect(p.renewal!.items).toEqual([{ sku: VESPER, qty: 5 }, { sku: BASELINE, qty: 2 }])
    expect(p.renewal!.price_minor).toBe(6999 + 2 * 6499) // packs only (the record's renewal_price_minor)
    expect(p.recurring.filter(r => r.kind === 'addon').map(r => [r.addon_id, r.renewal_price_minor])).toEqual([['complement-metabolism', 2499], ['shipping-protection', 495]])
  })

  it('add-ons are order-level, once each: protection once whatever the lines; complement from the offer that lists it; unknown → 422', () => {
    const p = plan([line('ritora-metabolism', '1x', 'one_time'), line('ritora-relax', '1x', 'one_time'), line('ritora-routine', '1x', 'one_time')], ['shipping-protection', 'shipping-protection', 'complement-relax'])
    expect(p.lines.filter(l => l.kind === 'addon').map(l => [l.addon_id, l.qty, l.unit_minor, l.recurring, l.offer_id])).toEqual([
      ['shipping-protection', 1, 495, false, 'ritora-metabolism'], ['complement-relax', 1, 1360, false, 'ritora-metabolism']])
    // a subscription line's offer is preferred → the add-on recurs
    const q = plan([line('ritora-metabolism', '1x', 'one_time'), line('ritora-routine', '1x', 'subscription')], ['shipping-protection'])
    expect(q.addons[0]).toMatchObject({ addon_id: 'shipping-protection', recurring: true, offer_id: 'ritora-routine' })
    // the complement is only on single-product offers: a routine-only cart cannot add it
    expect(code(() => plan([line('ritora-routine', '1x', 'subscription')], ['complement-relax']))).toEqual(['addon_not_allowed', 422])
    // a one-time-only cart: add-ons never recur
    expect(plan([line('ritora-relax', '1x', 'one_time')], ['complement-metabolism']).recurring).toEqual([])
  })

  it('guide: per line tier rule, at most once per order', () => {
    expect(plan([line('ritora-relax', '1x', 'subscription'), line('ritora-metabolism', '1x', 'one_time')]).gifts).toEqual([])
    expect(plan([line('ritora-relax', '2+1', 'subscription'), line('ritora-metabolism', '3+2', 'one_time'), line('ritora-routine', '3+2', 'one_time')]).gifts.map(g => g.bonus_id)).toEqual(['guide-routine'])
  })

  it('shipping: free when any line ships free under its own offer, else the highest fee once (renewal: same rule over subscription lines)', () => {
    expect([orderShipping([]), orderShipping([0]), orderShipping([390, 0]), orderShipping([390, 500])]).toEqual([0, 0, 0, 500])
    const paid = variant(byId('ritora-relax'), { shipping: 390, renewShipping: 390 })
    const paid2 = variant(byId('ritora-metabolism'), { shipping: 500, renewShipping: 450 })
    expect(plan([line('ritora-relax', '1x', 'one_time', 1, paid), line('ritora-metabolism', '1x', 'one_time', 1, paid2)]).shipping_minor).toBe(500)
    expect(plan([line('ritora-relax', '1x', 'one_time', 1, paid), line('ritora-metabolism', '1x', 'one_time')]).shipping_minor).toBe(0)
    const s = plan([line('ritora-relax', '1x', 'subscription', 1, paid), line('ritora-metabolism', '1x', 'subscription', 1, paid2)])
    expect([s.shipping_minor, s.renewal!.shipping_minor]).toEqual([500, 450])
  })

  it('refuses what one order cannot hold: different cadences, different brands, unknown tier / purchase', () => {
    expect(code(() => plan([line('ritora-relax', '1x', 'subscription'), line('ritora-metabolism', '1x', 'subscription', 1, variant(byId('ritora-metabolism'), { cadence: 56 }))]))).toEqual(['cadence_mismatch', 422])
    // a different cadence on a ONE-TIME line does not matter
    expect(plan([line('ritora-relax', '1x', 'subscription'), line('ritora-metabolism', '1x', 'one_time', 1, variant(byId('ritora-metabolism'), { cadence: 56 }))]).renewal!.cadence_days).toBe(28)
    expect(code(() => plan([line('ritora-relax', '1x', 'one_time'), line('other-x', '1x', 'one_time', 1, variant(byId('ritora-metabolism'), { brand: 'otherbrand', id: 'other-x' }))]))).toEqual(['brand_mismatch', 422])
    expect(code(() => plan([line('ritora-relax', '9x', 'one_time')]))).toEqual(['tier_not_found', 404])
    expect(code(() => plan([]))).toEqual(['invalid_lines', 422])
  })

  it('brand-agnostic: a second brand\'s offers price with the same rules (no brand / offer / SKU names in the logic)', () => {
    const a = variant(byId('ritora-relax'), { brand: 'nova', id: 'nova-a' }), b = variant(byId('ritora-metabolism'), { brand: 'nova', id: 'nova-b' })
    const p = plan([line('nova-a', '3+2', 'subscription', 1, a), line('nova-b', '2+1', 'one_time', 2, b)], ['shipping-protection'])
    expect(goods(p)).toBe(22292); expect(linesTotal(p.recurring)).toBe(10494); expect(p.primary.offer_id).toBe('nova-a')
  })
})
