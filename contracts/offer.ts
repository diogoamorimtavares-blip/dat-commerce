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
/** 'post_purchase' (2026-12-06): a one-click post-purchase offer — one-time tiers only, sold ONLY as a step of an order whose
 *  post_purchase_offer_ids name it (never listed by GET /store/dr/offers, refused by checkout sessions). Storefronts skip it. */
export type Presentation = 'pack_ladder' | 'protocol' | 'routine' | 'post_purchase'
export type OfferStatus = 'provisional' | 'approved' | 'retired'

export interface OfferItem {
  /** Medusa variant SKU, e.g. RIT-RELAX-POUCH-30 */
  sku: string
  qty: number
}

export interface AcquisitionTerms {
  /** One or more SKUs: the routine (one of each) and the v7 complementary packs (2 Vesper + 1 Baseline …) sell several. */
  items: OfferItem[]
  price_minor: number            // charged today for the items (before shipping)
  compare_at_minor?: number      // only a real, verifiable reference (e.g. the one-time price) — never invented
  shipping_minor: number         // 0 = free
}

export interface RenewalTerms {
  items: OfferItem[]
  price_minor: number            // each renewal
  shipping_minor: number
  cadence_days: number           // MUST cover consumption: sum(qty × servings_days) − RENEWAL_LEAD_DAYS unless multi_user
  /** Explicit OWNER override: renew faster than one person consumes (Ritora 2026-12-05: 3 and 5 pouches every renewal).
   *  The UI MUST then state the renewal quantity + amount + cadence ("cada 28 días") at every pay button. */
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
  /** Only these tiers get the bonus (absent = every tier). Ritora 2026-12-06: the guide is a 3+2 gift only. */
  tier_ids?: string[]
}

/** Opt-in extra line on the SAME order (replaces order bumps for the complement + shipping protection, 2026-12-06).
 *  NEVER pre-selected (EU CRD art. 22: no pre-ticked paid extras) — the buyer adds it with `addon_ids`. */
export type AddonId = 'complement-relax' | 'complement-metabolism' | 'shipping-protection'
export interface OfferAddon {
  addon_id: AddonId | string
  kind: 'product' | 'protection'
  sku: string                    // real Medusa variant (protection: RIT-SHIP-PROTECT, not inventory-managed, never shipped to Supply)
  qty: number                    // per order (protection: always 1, one per order)
  acquisition: { price_minor: number; compare_at_minor?: number }   // first order / one-time order
  renewal: { price_minor: number } | null                           // null ⇒ cannot recur
  /** true ⇒ on a SUBSCRIPTION order the line joins the subscription and is charged + shipped at every renewal. */
  recurring_on_subscription: boolean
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
  /** Opt-in add-ons (complement product, shipping protection). Absent on offers before v4 = none. */
  addons?: OfferAddon[]
  /** One-click post-purchase list, in order: step 0 = the upsell (that offer's DEFAULT tier), step 1+ = the downsell(s) after a
   *  decline (that offer's CHEAPEST one-time tier). The same id may appear twice ("2 pouches, else 1 pouch"). One-time items, on
   *  the parent order's shipment, charged to the saved method (src/lib/post-purchase.ts). A funnel's non-empty list overrides it. */
  /** Legacy (old clients only): bump = the bumped offer's smallest tier at its one-time price. New storefronts send addon_ids. */
  order_bump_offer_ids: string[]
  post_purchase_offer_ids: string[]
  /** Formula the version's pouch SKUs carry (absent = 1). A Formula 2 version (v6, 2026-12-06) is INACTIVE until its products
   *  are switched on (RITORA_F2_ACTIVE, src/lib/formula.ts): until then the current Formula 1 version is served. */
  formula_generation?: FormulaGeneration
}

/** A post-purchase-only offer: never a checkout session, never in the public offer list. */
export const isPostPurchaseOnly = (o: Pick<OfferVersion, 'presentation'>) => o.presentation === 'post_purchase'

/** Servings-days per SKU (one pouch = 30 days). Extend when SKUs are added. */
export const SKU_SUPPLY_DAYS: Record<string, number> = {
  'RIT-RELAX-POUCH-30': 30,
  'RIT-METAB-POUCH-30': 30,
  'RIT-RELAX-POUCH-30-F2': 30,
  'RIT-METAB-POUCH-30-F2': 30,
}

/**
 * Formula generations (owner 2026-12-06). Formula 1 = the formula on the shelf today (spec §3.2 / §3.3); Formula 2 = the
 * next generation (spec §3.4 / §3.5). Each generation is its own SKU / variant on the SAME product (names unchanged), so an
 * order always ships the formula of the SKU it sold, and F1 orders / subscriptions keep their F1 SKU.
 */
