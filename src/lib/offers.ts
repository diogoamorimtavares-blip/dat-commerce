import type { OfferVersion, OfferTier, AcquisitionTerms, RenewalTerms } from '../../contracts/offer'
import type { PurchaseType } from '../../contracts/store-api'

export class DrError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message) }
}

/** Latest non-retired version of an offer (or an exact version). Pure over a record list. `servable` (current-version lookups
 *  only) leaves out versions that may not be served yet — e.g. an inactive Formula 2 version (src/lib/formula.ts). */
export function pickOfferVersion(records: { offer_id: string; version: number; status: string; data: any }[], offer_id: string, version?: number, servable?: (o: OfferVersion) => boolean): OfferVersion {
  const cands = records.filter(r => r.offer_id === offer_id && r.status !== 'retired' && (version === undefined ? !servable || servable(r.data) : r.version === version))
  if (!cands.length) throw new DrError('offer_not_found', `offer ${offer_id}${version ? '@' + version : ''} not found`, 404)
  cands.sort((a, b) => b.version - a.version)
  return cands[0].data as OfferVersion
}

export function findTier(offer: OfferVersion, tier_id: string): OfferTier {
  const t = offer.tiers.find(x => x.tier_id === tier_id)
  if (!t) throw new DrError('tier_not_found', `tier ${tier_id} not in ${offer.offer_id}`, 404)
  return t
}

export interface ResolvedTerms {
  acquisition: AcquisitionTerms
  renewal: RenewalTerms | null
  multi_user: boolean
}

/** Prices for a tier + purchase type. Subscription → acquisition + renewal block; one_time → acquisition only. */
export function resolveTerms(offer: OfferVersion, tier_id: string, purchase: PurchaseType): ResolvedTerms {
  const tier = findTier(offer, tier_id)
  if (purchase === 'subscription') {
    if (!tier.subscription) throw new DrError('purchase_unavailable', `tier ${tier_id} has no subscription`)
    return { acquisition: tier.subscription.acquisition, renewal: tier.subscription.renewal, multi_user: !!tier.subscription.renewal.multi_user }
  }
  if (!tier.one_time) throw new DrError('purchase_unavailable', `tier ${tier_id} has no one-time option`)
  return { acquisition: tier.one_time, renewal: null, multi_user: false }
}

/** Spread price_minor across all units so every unit price is an exact cent and the sum is exact. */
export function allocateLines(items: { sku: string; qty: number }[], price_minor: number): { sku: string; qty: number; unit_minor: number }[] {
  const units = items.reduce((n, i) => n + i.qty, 0)
  const base = Math.floor(price_minor / units)
  let extra = price_minor - base * units // first `extra` units pay +1 cent
  const out: { sku: string; qty: number; unit_minor: number }[] = []
  for (const it of items) {
    const hi = Math.min(extra, it.qty)
    extra -= hi
    if (hi > 0) out.push({ sku: it.sku, qty: hi, unit_minor: base + 1 })
    if (it.qty - hi > 0) out.push({ sku: it.sku, qty: it.qty - hi, unit_minor: base })
  }
  return out
}

export function vatIncluded(total_minor: number, ratePercent: number): number {
  return Math.round((total_minor * ratePercent) / (100 + ratePercent))
}

export function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 86_400_000)
}
