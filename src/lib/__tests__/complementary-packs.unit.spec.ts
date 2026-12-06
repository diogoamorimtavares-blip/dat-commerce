import { readFileSync } from 'node:fs'
import {
  COMPLEMENTARY_PACK_SPLIT, SHIPPING_PROTECTION_SKU, complementaryPackItems, isComplementaryPack, packLeadProduct, perPersonSupplyDays, validateOffer, type OfferVersion,
} from '../../../contracts/offer'
import { NAME_LOCALES, lineTitle, offerTitle } from '../../../contracts/naming'
import { DEFAULT_RETENTION_CONFIG } from '../../../contracts/subscription-requests'
import { linesTotal, packRenewalLines, recurringLines, resolveAddons } from '../addons'
import { planMixedCart, type SessionLine } from '../cart-lines'
import { activeF2Products, isServable } from '../formula'
import { buildFulfilmentOrder } from '../fulfilment/order'
import { allocateLines, pickOfferVersion, resolveTerms } from '../offers'
import { complementProductsInOrder, isSuppressedStep, postPurchaseStep, stepsForOrderMeta } from '../post-purchase'
import { commandFor, packItemsFor, packProduct, packQty, renewalPriceFor, retentionAlternatives, validateRequest } from '../subscription-requests'
import { supplyDays } from '../subscriptions'

/**
 * Complementary packs (owner 2026-12-06: "Change the composition, not the pricing"). ritora-relax@7 / ritora-metabolism@7 =
 * v6 with each tier's pack made of the product + pouches of the other protocol; every price and term is v6's.
 */
const file = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8'))
const served: OfferVersion[] = file.offers
const superseded: OfferVersion[] = file.superseded_offers
const v7 = (id: string) => served.find(o => o.offer_id === id && o.version === 7)!
const v6 = (id: string) => superseded.find(o => o.offer_id === id && o.version === 6)!
const VESPER = 'RIT-RELAX-POUCH-30-F2', BASELINE = 'RIT-METAB-POUCH-30-F2'
const TIERS = ['1x', '2+1', '3+2'] as const
const blocks = (o: OfferVersion, tid: string) => { const t = o.tiers.find(x => x.tier_id === tid)!; return [t.one_time!, t.subscription!.acquisition, t.subscription!.renewal] }
const units = (items: { qty: number }[]) => items.reduce((n, i) => n + i.qty, 0)
const FORMULA_WORD = /f[oó]rmul[ae]\s*2|formule\s*2/i

describe('offers v7: composition per tier (one-time, first order AND renewal)', () => {
  const expected: Record<string, Record<string, { sku: string; qty: number }[]>> = {
    'ritora-relax': { '1x': [{ sku: VESPER, qty: 1 }], '2+1': [{ sku: VESPER, qty: 2 }, { sku: BASELINE, qty: 1 }], '3+2': [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }] },
    'ritora-metabolism': { '1x': [{ sku: BASELINE, qty: 1 }], '2+1': [{ sku: BASELINE, qty: 2 }, { sku: VESPER, qty: 1 }], '3+2': [{ sku: BASELINE, qty: 3 }, { sku: VESPER, qty: 2 }] },
  }
  it.each(['ritora-relax', 'ritora-metabolism'])('%s@7: tiers 1 / 2+1 / 3+2 ship the owner composition', id => {
    const o = v7(id)
    expect(o.formula_generation).toBe(2)
    for (const tid of TIERS) for (const b of blocks(o, tid)) expect(b.items).toEqual(expected[id][tid])
  })
  it('served set: relax / metabolism v7, routine v6 and the post-purchase offers unchanged; v6 kept as superseded', () => {
    expect(served.map(o => `${o.offer_id}@${o.version}`)).toEqual(['ritora-relax@7', 'ritora-metabolism@7', 'ritora-routine@6', 'ritora-pp-metabolism@2', 'ritora-pp-relax@2'])
    expect(superseded.map(o => `${o.offer_id}@${o.version}`)).toEqual(['ritora-relax@6', 'ritora-metabolism@6'])
  })
  it('validator: v7 is valid; a mixed renewal is checked per SKU (the lead product’s days), not the smaller SKU', () => {
    for (const o of [...served, ...superseded, ...file.formula1_offers]) expect(validateOffer(o)).toEqual([])
    expect(perPersonSupplyDays([{ sku: VESPER, qty: 2 }, { sku: BASELINE, qty: 1 }])).toBe(60)
    expect(perPersonSupplyDays([{ sku: VESPER, qty: 1 }, { sku: BASELINE, qty: 1 }])).toBe(30) // routine: unchanged
    expect(perPersonSupplyDays([{ sku: VESPER, qty: 3 }])).toBe(90) // single pack: unchanged
    expect(supplyDays([{ sku: BASELINE, qty: 3 }, { sku: VESPER, qty: 2 }])).toBe(90)
    const bad = structuredClone(v7('ritora-metabolism')); bad.tiers[2].subscription!.renewal.multi_user = false
    expect(validateOffer(bad).join()).toMatch(/3\+2: renews every 28d but ships 90d/)
  })
  it('COMPLEMENTARY_PACK_SPLIT mirrors the v7 tiers (one source for the portal quantity / swap changes)', () => {
    for (const [id, lead] of [['ritora-relax', 'relax'], ['ritora-metabolism', 'metabolism']] as const)
      for (const tid of TIERS) {
        const items = v7(id).tiers.find(t => t.tier_id === tid)!.subscription!.renewal.items
        expect(complementaryPackItems(lead, units(items), 2)).toEqual(items)
        expect(packLeadProduct(items)).toBe(lead)
      }
    expect(Object.keys(COMPLEMENTARY_PACK_SPLIT).map(Number)).toEqual([1, 3, 5])
    expect(isComplementaryPack([{ sku: VESPER, qty: 2 }, { sku: BASELINE, qty: 1 }])).toBe(true)
    expect(isComplementaryPack([{ sku: VESPER, qty: 1 }, { sku: BASELINE, qty: 1 }])).toBe(false) // routine
    expect(isComplementaryPack([{ sku: VESPER, qty: 3 }])).toBe(false)
  })
})

