import { formulaGenerationOf, type OfferBonus, type OfferVersion } from '../../contracts/offer'
import { MAX_LINE_QTY, MAX_SESSION_LINES, type PurchaseType, type SessionLineInput } from '../../contracts/store-api'
import type { SubscriptionLine } from '../../contracts/subscription'
import { isRecurring, packRenewalLines, type ResolvedAddon } from './addons'
import { DrError, allocateLines, resolveTerms } from './offers'

/**
 * Mixed cart (owner P0 2026-12-06) — PURE pricing of a checkout session made of several cart lines (offer × tier × purchase ×
 * qty), one-time and subscription together. Brand-agnostic: nothing here knows a brand, an offer id or a SKU; every rule
 * comes from the offers themselves. Each line is priced exactly as a single-offer session for its offer / tier / purchase
 * would price it (lib/checkout.ts buildLines), × qty; the order-level rules are:
 *
 *  - shipping (first order): 0 when ANY line ships free under its own offer, otherwise the highest line fee, charged once;
 *  - renewal: only the subscription lines recur (renewal price × qty) + the recurring add-ons; every subscription line must
 *    share one cadence (one subscription record, one renewal date); renewal shipping follows the same rule as the order;
 *  - add-ons are order-level, once each (protection: one per order): resolved against the first SUBSCRIPTION line whose offer
 *    lists the add-on, else the first line that lists it (so a recurring add-on recurs whenever the order has a subscription);
 *  - gifts: each line's own tier rules, each bonus at most once per order (first order only, as every checkout is).
 */

/** One cart line of a checkout session (stored on the cart as `metadata.dr.lines`). offer_version is always resolved. */
export interface SessionLine { line_index: number; offer_id: string; offer_version: number; tier_id: string; purchase: PurchaseType; qty: number }

/** One cart / order line. Single-offer sessions never set the mixed-cart fields (line_index … purchase). */
export interface DrLine {
  sku: string; qty: number; unit_minor: number
  bump: string | null                 // legacy bump offer id
  kind: 'pack' | 'addon'
  addon_id?: string
  recurring: boolean                  // charged + shipped again at every renewal
  compare_at_minor?: number
  line_index?: number                 // mixed cart, pack lines: the cart line
  offer_id?: string                   // mixed cart: the offer the line (or add-on) was priced from
  offer_version?: number
  tier_id?: string
  purchase?: PurchaseType
}

/** Per cart line numbers (Quote.cart_lines without the localized title). */
export interface CartLinePlan {
  line_index: number; offer_id: string; offer_version: number; tier_id: string; purchase: PurchaseType; qty: number
  formula_generation: 1 | 2
  units: number; unit_minor: number; total_minor: number; compare_at_minor?: number
  shipping_minor: number; renewal_total_minor: number | null; recurring: boolean
}

/** The subscription a mixed order starts: pack-only aggregate (the record's items / renewal_price_minor) + its terms. */
export interface MixedRenewal { items: { sku: string; qty: number }[]; price_minor: number; shipping_minor: number; cadence_days: number; multi_user: boolean }

export interface MixedPlan {
  lines: DrLine[]                     // every pack line (cart-line order), then the add-ons
  shipping_minor: number
  recurring: SubscriptionLine[]       // subscription packs × qty + recurring add-ons
  renewal: MixedRenewal | null        // null ⇔ no subscription line
  gifts: OfferBonus[]
  addons: (ResolvedAddon & { offer_id: string; offer_version: number })[]
  cart: CartLinePlan[]
  /** lines[0] (back-compat single fields) and the first subscription line (the subscription record's offer / tier). */
  primary: SessionLine
  primary_subscription: SessionLine | null
  /** 'subscription' when ANY line is a subscription (consent, payment-method saving, reporting), else 'one_time'. */
  purchase: PurchaseType
}

const lineKey = (l: { offer_id: string; offer_version?: number; tier_id: string; purchase: string }) => `${l.offer_id}@${l.offer_version ?? ''}|${l.tier_id}|${l.purchase}`

