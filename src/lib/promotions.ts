/**
 * Discount codes on DR checkout sessions — Medusa's NATIVE Promotion module (admin → Promotions).
 *
 * The code is applied to the session cart with `updateCartPromotionsWorkflow`; Medusa computes the line / shipping
 * adjustments, the payment collection is created from the discounted cart total, and `completeCartWorkflow` copies the
 * adjustments onto the order and registers the promotion usage (limit / campaign budget). Nothing here prices a discount
 * for the FIRST order — this module only resolves / validates the code and, for renewals, applies the explicit
 * renewal policy below.
 *
 * Renewal policy (founder default): a code discounts the FIRST order only; renewals charge the normal renewal price.
 * A promotion opts in to renewals with promotion metadata (admin → Promotions → the promotion → Metadata):
 *   ritora_apply_to_renewals = true      the same percentage / fixed amount also comes off each renewal
 *   renewal_cycles           = N         optional: only the first N renewals (absent / empty = every renewal)
 *   ritora_label             = "texto"   optional customer-facing label (default: the code)
 * (`dr_apply_to_renewals` / `dr_renewal_cycles` / `dr_label` are accepted as aliases.)
 * The terms are snapshotted on the subscription at checkout (`renewal_promotion`), so a later edit or deletion of the
 * promotion never changes what an existing subscriber was told at checkout. Promotion rules (customer group, currency…)
 * and usage limits are evaluated at checkout only, not at each renewal.
 */
import { DrError } from './offers'

/** Stable error codes (HTTP 422 `{ code }`), mapped to ES/FR copy by the storefront.
 *  invalid: unknown / draft / not a code · expired: outside its campaign dates or switched off · exhausted: global usage
 *  limit or campaign budget used up · already_used: this customer's per-customer budget is used · requires_email: a
 *  per-customer code needs the email first · not_applicable: valid code, but its rules do not match this cart. */
export type PromoErrorCode = 'promo_code_invalid' | 'promo_code_expired' | 'promo_code_exhausted' | 'promo_code_already_used' | 'promo_code_requires_email' | 'promo_code_not_applicable'
export const PROMO_ERROR_STATUS = 422

export const PROMO_RENEWALS_FLAG = 'ritora_apply_to_renewals'
export const PROMO_RENEWAL_CYCLES = 'renewal_cycles'
export const PROMO_LABEL = 'ritora_label'
const ALIASES: Record<string, string> = { [PROMO_RENEWALS_FLAG]: 'dr_apply_to_renewals', [PROMO_RENEWAL_CYCLES]: 'dr_renewal_cycles', [PROMO_LABEL]: 'dr_label' }
const meta = (p: any, k: string) => { const m = p?.metadata ?? {}; return m[k] ?? m[ALIASES[k]] }

export const PROMOTION_FIELDS = [
  'id', 'code', 'status', 'is_automatic', 'limit', 'used', 'metadata',
  'campaign.starts_at', 'campaign.ends_at', 'campaign.budget.id', 'campaign.budget.type', 'campaign.budget.limit', 'campaign.budget.used', 'campaign.budget.attribute',
  'application_method.type', 'application_method.value', 'application_method.target_type', 'application_method.allocation', 'application_method.max_quantity',
]

/** Snapshot of a renewal-eligible promotion, stored on the subscription (`renewal_promotion`). Fixed values in MINOR units. */
export interface RenewalPromotion {
  code: string
  promotion_id: string
  type: 'percentage' | 'fixed'
  value: number                     // percentage (e.g. 20) or minor units (e.g. 500 = €5)
  target: 'items' | 'shipping_methods' | 'order'
  allocation: 'each' | 'across' | 'once' | null
  max_quantity: number | null
  cycles: number | null             // null = every renewal
}

/** What the session cart carries (cart.metadata.dr.promotion) and the order snapshot records. */
export interface AppliedPromotion { code: string; promotion_id: string; label: string; automatic: boolean; renewal: RenewalPromotion | null }

export class PromoError extends DrError {
  constructor(public promoCode: PromoErrorCode, message: string, public code_input?: string) { super(promoCode, message, PROMO_ERROR_STATUS) }
}