describe('offers v7: prices and every other term are EXACTLY v6', () => {
  it.each(['ritora-relax', 'ritora-metabolism'])('%s: one-time, first order, renewal, compare-at, shipping, cadence, multi_user, default, supply_days', id => {
    const a = v7(id), b = v6(id)
    for (const tid of TIERS) {
      const ta = a.tiers.find(t => t.tier_id === tid)!, tb = b.tiers.find(t => t.tier_id === tid)!
      const strip = (t: any) => JSON.parse(JSON.stringify(t, (k, v) => (k === 'items' ? undefined : v)))
      expect(strip(ta)).toEqual(strip(tb))
      // same number of pouches; only the SKUs differ
      for (const [x, y] of blocks(a, tid).map((blk, i) => [blk, blocks(b, tid)[i]] as const)) expect(units(x.items)).toBe(units(y.items))
    }
    const { version: _a, tiers: _b, products: _c, ...restA } = a as any
    const { version: _d, tiers: _e, products: _f, ...restB } = b as any
    expect(restA).toEqual(restB) // add-ons (13.60 / 24.99, protection 4.95), gift, post-purchase list, bumps, markets, default purchase
  })
  it('owner price table (EUR minor units) is unchanged', () => {
    for (const id of ['ritora-relax', 'ritora-metabolism']) {
      const row = (tid: string) => blocks(v7(id), tid).map(b => b.price_minor)
      expect([row('1x'), row('2+1'), row('3+2')]).toEqual([[3999, 3299, 3799], [7499, 4999, 6999], [10999, 6799, 9999]])
      expect(v7(id).tiers.find(t => t.is_default)!.tier_id).toBe('2+1')
      expect(v7(id).addons!.map(a => [a.addon_id, a.acquisition.price_minor, a.renewal?.price_minor])).toEqual(
        [[id === 'ritora-relax' ? 'complement-metabolism' : 'complement-relax', 1360, 2499], ['shipping-protection', 495, 495]])
    }
  })
})

describe('offers v7: serving + exact versions', () => {
  const records = [...served, ...superseded, ...file.formula1_offers].map((o: OfferVersion) => ({ offer_id: o.offer_id, version: o.version, status: o.status, data: o }))
  const current = (id: string, v?: string) => { const a = activeF2Products(v === undefined ? {} as any : { RITORA_F2_ACTIVE: v } as any); return pickOfferVersion(records, id, undefined, o => isServable(o, a)).version }
  it('served by default; a v7 pack sells both products, so it needs both switched on', () => {
    expect([current('ritora-relax'), current('ritora-metabolism')]).toEqual([7, 7])
    expect([current('ritora-relax', 'relax'), current('ritora-metabolism', 'relax')]).toEqual([6, 5])
    expect([current('ritora-relax', 'none'), current('ritora-metabolism', 'none')]).toEqual([5, 5])
  })
  it('v6 snapshots (orders, subscriptions) still resolve to their exact version, single-product', () => {
    expect(pickOfferVersion(records, 'ritora-relax', 6).tiers[1].one_time!.items).toEqual([{ sku: VESPER, qty: 3 }])
    expect(pickOfferVersion(records, 'ritora-metabolism', 6).tiers[2].subscription!.renewal.items).toEqual([{ sku: BASELINE, qty: 5 }])
  })
})