/** Shape-check the request's `lines` (no offer lookup). 422 invalid_lines on anything malformed. */
export function normalizeLineInputs(raw: unknown): SessionLineInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new DrError('invalid_lines', 'lines must be a non-empty array', 422)
  if (raw.length > MAX_SESSION_LINES) throw new DrError('invalid_lines', `at most ${MAX_SESSION_LINES} lines per session`, 422)
  return raw.map((l: any, i) => {
    const at = `lines[${i}]`
    if (!l || typeof l !== 'object') throw new DrError('invalid_lines', `${at} must be an object`, 422)
    if (typeof l.offer_id !== 'string' || !l.offer_id) throw new DrError('invalid_lines', `${at}.offer_id required`, 422)
    if (typeof l.tier_id !== 'string' || !l.tier_id) throw new DrError('invalid_lines', `${at}.tier_id required`, 422)
    if (l.purchase !== 'one_time' && l.purchase !== 'subscription') throw new DrError('invalid_lines', `${at}.purchase must be one_time or subscription`, 422)
    const qty = l.qty === undefined ? 1 : l.qty
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_LINE_QTY) throw new DrError('invalid_lines', `${at}.qty must be an integer 1..${MAX_LINE_QTY}`, 422)
    if (l.offer_version !== undefined && l.offer_version !== null && (!Number.isInteger(l.offer_version) || l.offer_version < 1)) throw new DrError('invalid_lines', `${at}.offer_version must be a positive integer`, 422)
    return { offer_id: l.offer_id, ...(l.offer_version ? { offer_version: l.offer_version } : {}), tier_id: l.tier_id, purchase: l.purchase, qty }
  })
}

/** Same offer@version + tier + purchase twice → one line (qty summed), first-seen order kept; line_index re-numbered. */
export function mergeLines<T extends Omit<SessionLine, 'line_index'>>(lines: T[]): (T & { line_index: number })[] {
  const out: (T & { line_index: number })[] = []
  for (const l of lines) {
    const hit = out.find(o => lineKey(o) === lineKey(l))
    if (hit) hit.qty += l.qty
    else out.push({ ...l, line_index: out.length })
  }
  for (const l of out) if (l.qty > MAX_LINE_QTY) throw new DrError('invalid_lines', `qty of ${l.offer_id} ${l.tier_id} ${l.purchase} exceeds ${MAX_LINE_QTY}`, 422)
  return out
}

const scale = (items: { sku: string; qty: number }[], n: number) => items.map(i => ({ sku: i.sku, qty: i.qty * n }))
const units = (items: { qty: number }[]) => items.reduce((n, i) => n + i.qty, 0)
/** Order-level fee: free when ANY of the fees is free, otherwise the highest one (charged once). */
export const orderShipping = (fees: number[]) => (!fees.length || fees.some(f => f === 0) ? 0 : Math.max(...fees))