const MAX_LEN = 64
/** Trim; '' / null → null (= remove). Anything that cannot be a code is an invalid code, never a 500. */
export function normalizePromoInput(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'string') throw new PromoError('promo_code_invalid', 'promo_code must be a string')
  const s = raw.trim()
  if (!s) return null
  if (s.length > MAX_LEN || !/^[\p{L}\p{N}_\-.]+$/u.test(s)) throw new PromoError('promo_code_invalid', 'promotion code is not valid', s)
  return s
}

/** Candidate stored spellings: exact first, then upper / lower case (admins usually create codes in upper case). */
export const codeCandidates = (code: string) => [...new Set([code, code.toUpperCase(), code.toLowerCase()])]

/** Pick the stored promotion for an input code (exact spelling wins). */
export function pickPromotion<T extends { code?: string | null }>(rows: T[], code: string): T | null {
  return rows.find(r => r.code === code) ?? rows.find(r => (r.code ?? '').toLowerCase() === code.toLowerCase()) ?? null
}

const truthy = (v: unknown) => v === true || v === 'true' || v === 1 || v === '1'

/** Why a promotion cannot be used right now (before evaluating it against the cart), or null when it can. */
export function promoEligibility(p: any | null | undefined, now = new Date()): PromoErrorCode | null {
  if (!p || p.is_automatic) return 'promo_code_invalid'   // automatic promotions are not codes
  if (p.status === 'draft') return 'promo_code_invalid'
  if (p.status && p.status !== 'active') return 'promo_code_expired'   // inactive = switched off by an operator
  const c = p.campaign
  if (c?.starts_at && new Date(c.starts_at) > now) return 'promo_code_expired'
  if (c?.ends_at && new Date(c.ends_at) < now) return 'promo_code_expired'
  if (p.limit !== null && p.limit !== undefined && Number(p.used ?? 0) >= Number(p.limit)) return 'promo_code_exhausted'
  const b = c?.budget
  if (b && b.type === 'usage' && b.limit !== null && b.limit !== undefined && Number(b.used ?? 0) >= Number(b.limit)) return 'promo_code_exhausted'
  return null
}

/** Per-customer budgets (campaign budget "use by attribute": customer_id / customer_email). */
export function perCustomerBudget(p: any): { id: string; attribute: string; limit: number | null } | null {
  const b = p?.campaign?.budget
  if (!b || (b.type !== 'use_by_attribute' && b.type !== 'spend_by_attribute') || !b.attribute) return null
  return { id: b.id, attribute: b.attribute, limit: b.limit === null || b.limit === undefined ? null : Number(b.limit) }
}
export function attributeValue(attribute: string, cart: { customer_id?: string | null; email?: string | null }): string | null {
  if (attribute === 'customer_id') return cart.customer_id || null
  if (attribute === 'customer_email' || attribute === 'email') return cart.email || null
  return null
}

/** The renewal snapshot when the promotion is explicitly flagged for renewals, else null (first order only). */
export function renewalTermsOf(p: any): RenewalPromotion | null {
  if (!truthy(meta(p, PROMO_RENEWALS_FLAG))) return null
  const am = p.application_method
  if (!am || (am.type !== 'percentage' && am.type !== 'fixed')) return null
  const value = Number(am.value)
  if (!Number.isFinite(value) || value <= 0) return null
  const cyclesRaw = meta(p, PROMO_RENEWAL_CYCLES)
  const cycles = cyclesRaw === undefined || cyclesRaw === null || cyclesRaw === '' ? null : Math.max(0, Math.floor(Number(cyclesRaw)))
  return {
    code: p.code, promotion_id: p.id, type: am.type,
    value: am.type === 'percentage' ? Math.min(100, value) : Math.round(value * 100), // Medusa stores fixed values in major units
    target: am.target_type === 'shipping_methods' ? 'shipping_methods' : am.target_type === 'order' ? 'order' : 'items',
    allocation: am.allocation ?? null, max_quantity: am.max_quantity != null ? Number(am.max_quantity) : null,
    cycles: Number.isFinite(cycles as number) ? cycles : null,
  }
}