describe('offers v7: quote / order lines, renewal, fulfilment', () => {
  it('quote lines split per SKU, cent-exact, titled by product (never "Formula 2")', () => {
    for (const id of ['ritora-relax', 'ritora-metabolism']) for (const tid of TIERS) for (const purchase of ['one_time', 'subscription'] as const) {
      const acq = resolveTerms(v7(id), tid, purchase).acquisition
      const lines = allocateLines(acq.items, acq.price_minor)
      expect(lines.reduce((n, l) => n + l.qty * l.unit_minor, 0)).toBe(acq.price_minor)
      for (const loc of NAME_LOCALES) {
        const titles = [...new Set(lines.map(l => lineTitle({ sku: l.sku, qty: l.qty, kind: 'pack' }, loc)))]
        expect(titles).toEqual(tid === '1x' ? [id === 'ritora-relax' ? 'Ritora [01] Vesper' : 'Ritora [02] Baseline']
          : id === 'ritora-relax' ? ['Ritora [01] Vesper', 'Ritora [02] Baseline'] : ['Ritora [02] Baseline', 'Ritora [01] Vesper'])
        for (const t of titles) expect(t).not.toMatch(FORMULA_WORD)
        expect(offerTitle(id, loc)).not.toMatch(FORMULA_WORD)
      }
    }
  })
  it('2+1 Vesper one-time 74.99 → 2 × 25.00 Vesper + 1 × 24.99 Baseline', () => {
    const acq = resolveTerms(v7('ritora-relax'), '2+1', 'one_time').acquisition
    expect(allocateLines(acq.items, acq.price_minor)).toEqual([{ sku: VESPER, qty: 2, unit_minor: 2500 }, { sku: BASELINE, qty: 1, unit_minor: 2499 }])
  })
  it('a subscription renews the SAME composition at the v6 renewal price (+ recurring add-ons)', () => {
    const r = v7('ritora-relax').tiers.find(t => t.tier_id === '3+2')!.subscription!.renewal
    const lines = recurringLines(r, resolveAddons(v7('ritora-relax'), ['complement-metabolism', 'shipping-protection'], 'subscription'))
    expect(lines.map(l => [l.sku, l.qty, l.kind])).toEqual([[VESPER, 3, 'pack'], [BASELINE, 2, 'pack'], [BASELINE, 1, 'addon'], [SHIPPING_PROTECTION_SKU, 1, 'addon']])
    expect(linesTotal(packRenewalLines(r))).toBe(9999)
    expect(linesTotal(lines)).toBe(9999 + 2499 + 495)
    const m = v7('ritora-metabolism').tiers.find(t => t.tier_id === '2+1')!.subscription!.renewal
    expect(packRenewalLines(m).map(l => [l.sku, l.qty])).toEqual([[BASELINE, 2], [VESPER, 1]])
    expect(linesTotal(packRenewalLines(m))).toBe(6999)
  })
  it('fulfilment payload carries one line per SKU of the mixed pack (+ add-on), protection never shipped', () => {
    const f = buildFulfilmentOrder({ id: 'order_7', display_id: 7, email: 'a@b.c', created_at: '2026-12-06T00:00:00Z', currency_code: 'eur', total: 79.94, shipping_total: 0,
      metadata: { dr: { display_id: 'RIT-7', offer: { purchase: 'one_time' } } }, shipping_address: { address_1: 'x', city: 'y', postal_code: '1', country_code: 'es' },
      items: [{ id: 'i1', variant_sku: VESPER, quantity: 2, unit_price: 25 }, { id: 'i2', variant_sku: BASELINE, quantity: 1, unit_price: 24.99 },
        { id: 'i3', variant_sku: SHIPPING_PROTECTION_SKU, quantity: 1, unit_price: 4.95 }] })
    expect(f.lines.map(l => [l.sku, l.qty])).toEqual([[VESPER, 2], [BASELINE, 1]])
  })
})

