import { SERVICE_SKUS, type OfferAddon, type OfferBonus, type OfferVersion, type RenewalTerms } from '../../contracts/offer'
import type { PurchaseType } from '../../contracts/store-api'
import type { SubscriptionLine } from '../../contracts/subscription'
import { DrError, allocateLines } from './offers'

/**
 * Opt-in add-ons (complement product, shipping protection) and first-order bonuses — pure, shared by the quote, the order
 * snapshot, the subscription record and the portal. Add-ons are NEVER pre-selected: only ids the buyer sent are added.
 */
export interface ResolvedAddon extends OfferAddon { recurring: boolean }

/** The buyer's add-on selection against the offer. Duplicates collapse (protection: one per order); unknown ids → 422. */
export function resolveAddons(offer: OfferVersion, addonIds: string[] | undefined, purchase: PurchaseType): ResolvedAddon[] {
  const out: ResolvedAddon[] = []
  for (const id of [...new Set(addonIds ?? [])]) {
    const a = (offer.addons ?? []).find(x => x.addon_id === id)
    if (!a) throw new DrError('addon_not_allowed', `${id} is not an add-on of ${offer.offer_id}@${offer.version}`, 422)
    out.push({ ...a, recurring: isRecurring(a, purchase) })
  }
  return out
}

/** An add-on recurs only on a subscription order, when the offer says so and it has a renewal price. */
export const isRecurring = (a: OfferAddon, purchase: PurchaseType) => purchase === 'subscription' && a.recurring_on_subscription && !!a.renewal

/** Pack renewal items → one line per SKU, the renewal price split exactly (cent-exact, same allocation as the order lines). */
export function packRenewalLines(r: Pick<RenewalTerms, 'items' | 'price_minor'>): SubscriptionLine[] {
  const by = new Map<string, { qty: number; minor: number }>()
  for (const l of allocateLines(r.items, r.price_minor)) {
    const cur = by.get(l.sku) ?? { qty: 0, minor: 0 }
    by.set(l.sku, { qty: cur.qty + l.qty, minor: cur.minor + l.qty * l.unit_minor })
  }
  return [...by].map(([sku, v]) => ({ sku, qty: v.qty, renewal_price_minor: v.minor, kind: 'pack' as const }))
}

/** Every line a NEW subscription charges + ships at each renewal: the pack + recurring add-ons. */
export function recurringLines(renewal: Pick<RenewalTerms, 'items' | 'price_minor'>, addons: ResolvedAddon[]): SubscriptionLine[] {
  return [
    ...packRenewalLines(renewal),
    ...addons.filter(a => a.recurring).map(a => ({ sku: a.sku, qty: a.qty, renewal_price_minor: a.renewal!.price_minor, kind: 'addon' as const, addon_id: a.addon_id })),
  ]
}

/** Lines of a subscription record. Records created before 2026-12-06 have none stored: derive the pack line (read only). */
export function subscriptionLines(sub: { lines?: SubscriptionLine[] | null; items: { sku: string; qty: number }[]; renewal_price_minor: number }): SubscriptionLine[] {
  if (Array.isArray(sub.lines) && sub.lines.length) return sub.lines
  return packRenewalLines({ items: sub.items ?? [], price_minor: Number(sub.renewal_price_minor) })
}

export const linesTotal = (lines: { renewal_price_minor: number }[]) => lines.reduce((n, l) => n + Number(l.renewal_price_minor), 0)
/** Physical pouches per renewal (protection is a service, not a unit). */
export const unitsOf = (lines: { sku: string; qty: number }[]) => lines.filter(l => !SERVICE_SKUS.includes(l.sku)).reduce((n, l) => n + Number(l.qty), 0)

/** Bonuses granted with the FIRST order of this tier (tier_ids absent = every tier). */
export function bonusesFor(offer: OfferVersion, tier_id: string): OfferBonus[] {
  return (offer.bonuses ?? []).filter(b => !b.tier_ids?.length || b.tier_ids.includes(tier_id))
}

/** Split `total` across weights exactly (largest remainder); used to spread a discounted renewal over its lines. */
export function splitByWeight(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0))
  const raw = weights.map(w => (total * w) / sum)
  const out = raw.map(Math.floor)
  let rest = total - out.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0])
  for (const [, i] of order) { if (rest <= 0) break; out[i]++; rest-- }
  return out
}
