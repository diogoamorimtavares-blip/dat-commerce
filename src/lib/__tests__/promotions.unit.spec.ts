import {
  PromoError, adjustedCodes, attributeValue, cartDiscountMinor, codeCandidates, labelOf, normalizePromoInput, perCustomerBudget, pickPromotion,
  promoEligibility, renewalCharge, renewalPromoDiscount, renewalTermsOf, toApplied,
} from '../promotions'
import { mapMedusaPromoError, likeEscape } from '../checkout-promotions'
import { promoCodeOf } from '../reporting/rows'

const promo = (over: any = {}) => ({ id: 'promo_1', code: '10OFF', status: 'active', is_automatic: false, limit: null, used: 0, metadata: null, campaign: null,
  application_method: { type: 'percentage', value: 10, target_type: 'order', allocation: 'across', max_quantity: null }, ...over })

describe('code input', () => {
  it('trims, treats empty as remove, rejects junk with a stable code', () => {
    expect(normalizePromoInput(' Welcome ')).toBe('Welcome')
    expect(normalizePromoInput('')).toBeNull(); expect(normalizePromoInput('   ')).toBeNull(); expect(normalizePromoInput(null)).toBeNull()
    expect(() => normalizePromoInput('a b')).toThrow(PromoError)
    expect(() => normalizePromoInput(42)).toThrow(PromoError)
    try { normalizePromoInput('<script>') } catch (e: any) { expect(e.code).toBe('promo_code_invalid'); expect(e.status).toBe(422) }
  })
  it('matches case-insensitively, exact spelling first', () => {
    expect(codeCandidates('10off')).toEqual(['10off', '10OFF'])
    expect(pickPromotion([{ code: 'EXTRA20' }], 'extra20')).toEqual({ code: 'EXTRA20' })
    expect(pickPromotion([{ code: 'Welcome' }, { code: 'WELCOME' }], 'WELCOME')).toEqual({ code: 'WELCOME' })
    expect(pickPromotion([], 'x')).toBeNull()
    expect(likeEscape('a_b%c')).toBe('a\\_b\\%c')
  })
})

describe('eligibility', () => {
  const now = new Date('2026-12-10T00:00:00Z')
  it('classifies unknown / draft / automatic as invalid', () => {
    expect(promoEligibility(null, now)).toBe('promo_code_invalid')
    expect(promoEligibility(promo({ status: 'draft' }), now)).toBe('promo_code_invalid')
    expect(promoEligibility(promo({ is_automatic: true }), now)).toBe('promo_code_invalid')
    expect(promoEligibility(promo(), now)).toBeNull()
  })
  it('campaign dates and inactive status → expired', () => {
    expect(promoEligibility(promo({ status: 'inactive' }), now)).toBe('promo_code_expired')
    expect(promoEligibility(promo({ campaign: { ends_at: '2026-12-01' } }), now)).toBe('promo_code_expired')
    expect(promoEligibility(promo({ campaign: { starts_at: '2027-01-01' } }), now)).toBe('promo_code_expired')
    expect(promoEligibility(promo({ campaign: { starts_at: '2026-12-01', ends_at: '2027-01-01' } }), now)).toBeNull()
  })
  it('global usage limit / usage budget → exhausted', () => {
    expect(promoEligibility(promo({ limit: 1, used: 1 }), now)).toBe('promo_code_exhausted')
    expect(promoEligibility(promo({ limit: 5, used: 4 }), now)).toBeNull()
    expect(promoEligibility(promo({ campaign: { budget: { type: 'usage', limit: 100, used: 100 } } }), now)).toBe('promo_code_exhausted')
  })
  it('per-customer budget needs the email / customer id', () => {
    const p = promo({ campaign: { budget: { id: 'b1', type: 'use_by_attribute', attribute: 'customer_email', limit: 1 } } })
    expect(perCustomerBudget(p)).toEqual({ id: 'b1', attribute: 'customer_email', limit: 1 })
    expect(perCustomerBudget(promo())).toBeNull()
    expect(attributeValue('customer_email', { email: 'a@b.c' })).toBe('a@b.c')
    expect(attributeValue('customer_email', {})).toBeNull()
    expect(attributeValue('customer_id', { customer_id: 'cus_1' })).toBe('cus_1')
  })
  it('maps Medusa errors to stable codes', () => {
    expect(mapMedusaPromoError(new Error('The promotion code NOPE is invalid'))).toBe('promo_code_invalid')
    expect(mapMedusaPromoError(new Error('Attribute value for "customer_email" is required by promotion campaing budget'))).toBe('promo_code_requires_email')
    expect(mapMedusaPromoError(new Error('Promotion usage exceeds the limit.'))).toBe('promo_code_exhausted')
    expect(mapMedusaPromoError(new Error('db down'))).toBeNull()
  })
})