describe('offers v7 in a mixed cart (PR #19 logic)', () => {
  const line = (offer: OfferVersion, tier_id: string, purchase: 'one_time' | 'subscription', qty = 1, i = 0): SessionLine & { offer: OfferVersion } =>
    ({ line_index: i, offer_id: offer.offer_id, offer_version: offer.version, tier_id, purchase, qty, offer })
  it('Vesper 3+2 subscription + Baseline 2+1 one-time ×2 + protection: same totals as v6, lines per SKU, renewal keeps the composition', () => {
    const p7 = planMixedCart([line(v7('ritora-relax'), '3+2', 'subscription', 1, 0), line(v7('ritora-metabolism'), '2+1', 'one_time', 2, 1)], ['shipping-protection'])
    const p6 = planMixedCart([line(v6('ritora-relax'), '3+2', 'subscription', 1, 0), line(v6('ritora-metabolism'), '2+1', 'one_time', 2, 1)], ['shipping-protection'])
    const goods = (p: ReturnType<typeof planMixedCart>) => p.lines.reduce((s, l) => s + l.qty * l.unit_minor, 0)
    expect(goods(p7)).toBe(goods(p6)); expect(goods(p7)).toBe(6799 + 2 * 7499 + 495)
    expect(p7.cart.map(c => [c.total_minor, c.renewal_total_minor, c.units])).toEqual(p6.cart.map(c => [c.total_minor, c.renewal_total_minor, c.units]))
    expect(p7.shipping_minor).toBe(0)
    // pack lines: per cart line, per SKU (the Baseline line ×2 = 4 Baseline + 2 Vesper)
    const packs = p7.lines.filter(l => l.kind === 'pack').map(l => [l.line_index, l.sku, l.qty])
    expect(packs.reduce((m, [i, sku, q]) => ({ ...m, [`${i}:${sku}`]: ((m as any)[`${i}:${sku}`] ?? 0) + (q as number) }), {})).toEqual({ [`0:${VESPER}`]: 3, [`0:${BASELINE}`]: 2, [`1:${BASELINE}`]: 4, [`1:${VESPER}`]: 2 })
    // the subscription renews only the Vesper 3+2 pack, with its composition, at 99.99 (+ protection)
    expect(p7.renewal).toMatchObject({ items: [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }], price_minor: 9999, cadence_days: 28, multi_user: true })
    expect(p7.recurring.map(r => [r.sku, r.qty, r.kind])).toEqual([[VESPER, 3, 'pack'], [BASELINE, 2, 'pack'], [SHIPPING_PROTECTION_SKU, 1, 'addon']])
    // stock needed (reservation): every SKU × qty
    const need = new Map<string, number>(); for (const l of p7.lines) need.set(l.sku, (need.get(l.sku) ?? 0) + l.qty)
    expect(Object.fromEntries(need)).toEqual({ [VESPER]: 5, [BASELINE]: 6, [SHIPPING_PROTECTION_SKU]: 1 })
  })
  it('two v7 subscription packs: one subscription, record items merged by SKU', () => {
    const p = planMixedCart([line(v7('ritora-relax'), '2+1', 'subscription', 1, 0), line(v7('ritora-metabolism'), '2+1', 'subscription', 1, 1)])
    expect(p.renewal).toMatchObject({ items: [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 3 }], price_minor: 2 * 6999 })
  })
})

describe('subscription requests on a complementary pack keep the composition', () => {
  const sub = (items: { sku: string; qty: number }[], over: Record<string, unknown> = {}) => ({
    id: 'drsub_7', status: 'active', cadence_days: 28, renewal_index: 1, next_charge_at: new Date(Date.now() + 864e6).toISOString(), offer_id: 'ritora-relax', offer_version: 7, tier_id: '2+1',
    items, lines: packRenewalLines({ items, price_minor: 6999 }), ...over,
  })
  const s21 = sub([{ sku: VESPER, qty: 2 }, { sku: BASELINE, qty: 1 }])
  const offers = [...served, ...superseded]
  it('lead product + quantity read from the mixed pack', () => {
    expect([packProduct(s21), packQty(s21)]).toEqual(['relax', 3])
    expect(packProduct(sub([{ sku: VESPER, qty: 1 }, { sku: BASELINE, qty: 1 }]))).toBeNull() // routine
  })
  it('quantity change / swap stay complementary; single-product (v6) subscriptions stay single-product', () => {
    const now = new Date()
    expect(commandFor({ type: 'change_quantity', payload: { quantity: 5 } }, s21, now)).toEqual({ type: 'swap', items: [{ sku: VESPER, qty: 3 }, { sku: BASELINE, qty: 2 }] })
    expect(commandFor({ type: 'change_quantity', payload: { quantity: 1 } }, s21, now)).toEqual({ type: 'swap', items: [{ sku: VESPER, qty: 1 }] })
    expect(commandFor({ type: 'swap_product', payload: { product: 'metabolism' } }, s21, now)).toEqual({ type: 'swap', items: [{ sku: BASELINE, qty: 2 }, { sku: VESPER, qty: 1 }] })
    const single = sub([{ sku: VESPER, qty: 3 }], { offer_version: 6 })
    expect(packItemsFor(single, 'relax', 5)).toEqual([{ sku: VESPER, qty: 5 }])
    expect(validateRequest(s21, { subscription_id: 'drsub_7', type: 'change_quantity', payload: { quantity: 5 } }, structuredClone(DEFAULT_RETENTION_CONFIG))).toEqual({ quantity: 5 })
  })
  it('retention prices come from the published bundle with exactly those items (v7 for mixed, v6 for single)', () => {
    expect(renewalPriceFor(offers, [{ sku: BASELINE, qty: 1 }, { sku: VESPER, qty: 2 }])).toBe(6999)
    expect(renewalPriceFor(offers, [{ sku: VESPER, qty: 3 }])).toBe(6999) // v6 single pack still priced
    const alt = (r: any, s: any) => retentionAlternatives(s, r, structuredClone(DEFAULT_RETENTION_CONFIG), offers)
    expect(alt('too_expensive', s21)).toEqual([{ alternative_id: 'one_pouch', request: { type: 'change_quantity', payload: { quantity: 1 } }, renewal_price_minor: 3799 }])
    expect(alt('try_other', s21)[0]).toMatchObject({ request: { type: 'swap_product', payload: { product: 'metabolism' } }, renewal_price_minor: 6999 })
  })
})