export type FormulaGeneration = 1 | 2
export type FormulaProduct = 'relax' | 'metabolism'
export const FORMULA_SKUS: Record<FormulaProduct, Record<FormulaGeneration, string>> = {
  relax: { 1: 'RIT-RELAX-POUCH-30', 2: 'RIT-RELAX-POUCH-30-F2' },
  metabolism: { 1: 'RIT-METAB-POUCH-30', 2: 'RIT-METAB-POUCH-30-F2' },
}
/** sku → { product, generation } for the pouch SKUs; null for anything else (e.g. RIT-SHIP-PROTECT). */
export function formulaOfSku(sku: string): { product: FormulaProduct; generation: FormulaGeneration } | null {
  for (const product of Object.keys(FORMULA_SKUS) as FormulaProduct[])
    for (const g of [1, 2] as FormulaGeneration[]) if (FORMULA_SKUS[product][g] === sku) return { product, generation: g }
  return null
}
export const formulaGenerationOf = (o: Pick<OfferVersion, 'formula_generation'>): FormulaGeneration => o.formula_generation ?? 1
/** Products whose pack (tier) SKUs this version sells — the switch that must be on for a Formula 2 version to be served. */
export function packProducts(o: Pick<OfferVersion, 'tiers'>): FormulaProduct[] {
  const out = new Set<FormulaProduct>()
  for (const t of o.tiers) for (const b of [t.one_time, t.subscription?.acquisition, t.subscription?.renewal]) for (const i of b?.items ?? []) { const f = formulaOfSku(i.sku); if (f) out.add(f.product) }
  return [...out]
}

/**
 * Days one person's shipment lasts, for a pack of one or more SKUs: the LONGEST-lasting SKU (qty summed per SKU × its
 * servings-days). A renewal that comes sooner than that (minus RENEWAL_LEAD_DAYS) overstocks that SKU — which is the defect the
 * validator and the cadence command refuse without the multi_user override. Single-SKU packs and the routine (one of each)
 * read as before; a complementary pack (v7: 2 Vesper + 1 Baseline) reads 60 days, not the 30 of its smaller SKU. NaN when a
 * SKU's supply is unknown.
 */
export function perPersonSupplyDays(items: { sku: string; qty: number }[]): number {
  const bySku = new Map<string, number>()
  for (const i of items) bySku.set(i.sku, (bySku.get(i.sku) ?? 0) + i.qty)
  if (!bySku.size) return NaN
  return Math.max(...[...bySku].map(([sku, qty]) => (SKU_SUPPLY_DAYS[sku] ?? NaN) * qty))
}

/**
 * Complementary packs (owner 2026-12-06, offers v7: "change the composition, not the pricing"): each product's pack ladder
 * ships the product plus pouches of the OTHER protocol — total pouches → [own, complement]. Mirrors the tiers of
 * ritora-relax@7 / ritora-metabolism@7 (a unit test holds the two together); used to keep a subscription's composition when
 * its quantity or product changes (src/lib/subscription-requests.ts).
 */
export const COMPLEMENTARY_PACK_SPLIT: Readonly<Record<number, readonly [number, number]>> = { 1: [1, 0], 3: [2, 1], 5: [3, 2] }
export const otherProduct = (p: FormulaProduct): FormulaProduct => (p === 'relax' ? 'metabolism' : 'relax')
/** Pouch units per product of a pack (service SKUs and unknown SKUs ignored). */
export function packUnitsByProduct(items: { sku: string; qty: number }[]): Map<FormulaProduct, number> {
  const out = new Map<FormulaProduct, number>()
  for (const i of items) { const f = formulaOfSku(i.sku); if (f) out.set(f.product, (out.get(f.product) ?? 0) + i.qty) }
  return out
}
/** The pack's lead product: the only product, or the one with strictly more pouches (complementary pack); null for a tie
 *  (the routine: one of each) or no pouch. */
export function packLeadProduct(items: { sku: string; qty: number }[]): FormulaProduct | null {
  const by = [...packUnitsByProduct(items)].sort((a, b) => b[1] - a[1])
  if (!by.length) return null
  return by.length === 1 || by[0][1] > by[1][1] ? by[0][0] : null
}
/** A complementary pack sells both products with a lead (2 + 1, 3 + 2). */
export const isComplementaryPack = (items: { sku: string; qty: number }[]) => packUnitsByProduct(items).size === 2 && packLeadProduct(items) !== null
/** Items of the complementary pack of `units` pouches led by `lead`, in formula generation `gen`; null for an unknown size. */
export function complementaryPackItems(lead: FormulaProduct, units: number, gen: FormulaGeneration): OfferItem[] | null {
  const split = COMPLEMENTARY_PACK_SPLIT[units]
  if (!split) return null
  const [own, other] = split
  return [{ sku: FORMULA_SKUS[lead][gen], qty: own }, ...(other ? [{ sku: FORMULA_SKUS[otherProduct(lead)][gen], qty: other }] : [])]
}

/** Service SKUs: real Medusa variants (priced, on the order) that are NOT physical goods — no inventory, never sent to Supply. */
export const SHIPPING_PROTECTION_SKU = 'RIT-SHIP-PROTECT'
export const SERVICE_SKUS: readonly string[] = [SHIPPING_PROTECTION_SKU]

/** Owner 2026-12-06: every NEW Ritora subscription renews every 28 days (all offers, all tiers). Existing subscription
 *  records keep the cadence they were sold with (snapshotted at creation, never rewritten). */
