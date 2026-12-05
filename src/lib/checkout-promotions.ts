/**
 * Medusa-native promotions on a DR session cart (see ./promotions.ts for the policy). Applying a code runs
 * `updateCartPromotionsWorkflow` (REPLACE: one customer-entered code per session; automatic promotions are always
 * recomputed by Medusa on top). The payment collection is refreshed so the amount charged is the discounted cart total.
 */
import { ContainerRegistrationKeys, Modules, PromotionActions } from '@medusajs/framework/utils'
import { updateCartPromotionsWorkflow } from '@medusajs/medusa/core-flows'
import type { QuotePromotion } from '../../contracts/store-api'
import {
  PROMOTION_FIELDS, PromoError, adjustedCodes, attributeValue, cartDiscountMinor, codeCandidates, perCustomerBudget, pickPromotion, promoEligibility, toApplied,
  type AppliedPromotion, type PromoErrorCode,
} from './promotions'

const q = (c: any) => c.resolve(ContainerRegistrationKeys.QUERY)

/** Case-insensitive, trimmed: "10off", " Welcome " and "EXTRA20" all find the stored promotion (exact spelling wins). */
export async function findPromotion(container: any, code: string): Promise<any | null> {
  const query = q(container)
  const { data } = await query.graph({ entity: 'promotion', fields: PROMOTION_FIELDS, filters: { code: codeCandidates(code) } })
  const hit = pickPromotion(data, code)
  if (hit) return hit
  // mixed-case stored codes (e.g. "Extra20"): ILIKE with LIKE wildcards escaped
  const { data: more } = await query.graph({ entity: 'promotion', fields: PROMOTION_FIELDS, filters: { code: { $ilike: likeEscape(code) } } }).catch(() => ({ data: [] as any[] }))
  return pickPromotion(more, code)
}
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, m => '\\' + m)

async function promotionsByCode(container: any, codes: string[]): Promise<Map<string, any>> {
  if (!codes.length) return new Map()
  const { data } = await q(container).graph({ entity: 'promotion', fields: PROMOTION_FIELDS, filters: { code: codes } })
  return new Map(data.map((p: any) => [p.code, p]))
}

/** Translate Medusa's own promotion errors into our stable codes. */
export function mapMedusaPromoError(e: any): PromoErrorCode | null {
  const m = String(e?.message ?? '')
  if (/promotion code .* is invalid/i.test(m)) return 'promo_code_invalid'
  if (/Attribute value for .* is required/i.test(m)) return 'promo_code_requires_email'
  if (/exceeds the (budget )?limit/i.test(m)) return 'promo_code_exhausted'
  return null
}

async function runPromotions(container: any, cart: any, codes: string[]) {
  try {
    return (await updateCartPromotionsWorkflow(container).run({
      input: { cart_id: cart.id, promo_codes: codes, action: PromotionActions.REPLACE, force_refresh_payment_collection: !!cart.payment_collection } as any,
    })).result as unknown as { skipped_promo_codes?: { code: string; reason: string }[] }
  } catch (e: any) {
    const code = mapMedusaPromoError(e)
    if (code) throw new PromoError(code, e.message, codes[0])
    throw e
  }
}

/**
 * Apply (code) or remove (null) the customer-entered code. Throws PromoError (422) and leaves the cart's previous
 * promotions in place when the code cannot be used. Returns the stored spelling of the applied code (or null).
 */
export async function applyPromoCode(container: any, cart: any, code: string | null): Promise<string | null> {
  if (code === null) { await runPromotions(container, cart, []); return null }
  const promo = await findPromotion(container, code)
  const why = promoEligibility(promo)
  if (why) throw new PromoError(why, `promotion code ${code}: ${why}`, code)
  const budget = perCustomerBudget(promo)
  if (budget) {
    const value = attributeValue(budget.attribute, cart)
    if (!value) throw new PromoError('promo_code_requires_email', `promotion code ${code} is limited per customer: set the email first`, code)
    const svc: any = container.resolve(Modules.PROMOTION)
    const [usage] = typeof svc.listCampaignBudgetUsages === 'function' ? await svc.listCampaignBudgetUsages({ budget_id: budget.id, attribute_value: value }).catch(() => []) : []
    if (usage && budget.limit !== null && Number(usage.used ?? 0) >= budget.limit) throw new PromoError('promo_code_already_used', `promotion code ${code} was already used by this customer`, code)
  }
  const previous: string[] = (cart.promotions ?? []).filter((p: any) => p?.code && !p.is_automatic && p.code !== promo.code).map((p: any) => p.code)
  const res = await runPromotions(container, cart, [promo.code])
  const after = await cartForPromotions(container, cart.id)
  const skipped = res?.skipped_promo_codes?.find(x => x.code === promo.code)
  if (skipped || !adjustedCodes(after).includes(promo.code)) {
    // valid code, but Medusa did not apply it (usage limit / budget reached, or its rules do not match this cart): restore
    await runPromotions(container, after, previous).catch(() => {})
    const why: PromoErrorCode = skipped?.reason === 'promotion_limit_exceeded' ? 'promo_code_exhausted'
      : skipped?.reason === 'campaign_budget_exceeded' ? (budget ? 'promo_code_already_used' : 'promo_code_exhausted')
        : 'promo_code_not_applicable'
    throw new PromoError(why, `promotion code ${code} was not applied (${why})`, code)
  }
  return promo.code
}

export const PROMO_CART_FIELDS = ['original_total', 'discount_total', 'items.adjustments.*', 'shipping_methods.adjustments.*', 'promotions.code', 'promotions.is_automatic']

async function cartForPromotions(container: any, id: string) {
  const { data } = await q(container).graph({ entity: 'cart', fields: ['id', 'total', 'customer_id', 'email', 'payment_collection.id', ...PROMO_CART_FIELDS], filters: { id } })
  return data[0]
}

/**
 * Promotions Medusa applied to this cart (customer code + automatic ones) with the amount each took off. The total comes
 * from Medusa's totals (original_total − total); it is split across codes by their adjustment amounts.
 */
export async function cartPromotions(container: any, cart: any): Promise<{ discount_minor: number; quote: QuotePromotion[]; applied: (AppliedPromotion & { discount_minor: number })[] }> {
  const discount_minor = cartDiscountMinor(cart)
  const codes = adjustedCodes(cart)
  if (!codes.length) return { discount_minor, quote: [], applied: [] }
  const raw = new Map<string, number>()
  for (const o of [...(cart.items ?? []), ...(cart.shipping_methods ?? [])]) for (const a of o?.adjustments ?? []) if (a?.code) raw.set(a.code, (raw.get(a.code) ?? 0) + Number(a.amount ?? 0))
  const sum = [...raw.values()].reduce((n, v) => n + v, 0)
  const promos = await promotionsByCode(container, codes)
  let left = discount_minor
  const applied = codes.map((code, i) => {
    const share = i === codes.length - 1 ? left : sum > 0 ? Math.round((discount_minor * (raw.get(code) ?? 0)) / sum) : 0
    left -= share
    const p = promos.get(code) ?? { code, id: '', metadata: {} }
    return { ...toApplied(p), discount_minor: share }
  })
  const quote: QuotePromotion[] = applied.map(a => ({ code: a.code, label: a.label, discount_minor: a.discount_minor, automatic: a.automatic, applies_to_renewals: !!a.renewal, renewal_cycles: a.renewal?.cycles ?? null }))
  return { discount_minor, quote, applied }
}