/** Price a mixed cart. `lines` carry their resolved offer version (SessionLine + offer); `addonIds` are order-level. */
export function planMixedCart(input: (SessionLine & { offer: OfferVersion })[], addonIds: string[] = []): MixedPlan {
  if (!input.length) throw new DrError('invalid_lines', 'lines must be a non-empty array', 422)
  const brand = input[0].offer.brand
  const other = input.find(l => l.offer.brand !== brand)
  if (other) throw new DrError('brand_mismatch', `${other.offer_id} is not a ${brand} offer: one session sells one brand`, 422)
  const packs: DrLine[] = []
  const recurringPacks: SubscriptionLine[] = []
  const cart: CartLinePlan[] = []
  const shipFees: number[] = []
  const renewShipFees: number[] = []
  const cadences = new Set<number>()
  let multiUser = false
  const gifts: OfferBonus[] = []
  for (const l of input) {
    const terms = resolveTerms(l.offer, l.tier_id, l.purchase) // tier_not_found / purchase_unavailable
    const sub = l.purchase === 'subscription'
    const ref = { line_index: l.line_index, offer_id: l.offer_id, offer_version: l.offer_version, tier_id: l.tier_id, purchase: l.purchase }
    const items = scale(terms.acquisition.items, l.qty)
    const price = terms.acquisition.price_minor * l.qty
    packs.push(...allocateLines(items, price).map(a => ({ ...a, bump: null, kind: 'pack' as const, recurring: sub, ...ref })))
    shipFees.push(terms.acquisition.shipping_minor)
    let renewalTotal: number | null = null
    if (terms.renewal) {
      renewalTotal = terms.renewal.price_minor * l.qty
      recurringPacks.push(...packRenewalLines({ items: scale(terms.renewal.items, l.qty), price_minor: renewalTotal })
        .map(r => ({ ...r, line_index: l.line_index, offer_id: l.offer_id, offer_version: l.offer_version, tier_id: l.tier_id })))
      renewShipFees.push(terms.renewal.shipping_minor)
      cadences.add(terms.renewal.cadence_days)
      multiUser ||= !!terms.renewal.multi_user
    }
    const tier = l.offer.tiers.find(t => t.tier_id === l.tier_id)!
    const oneTimeRef = sub && tier.one_time ? tier.one_time.price_minor * l.qty : undefined
    const ownRef = terms.acquisition.compare_at_minor !== undefined ? terms.acquisition.compare_at_minor * l.qty : undefined
    const compare = sub ? (oneTimeRef !== undefined && oneTimeRef > price ? oneTimeRef : ownRef) : ownRef
    cart.push({
      ...ref, qty: l.qty, formula_generation: formulaGenerationOf(l.offer), units: units(items), unit_minor: terms.acquisition.price_minor, total_minor: price,
      ...(compare !== undefined && compare > price ? { compare_at_minor: compare } : {}),
      shipping_minor: terms.acquisition.shipping_minor, renewal_total_minor: renewalTotal, recurring: sub,
    })
    for (const b of (l.offer.bonuses ?? []).filter(b => !b.tier_ids?.length || b.tier_ids.includes(l.tier_id)))
      if (!gifts.some(g => g.bonus_id === b.bonus_id)) gifts.push(b) // one of each bonus per order
  }
  if (cadences.size > 1) throw new DrError('cadence_mismatch', `subscription lines renew on different cadences (${[...cadences].join(', ')} days): one order starts one subscription`, 422)

  // order-level add-ons, once each
  const addons: MixedPlan['addons'] = []
  for (const id of [...new Set(addonIds)]) {
    const holders = input.filter(l => (l.offer.addons ?? []).some(a => a.addon_id === id))
    if (!holders.length) throw new DrError('addon_not_allowed', `${id} is not an add-on of any offer in this session`, 422)
    const from = holders.find(l => l.purchase === 'subscription') ?? holders[0]
    const a = from.offer.addons!.find(x => x.addon_id === id)!
    addons.push({ ...a, recurring: isRecurring(a, from.purchase), offer_id: from.offer_id, offer_version: from.offer_version })
  }
  const addonLines: DrLine[] = addons.flatMap(a => allocateLines([{ sku: a.sku, qty: a.qty }], a.acquisition.price_minor).map(l => ({
    ...l, bump: null, kind: 'addon' as const, addon_id: a.addon_id, recurring: a.recurring, offer_id: a.offer_id, offer_version: a.offer_version,
    ...(a.acquisition.compare_at_minor ? { compare_at_minor: a.acquisition.compare_at_minor } : {}),
  })))
  const recurringAddons: SubscriptionLine[] = addons.filter(a => a.recurring).map(a => ({ sku: a.sku, qty: a.qty, renewal_price_minor: a.renewal!.price_minor, kind: 'addon' as const, addon_id: a.addon_id }))

  const subs = input.filter(l => l.purchase === 'subscription')
  let renewal: MixedRenewal | null = null
  if (subs.length) {
    const bySku = new Map<string, number>()
    for (const r of recurringPacks) bySku.set(r.sku, (bySku.get(r.sku) ?? 0) + r.qty)
    renewal = {
      items: [...bySku].map(([sku, qty]) => ({ sku, qty })), price_minor: recurringPacks.reduce((n, r) => n + r.renewal_price_minor, 0),
      shipping_minor: orderShipping(renewShipFees), cadence_days: [...cadences][0], multi_user: multiUser,
    }
  }
  const strip = (l: SessionLine & { offer?: OfferVersion }): SessionLine => ({ line_index: l.line_index, offer_id: l.offer_id, offer_version: l.offer_version, tier_id: l.tier_id, purchase: l.purchase, qty: l.qty })
  return {
    lines: [...packs, ...addonLines], shipping_minor: orderShipping(shipFees), recurring: [...recurringPacks, ...recurringAddons], renewal, gifts, addons, cart,
    primary: strip(input[0]), primary_subscription: subs.length ? strip(subs[0]) : null, purchase: subs.length ? 'subscription' : 'one_time',
  }
}