describe('post-purchase: no complement offered twice (owner 2026-12-06)', () => {
  const fakeContainer = { resolve: (k: string) => k === 'dr_offer' ? { listOfferVersionRecords: async ({ offer_id }: any) => [...served, ...superseded].filter(o => o.offer_id === offer_id).map(o => ({ offer_id: o.offer_id, version: o.version, status: o.status, data: o })) } : null }
  const dr = (over: Record<string, unknown> = {}) => ({ offer: { offer_id: 'ritora-relax', version: 7 }, locale: 'es-ES', market: 'es', ...over })
  const pack = (sku: string, _qty: number) => ({ variant_sku: sku, metadata: { kind: 'pack', sku } })
  const addon = (sku: string, addon_id: string) => ({ variant_sku: sku, metadata: { kind: 'addon', sku, addon_id } })
  const steps = async (d: any, items: any[]) => (await stepsForOrderMeta(fakeContainer, d, items)).map(s => [s.index, s.offer_id, s.tier_id])
  it('a Vesper order (v7 pack, which already holds Baseline pouches) still gets the Baseline upsell + downsell', async () => {
    expect(await steps(dr(), [pack(VESPER, 2), pack(BASELINE, 1)])).toEqual([[0, 'ritora-pp-metabolism', '2x'], [1, 'ritora-pp-metabolism', '1x']])
    expect(await steps(dr({ offer: { offer_id: 'ritora-metabolism', version: 7 } }), [])).toEqual([[0, 'ritora-pp-relax', '2x'], [1, 'ritora-pp-relax', '1x']])
  })
  it('the complement add-on (or a legacy bump) accepted at checkout suppresses the post-purchase complement', async () => {
    expect(await steps(dr(), [pack(VESPER, 2), addon(BASELINE, 'complement-metabolism')])).toEqual([])
    expect(await steps(dr(), [pack(VESPER, 3), addon('RIT-METAB-POUCH-30', 'bump:ritora-metabolism')])).toEqual([])
    // shipping protection is not a complement
    expect(await steps(dr(), [pack(VESPER, 2), addon(SHIPPING_PROTECTION_SKU, 'shipping-protection')])).toHaveLength(2)
  })
  it('after an accepted post-purchase complement, the same pouch is not offered again (no downsell)', async () => {
    expect(await steps(dr({ post_purchase_products: ['metabolism'] }), [])).toEqual([])
    expect(await steps(dr({ post_purchase_products: ['relax'] }), [])).toHaveLength(2) // another product: unaffected
  })
  it('pure helpers', () => {
    const inOrder = complementProductsInOrder({ post_purchase_products: ['relax'] }, [addon(BASELINE, 'complement-metabolism'), pack(VESPER, 1)])
    expect([...inOrder].sort()).toEqual(['metabolism', 'relax'])
    const s = postPurchaseStep(served.find(o => o.offer_id === 'ritora-pp-metabolism')!, 0)!
    expect(isSuppressedStep(s, new Set(['metabolism']))).toBe(true)
    expect(isSuppressedStep(s, new Set(['relax']))).toBe(false)
  })
})