export function labelOf(p: any): string {
  const l = meta(p, PROMO_LABEL)
  return typeof l === 'string' && l.trim() ? l.trim().slice(0, 80) : p?.code ?? ''
}

export function toApplied(p: any): AppliedPromotion {
  return { code: p.code, promotion_id: p.id, label: labelOf(p), automatic: !!p.is_automatic, renewal: renewalTermsOf(p) }
}

/**
 * Discount (minor units) a renewal-flagged promotion takes off renewal `renewalIndex` (1 = first renewal).
 * 0 when there is no renewal promotion, the cycles are used up, or nothing is discountable.
 */
export function renewalPromoDiscount(rp: RenewalPromotion | null | undefined, renewalIndex: number, goodsMinor: number, shippingMinor: number, units: number): number {
  if (!rp) return 0
  if (rp.cycles !== null && rp.cycles !== undefined && renewalIndex > rp.cycles) return 0
  const base = rp.target === 'shipping_methods' ? shippingMinor : rp.target === 'order' ? goodsMinor + shippingMinor : goodsMinor
  if (base <= 0) return 0
  let d: number
  if (rp.type === 'percentage') d = Math.round((base * rp.value) / 100)
  else if (rp.allocation === 'each' && rp.target === 'items') d = rp.value * Math.min(units, rp.max_quantity ?? units)
  else d = rp.value
  return Math.max(0, Math.min(base, d))
}

/** Amount actually taken off a cart by its promotions, from Medusa's own totals (never recomputed here). */
export function cartDiscountMinor(cart: { original_total?: any; total?: any; discount_total?: any }): number {
  const toMinor = (v: any) => Math.round(Number(v ?? 0) * 100)
  if (cart.original_total !== undefined && cart.original_total !== null && cart.total !== undefined && cart.total !== null) {
    return Math.max(0, toMinor(cart.original_total) - toMinor(cart.total))
  }
  return Math.max(0, toMinor(cart.discount_total))
}

/** Codes Medusa actually adjusted the cart with (line items + shipping methods). */
export function adjustedCodes(cart: any): string[] {
  const out = new Set<string>()
  for (const o of [...(cart?.items ?? []), ...(cart?.shipping_methods ?? [])]) for (const a of o?.adjustments ?? []) if (a?.code) out.add(a.code)
  return [...out]
}

/** Renewal charge for subscription renewal `renewalIndex` (1-based): the save-offer discount first (next_discount_percent),
 *  then every snapshotted renewal promotion that still has cycles left. Never below zero. */
export function renewalCharge(sub: { renewal_price_minor: number; shipping_minor: number; next_discount_percent?: number | null; items?: { qty: number }[]; renewal_promotions?: RenewalPromotion[] | null; lines?: { renewal_price_minor: number }[] | null }, renewalIndex: number) {
  // Subscriptions since 2026-12-06 store every recurring line (pack + add-ons): the renewal goods are their sum.
  // Older records have no lines: renewal_price_minor (the pack) is the whole renewal, exactly as before.
  const price = Array.isArray(sub.lines) && sub.lines.length ? sub.lines.reduce((n, l) => n + Number(l.renewal_price_minor), 0) : Number(sub.renewal_price_minor)
  const ship = Number(sub.shipping_minor ?? 0)
  const save_minor = sub.next_discount_percent ? Math.round((price * sub.next_discount_percent) / 100) : 0
  let goods = Math.max(0, price - save_minor)
  let shipping = ship
  const units = (sub.items ?? []).reduce((n, i) => n + Number(i.qty ?? 0), 0)
  let promo_minor = 0
  const promo_codes: string[] = []
  for (const rp of sub.renewal_promotions ?? []) {
    const d = renewalPromoDiscount(rp, renewalIndex, goods, shipping, units)
    if (d <= 0) continue
    promo_codes.push(rp.code)
    promo_minor += d
    if (rp.target === 'shipping_methods') shipping -= d
    else if (rp.target === 'order') { const g = Math.min(goods, d); goods -= g; shipping -= d - g }
    else goods -= d
  }
  return { amount_minor: Math.max(0, goods + shipping), goods_minor: goods, shipping_minor: shipping, save_minor, promo_minor, promo_codes, discount_minor: save_minor + promo_minor }
}
