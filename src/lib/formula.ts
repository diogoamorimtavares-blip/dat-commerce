import { FORMULA_SKUS, formulaGenerationOf, formulaOfSku, packProducts, type FormulaGeneration, type FormulaProduct, type OfferAddon, type OfferVersion } from '../../contracts/offer'

/**
 * Formula 2 activation (owner, final 2026-12-06: the pouches shipping from today ARE Formula 2). ONE manual switch per
 * product, `RITORA_F2_ACTIVE` (comma list of relax / metabolism). UNSET = both ON (the default); `none` (or an empty value)
 * = both off, i.e. back to Formula 1. Read on every call, so a restart with a new value flips it. No automatic switch on
 * stock, no preorder: the switch decides which offer VERSION is served and which SKU goes to the warehouse.
 *
 *  - Formula 2 versions (offers v6, `formula_generation: 2`) are served only when every product their packs sell is
 *    switched on (the routine needs both). Otherwise the latest Formula 1 version is served, exactly as before.
 *  - An exact version (an order / subscription snapshot) always resolves, whatever the switch.
 *  - Product add-ons (the complement pouch of the other protocol) are sold in the generation that product is currently
 *    switched to, so relax and metabolism can be switched independently. Prices are identical across generations.
 *  - Existing F1 subscriptions keep their records (F1 SKU, price, cadence) unchanged. Because only Formula 2 is produced,
 *    a renewal ORDER (and every fulfilment payload) carries the product's ACTIVE SKU — `activeSku` — so the warehouse gets
 *    the pouch it actually has; the line keeps `ordered_sku` (the SKU the subscription was sold with).
 */
export const DEFAULT_F2_ACTIVE = 'relax,metabolism'
export function activeF2Products(env: NodeJS.ProcessEnv = process.env): Set<FormulaProduct> {
  const out = new Set<FormulaProduct>()
  if (env.RITORA_F2_ACTIVE === undefined) return new Set<FormulaProduct>(['relax', 'metabolism'])
  for (const p of String(env.RITORA_F2_ACTIVE ?? '').split(',').map(x => x.trim().toLowerCase())) if (p === 'relax' || p === 'metabolism') out.add(p)
  return out
}

/** Whether a version may be served as the CURRENT version of its offer. */
export function isServable(o: Pick<OfferVersion, 'tiers' | 'formula_generation'>, active = activeF2Products()): boolean {
  if (formulaGenerationOf(o) === 1) return true
  const products = packProducts(o)
  return products.length > 0 && products.every(p => active.has(p))
}

export const generationFor = (product: FormulaProduct, active = activeF2Products()): FormulaGeneration => (active.has(product) ? 2 : 1)

/** A product add-on's SKU in the generation its product is switched to (protection and unknown SKUs unchanged). */
export function addonInActiveGeneration(a: OfferAddon, active = activeF2Products()): OfferAddon {
  const f = a.kind === 'product' ? formulaOfSku(a.sku) : null
  if (!f) return a
  const sku = FORMULA_SKUS[f.product][generationFor(f.product, active)]
  return sku === a.sku ? a : { ...a, sku }
}

/** The offer as served: `formula_generation` always present, product add-ons in their active generation. */
export function servedOffer(o: OfferVersion, active = activeF2Products()): OfferVersion {
  return { ...o, formula_generation: formulaGenerationOf(o), ...(o.addons ? { addons: o.addons.map(a => addonInActiveGeneration(a, active)) } : {}) }
}

/** The SKU that physically ships for a pouch SKU: the same product in its active generation (other SKUs unchanged). */
export function activeSku(sku: string, active = activeF2Products()): string {
  const f = formulaOfSku(sku)
  return f ? FORMULA_SKUS[f.product][generationFor(f.product, active)] : sku
}

/** Formula generation of a line's SKU (pouches only), for API output. */
export const lineFormula = (sku: string): { formula_generation?: FormulaGeneration } => { const f = formulaOfSku(sku); return f ? { formula_generation: f.generation } : {} }