export const RITORA_CADENCE_DAYS = 28
/** A renewal is charged and dispatched before the previous shipment runs out (transit time): the cadence may be up to this
 *  many days shorter than one person's supply without the multi_user override (1 pouch = 30 days → 28-day cadence is valid). */
export const RENEWAL_LEAD_DAYS = 2

/** Throws on the defects found live on 2026-11-22 (cadence shorter than supply, etc). */
export function validateOffer(o: OfferVersion): string[] {
  const errs: string[] = []
  const defaults = o.tiers.filter(t => t.is_default)
  if (defaults.length !== 1) errs.push(`${o.offer_id}: exactly one default tier required`)
  for (const t of o.tiers) {
    if (!t.subscription && !t.one_time) errs.push(`${o.offer_id}/${t.tier_id}: no purchase option`)
    const s = t.subscription
    if (s) {
      const perPersonDays = perPersonSupplyDays(s.renewal.items) // longest-lasting SKU: a mixed pack is checked per SKU
      if (!Number.isFinite(perPersonDays)) errs.push(`${o.offer_id}/${t.tier_id}: unknown SKU supply days`)
      else if (!s.renewal.multi_user && s.renewal.cadence_days < perPersonDays - RENEWAL_LEAD_DAYS)
        errs.push(`${o.offer_id}/${t.tier_id}: renews every ${s.renewal.cadence_days}d but ships ${perPersonDays}d of product`)
      if (s.acquisition.compare_at_minor !== undefined && s.acquisition.compare_at_minor <= s.acquisition.price_minor)
        errs.push(`${o.offer_id}/${t.tier_id}: compare_at must exceed price`)
    }
    for (const p of [s?.acquisition, s?.renewal, t.one_time]) {
      if (p && (!Number.isInteger(p.price_minor) || p.price_minor <= 0)) errs.push(`${o.offer_id}/${t.tier_id}: price must be positive minor units`)
    }
  }
  if (isPostPurchaseOnly(o)) {
    if (o.tiers.some(t => t.subscription || !t.one_time)) errs.push(`${o.offer_id}: a post_purchase offer sells one-time tiers only`)
    if ((o.addons ?? []).length || o.bonuses.length || o.order_bump_offer_ids.length || o.post_purchase_offer_ids.length)
      errs.push(`${o.offer_id}: a post_purchase offer has no add-ons, bonuses, bumps or post-purchase list of its own`)
    if (o.default_purchase !== 'one_time') errs.push(`${o.offer_id}: a post_purchase offer defaults to one_time`)
  }
  // every pack SKU of a version is of the version's formula generation
  const gen = formulaGenerationOf(o)
  // (product add-ons are sold in the generation their own product is switched to — src/lib/formula.ts — so only packs are checked)
  const pouchSkus = o.tiers.flatMap(t => [t.one_time, t.subscription?.acquisition, t.subscription?.renewal].flatMap(b => (b?.items ?? []).map(i => i.sku)))
  for (const sku of new Set(pouchSkus)) { const f = formulaOfSku(sku); if (f && f.generation !== gen) errs.push(`${o.offer_id}: ${sku} is Formula ${f.generation} in a Formula ${gen} version`) }
  const tierIds = new Set(o.tiers.map(t => t.tier_id))
  for (const b of o.bonuses) for (const tid of b.tier_ids ?? []) if (!tierIds.has(tid)) errs.push(`${o.offer_id}: bonus ${b.bonus_id} names unknown tier ${tid}`)
  const seen = new Set<string>()
  for (const a of o.addons ?? []) {
    const at = `${o.offer_id}/addon ${a.addon_id}`
    if (seen.has(a.addon_id)) errs.push(`${at}: duplicate addon_id`)
    seen.add(a.addon_id)
    if (!a.sku) errs.push(`${at}: sku required`)
    if (!Number.isInteger(a.qty) || a.qty < 1) errs.push(`${at}: qty must be a positive integer`)
    if (a.kind === 'protection' && (a.qty !== 1 || !SERVICE_SKUS.includes(a.sku))) errs.push(`${at}: protection is one ${SHIPPING_PROTECTION_SKU} per order`)
    if (a.kind === 'product' && SERVICE_SKUS.includes(a.sku)) errs.push(`${at}: a product add-on cannot use a service SKU`)
    if (!Number.isInteger(a.acquisition?.price_minor) || a.acquisition.price_minor <= 0) errs.push(`${at}: acquisition price must be positive minor units`)
    if (a.acquisition?.compare_at_minor !== undefined && a.acquisition.compare_at_minor <= a.acquisition.price_minor) errs.push(`${at}: compare_at must exceed price`)
    if (a.renewal && (!Number.isInteger(a.renewal.price_minor) || a.renewal.price_minor <= 0)) errs.push(`${at}: renewal price must be positive minor units`)
    if (a.recurring_on_subscription && !a.renewal) errs.push(`${at}: recurring_on_subscription needs a renewal price`)
  }
  return errs
}
