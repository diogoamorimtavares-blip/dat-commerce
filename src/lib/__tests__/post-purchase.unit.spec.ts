import { readFileSync } from 'node:fs'
import type { OfferVersion } from '../../../contracts/offer'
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
    expect(postPurchaseStep(byId('ritora-metabolism'), 1)).toMatchObject({ tier_id: '1x', units: 1, price_minor: 3999, shipping_minor: 390, total_minor: 4389 })
    expect(postPurchaseStep(byId('ritora-metabolism'), 1)!.compare_at_minor).toBeUndefined()
  })
  it('an offer with no one-time tier has no step', () => {
    const o = structuredClone(byId('ritora-relax')); for (const t of o.tiers) t.one_time = null
    expect(postPurchaseStep(o, 0)).toBeNull()
  })
  it('masks the email', () => { expect(maskEmail('diogo@example.com')).toBe('d***@example.com'); expect(maskEmail('')).toBe('') })
})