describe('renewal policy', () => {
  it('default: first order only (no flag → no renewal terms)', () => {
    expect(renewalTermsOf(promo())).toBeNull()
    expect(renewalTermsOf(promo({ metadata: { ritora_apply_to_renewals: false } }))).toBeNull()
    expect(toApplied(promo()).renewal).toBeNull()
  })
  it('flagged: percentage / fixed (major → minor), cycles', () => {
    expect(renewalTermsOf(promo({ metadata: { ritora_apply_to_renewals: true } }))).toMatchObject({ type: 'percentage', value: 10, target: 'order', cycles: null })
    expect(renewalTermsOf(promo({ metadata: { ritora_apply_to_renewals: 'true', renewal_cycles: '2' } }))!.cycles).toBe(2)
    expect(renewalTermsOf(promo({ metadata: { dr_apply_to_renewals: true } }))).not.toBeNull() // alias
    const fixed = renewalTermsOf(promo({ metadata: { ritora_apply_to_renewals: true }, application_method: { type: 'fixed', value: 5, target_type: 'items', allocation: 'across' } }))!
    expect(fixed).toMatchObject({ type: 'fixed', value: 500, target: 'items' })
  })
  it('discount per renewal honours cycles and caps', () => {
    const rp = renewalTermsOf(promo({ metadata: { ritora_apply_to_renewals: true, renewal_cycles: 2 }, application_method: { type: 'percentage', value: 20, target_type: 'items' } }))!
    expect(renewalPromoDiscount(rp, 1, 6999, 0, 3)).toBe(1400)
    expect(renewalPromoDiscount(rp, 2, 6999, 0, 3)).toBe(1400)
    expect(renewalPromoDiscount(rp, 3, 6999, 0, 3)).toBe(0)
    expect(renewalPromoDiscount(null, 1, 6999, 0, 3)).toBe(0)
    const big = { ...rp, type: 'fixed' as const, value: 10_000, cycles: null }
    expect(renewalPromoDiscount(big, 1, 6999, 0, 3)).toBe(6999)
    const each = { ...rp, type: 'fixed' as const, value: 200, allocation: 'each' as const, max_quantity: 2, cycles: null }
    expect(renewalPromoDiscount(each, 1, 6999, 0, 3)).toBe(400)
  })
  it('renewalCharge: no promotion = normal renewal price; save offer + flagged promotion stack', () => {
    expect(renewalCharge({ renewal_price_minor: 6999, shipping_minor: 0 }, 1)).toMatchObject({ amount_minor: 6999, discount_minor: 0, promo_codes: [] })
    const rp = renewalTermsOf(promo({ code: 'LOYAL', metadata: { ritora_apply_to_renewals: true }, application_method: { type: 'percentage', value: 10, target_type: 'order' } }))!
    const c = renewalCharge({ renewal_price_minor: 6000, shipping_minor: 500, next_discount_percent: 10, items: [{ qty: 3 }], renewal_promotions: [rp] }, 1)
    // save 600 → goods 5400; promo 10 % of (5400 + 500) = 590
    expect(c).toMatchObject({ save_minor: 600, promo_minor: 590, amount_minor: 5310, promo_codes: ['LOYAL'], discount_minor: 1190 })
    const ship = { ...rp, target: 'shipping_methods' as const, type: 'percentage' as const, value: 100 }
    expect(renewalCharge({ renewal_price_minor: 6000, shipping_minor: 500, renewal_promotions: [ship] }, 1)).toMatchObject({ amount_minor: 6000, shipping_minor: 0 })
  })
})

describe('cart totals → quote', () => {
  it('discount comes from Medusa totals, never recomputed', () => {
    expect(cartDiscountMinor({ original_total: 74.99, total: 67.49 })).toBe(750)
    expect(cartDiscountMinor({ discount_total: 5 })).toBe(500)
    expect(cartDiscountMinor({ original_total: 10, total: 10 })).toBe(0)
  })
  it('collects adjusted codes from items and shipping', () => {
    expect(adjustedCodes({ items: [{ adjustments: [{ code: '10OFF' }] }], shipping_methods: [{ adjustments: [{ code: 'FREESHIP' }, { code: '10OFF' }] }] })).toEqual(['10OFF', 'FREESHIP'])
    expect(adjustedCodes({})).toEqual([])
  })
  it('label: ritora_label, else the code', () => {
    expect(labelOf(promo())).toBe('10OFF')
    expect(labelOf(promo({ metadata: { ritora_label: 'Bienvenida' } }))).toBe('Bienvenida')
  })
  it('reporting promo_code column', () => {
    expect(promoCodeOf({ meta: { promo_code: '10OFF' } })).toBe('10OFF')
    expect(promoCodeOf({ meta: { promotions: [{ code: 'AUTO5' }] } })).toBe('AUTO5')
    expect(promoCodeOf({ meta: { promo_codes: ['LOYAL'] } })).toBe('LOYAL')
    expect(promoCodeOf({ meta: {} })).toBeNull()
  })
})
