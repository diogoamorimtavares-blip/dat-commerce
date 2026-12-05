/**
 * Versioned offers — THE price/offer contract shared by Medusa (owner), the
 * datsites storefront + checkout (readers) and CreativeFactory (links ads to
 * offer_id@version). Change offers centrally in `provisional-offers.json`
 * (seeded into Medusa); never hard-code a price in a page.
 *
 * Money is integer minor units (cents). B2C EU prices are VAT-INCLUSIVE.
 * Acquisition (first order) and renewal are SEPARATE blocks: quantity, price,
 * shipping and cadence are independent fields (owner research §10/§14).
 */
export type BrandKey = 'ritora' // future: add brands here, never hard-code in logic
export type MarketKey = 'es' | 'fr' // ES/FR first; market != country != language != currency
export type Currency = 'EUR'
export type Presentation = 'pack_ladder' | 'protocol' | 'routine'
export type OfferStatus = 'provisional' | 'approved' | 'retired'

export interface OfferItem {
  /** Medusa variant SKU, e.g. RIT-RELAX-POUCH-30 */
  sku: string
  qty: number
}

export interface AcquisitionTerms {
  items: OfferItem[]
  price_minor: number            // charged today for the items (before shipping)
  compare_at_minor?: number      // only a real, verifiable reference (e.g. the one-time price) — never invented
  shipping_minor: number         // 0 = free
}

export interface RenewalTerms {
  items: OfferItem[]
  price_minor: number            // each renewal
  shipping_minor: number
  cadence_days: number           // MUST cover consumption: sum(qty × servings_days) unless multi_user
  /** Explicit OWNER override: renew faster than one person consumes (Ritora 2026-12-05: 3 and 5 pouches every month).
   *  The UI MUST then state the renewal quantity + monthly amount at every pay button. */
  multi_user?: boolean
}

export interface OfferTier {
  tier_id: string                // stable within offer, e.g. "3m"
  label_key: string              // i18n key; copy lives in the storefront, not here
  is_default: boolean
  supply_days: number            // days of product in the first shipment
  subscription: { acquisition: AcquisitionTerms; renewal: RenewalTerms } | null
  one_time: AcquisitionTerms | null
}

export interface OfferBonus {
  bonus_id: string               // e.g. digital guide; never given a fictitious value
  kind: 'digital_guide' | 'gift_item'
  sku?: string                   // gift_item only — must be a real Medusa variant added as a $0 line
  first_order_only: boolean
}

export interface OfferVersion {
  offer_id: string               // e.g. "ritora-relax-protocol"
  version: number                // bump on ANY price/term change; orders snapshot offer_id@version
  status: OfferStatus
  brand: BrandKey
  markets: MarketKey[]
  currency: Currency
  presentation: Presentation
  products: string[]             // Medusa product handles
  tiers: OfferTier[]
  default_purchase: 'subscription' | 'one_time'
  bonuses: OfferBonus[]
  order_bump_offer_ids: string[]
  post_purchase_offer_ids: string[]
}

/** Servings-days per SKU (one pouch = 30 days). Extend when SKUs are added. */
export const SKU_SUPPLY_DAYS: Record<string, number> = {
  'RIT-RELAX-POUCH-30': 30,
  'RIT-METAB-POUCH-30': 30,
}

/** Throws on the defects found live on 2026-11-22 (cadence shorter than supply, etc). */
export function validateOffer(o: OfferVersion): string[] {
  const errs: string[] = []
  const defaults = o.tiers.filter(t => t.is_default)
  if (defaults.length !== 1) errs.push(`${o.offer_id}: exactly one default tier required`)
  for (const t of o.tiers) {
    if (!t.subscription && !t.one_time) errs.push(`${o.offer_id}/${t.tier_id}: no purchase option`)
    const s = t.subscription
    if (s) {
      const perPersonDays = Math.min(...s.renewal.items.map(i => (SKU_SUPPLY_DAYS[i.sku] ?? NaN) * i.qty))
      if (!Number.isFinite(perPersonDays)) errs.push(`${o.offer_id}/${t.tier_id}: unknown SKU supply days`)
      else if (!s.renewal.multi_user && s.renewal.cadence_days < perPersonDays)
        errs.push(`${o.offer_id}/${t.tier_id}: renews every ${s.renewal.cadence_days}d but ships ${perPersonDays}d of product`)
      if (s.acquisition.compare_at_minor !== undefined && s.acquisition.compare_at_minor <= s.acquisition.price_minor)
        errs.push(`${o.offer_id}/${t.tier_id}: compare_at must exceed price`)
    }
    for (const p of [s?.acquisition, s?.renewal, t.one_time]) {
      if (p && (!Number.isInteger(p.price_minor) || p.price_minor <= 0)) errs.push(`${o.offer_id}/${t.tier_id}: price must be positive minor units`)
    }
  }
  return errs
}
