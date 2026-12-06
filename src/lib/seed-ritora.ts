import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ContainerRegistrationKeys, Modules, ProductStatus } from '@medusajs/framework/utils'
import {
  createApiKeysWorkflow, createInventoryItemsWorkflow, createProductVariantsWorkflow, updateProductOptionsWorkflow, createInventoryLevelsWorkflow, createProductsWorkflow, createRegionsWorkflow, createSalesChannelsWorkflow,
  createShippingOptionsWorkflow, createShippingProfilesWorkflow, createStockLocationsWorkflow,
  createTaxRegionsWorkflow, linkSalesChannelsToApiKeyWorkflow, linkSalesChannelsToStockLocationWorkflow,
  updateStoresWorkflow,
} from '@medusajs/medusa/core-flows'
import { validateOffer, type OfferVersion } from '../../contracts/offer'
import { validateFunnel, type FunnelVersion } from '../../contracts/funnel'
import { CATALOGUE_TITLES } from '../../contracts/naming'
import { FORMULA_SKUS } from '../../contracts/offer'
import { BRANDS, vatRate } from './brand'
import { needsImages, packImages } from './product-images'

const brand = BRANDS.ritora
const log = (m: string) => console.log(`[seed:ritora] ${m}`)

export function loadFunnels(): FunnelVersion[] {
  return (JSON.parse(readFileSync(path.join(process.cwd(), 'contracts', 'provisional-funnels.json'), 'utf8')) as { funnels: FunnelVersion[] }).funnels
}

export function loadOffers(): OfferVersion[] {
  const file = path.join(process.cwd(), 'contracts', 'provisional-offers.json')
  // `offers` = the served versions (relax / metabolism v7 complementary packs, routine v6, pp v2); `superseded_offers` = the
  // previous served versions (relax / metabolism v6, single-product packs) kept so their orders / subscriptions resolve their
  // exact version; `formula1_offers` = the Formula 1 versions (served when F2 is switched off). All are upserted (idempotent).
  const { offers, superseded_offers, formula1_offers } = JSON.parse(readFileSync(file, 'utf8')) as { offers: OfferVersion[]; superseded_offers?: OfferVersion[]; formula1_offers?: OfferVersion[] }
  return [...offers, ...(superseded_offers ?? []), ...(formula1_offers ?? [])]
}

/** Pack shots (pack-hero = 1 pouch, multipack = 5 pouches), brand-hosted — never a Shopify CDN (src/lib/product-images.ts). */
export const PACK_IMAGES: Record<string, string[]> = packImages()

/** EUR prices (incl. shipping options) are VAT-INCLUSIVE, like the product lines. Without this the 3.90 shipping gets VAT added on top
 *  (found by the fulfilment proof: order total 44.28 vs quoted 43.89). Idempotent; also self-heals via createSession. */
let taxInclusiveDone = false
export async function ensureTaxInclusivePrices(container: any) {
  if (taxInclusiveDone) return
  const pricing = container.resolve(Modules.PRICING)
  const have = await pricing.listPricePreferences({ attribute: 'currency_code', value: 'eur' })
  if (!have.length) await pricing.createPricePreferences({ attribute: 'currency_code', value: 'eur', is_tax_inclusive: true })
  else if (!have[0].is_tax_inclusive) await pricing.updatePricePreferences(have[0].id, { is_tax_inclusive: true })
  taxInclusiveDone = true
}

/** Idempotent: sets thumbnail + images on products that have none, and replaces legacy Shopify-CDN images (never overwrites
 *  admin-uploaded images). Safe on already-seeded DBs: `npm run seed:images`. Base URL: DR_PRODUCT_IMAGE_BASE. */
export async function attachPackImages(container: any) {
  const prod = container.resolve(Modules.PRODUCT)
  const images = packImages()
  for (const p of await prod.listProducts({}, { relations: ['images'] })) {
    const urls = images[p.handle]
    if (!urls || !needsImages(p.images)) continue
    await prod.updateProducts(p.id, { thumbnail: urls[0], images: urls.map(url => ({ url })) })
    log(`images attached: ${p.handle}`)
  }
}

/** Products. Format is metadata (gummy today; capsules/drops/powders later) — nothing in the model assumes gummies. */
const PRODUCTS = [
  { handle: 'ritora-relax', title: CATALOGUE_TITLES['ritora-relax'].title, sku: 'RIT-RELAX-POUCH-30', format: 'gummy', servings: 30, price: 3999 },
  { handle: 'ritora-metabolism', title: CATALOGUE_TITLES['ritora-metabolism'].title, sku: 'RIT-METAB-POUCH-30', format: 'gummy', servings: 30, price: 3999 },
]

/**
 * Formula 2 variants (2026-12-06): a second variant on the SAME product (title unchanged), own SKU + inventory item, same
 * price. metadata.formula_generation = 2 (the Formula 1 variant gets 1). Which one is SOLD is the offer version served
 * (src/lib/formula.ts, RITORA_F2_ACTIVE, default both on); F1 variants stay for existing orders / subscriptions.
 */
export const F2_OPTION_VALUE = 'Pouch 30 · Formula 2'
const F2_VARIANTS = [
  { handle: 'ritora-relax', title: CATALOGUE_TITLES['ritora-relax'].title, sku: FORMULA_SKUS.relax[2], f1: FORMULA_SKUS.relax[1], price: 3999 },
  { handle: 'ritora-metabolism', title: CATALOGUE_TITLES['ritora-metabolism'].title, sku: FORMULA_SKUS.metabolism[2], f1: FORMULA_SKUS.metabolism[1], price: 3999 },
]

/** Service products (2026-12-06): real variants priced on the order, NOT inventory-managed and never shipped to Supply
 *  (contracts/offer.ts SERVICE_SKUS). Created when missing (idempotent); afterwards only the customer-facing title is kept current. */
const SERVICE_PRODUCTS = [
  { handle: 'ritora-shipping-protection', title: CATALOGUE_TITLES['ritora-shipping-protection'].title, sku: 'RIT-SHIP-PROTECT', price: 495 },
]

/**
 * Customer-facing catalogue names (brand spec 2026-12-06, contracts/naming.ts CATALOGUE_TITLES) for products that already exist:
 * the patch each product needs (title + metadata.title_i18n), or nothing when it is current. Pure; handles, SKUs, variants,
 * prices and every other field are never touched, so existing subscriptions and orders are unaffected.
 */
export function catalogueTitlePatches(products: { id: string; handle: string; title?: string | null; metadata?: Record<string, unknown> | null }[]) {
  const out: { id: string; handle: string; from: string | null; title: string; metadata: Record<string, unknown> }[] = []
  for (const p of products) {
    const want = CATALOGUE_TITLES[p.handle]
    if (!want) continue
    const i18n = (p.metadata as any)?.title_i18n
    if (p.title === want.title && JSON.stringify(i18n ?? null) === JSON.stringify(want.title_i18n)) continue
    out.push({ id: p.id, handle: p.handle, from: p.title ?? null, title: want.title, metadata: { ...(p.metadata ?? {}), title_i18n: want.title_i18n } })
  }
  return out
}

/** Idempotent: renames existing Ritora products in place (live DB) — `npm run seed` runs it on every seed. */
export async function ensureCatalogueTitles(container: any): Promise<string[]> {
  const prod = container.resolve(Modules.PRODUCT)
  const patches = catalogueTitlePatches(await prod.listProducts({ handle: Object.keys(CATALOGUE_TITLES) }))
  for (const p of patches) {
    await prod.updateProducts(p.id, { title: p.title, metadata: p.metadata })
    log(`product ${p.handle} renamed: ${p.from ?? '(none)'} -> ${p.title}`)
  }
  return patches.map(p => p.handle)
}

/** Initial stocked quantity for a NEW inventory level (env RITORA_INITIAL_STOCK, default 0). Existing levels are never touched. */
export function initialStockQuantity(raw = process.env.RITORA_INITIAL_STOCK): number {
  const n = Number(raw)
  return raw !== undefined && raw !== '' && Number.isInteger(n) && n >= 0 ? n : 0
}

/**
 * Inventory tracking ON (as in production): one inventory item per pouch SKU (RIT-RELAX-POUCH-30 / RIT-METAB-POUCH-30), linked to
 * its variant with required_quantity 1, stocked at the Portugal warehouse. The Routine offer sells both SKUs as lines, so it draws
 * from both items. Idempotent: reuses an item by SKU, creates a missing level at `initialStockQuantity()`, never changes a level's
 * quantity, and only links / flags a variant that is not already managed.
 */
export async function ensureRitoraInventory(container: any, locationId: string, qty = initialStockQuantity()): Promise<Record<string, string>> {
  const inventory = container.resolve(Modules.INVENTORY)
  const ids: Record<string, string> = {}
  for (const p of [...PRODUCTS, ...F2_VARIANTS]) {
    let [item] = await inventory.listInventoryItems({ sku: p.sku })
    if (!item) {
      ;[item] = (await createInventoryItemsWorkflow(container).run({
        input: { items: [{ sku: p.sku, title: p.title, requires_shipping: true, location_levels: [{ location_id: locationId, stocked_quantity: qty }] }] },
      })).result
      log(`inventory item ${p.sku} created (${qty} at Portugal warehouse)`)
    } else {
      const [lvl] = await inventory.listInventoryLevels({ inventory_item_id: item.id, location_id: locationId })
      if (!lvl) await createInventoryLevelsWorkflow(container).run({ input: { inventory_levels: [{ inventory_item_id: item.id, location_id: locationId, stocked_quantity: qty }] } })
    }
    ids[p.sku] = item.id
  }
  return ids
}

/** Idempotent: adds the Formula 2 variant (option value, SKU, price, inventory link, metadata) to each product that lacks it,
 *  and stamps formula_generation on the existing variants. Never touches a price, SKU or stock level that exists. */
export async function ensureFormula2Variants(container: any, itemIds: Record<string, string>) {
  const prod = container.resolve(Modules.PRODUCT)
  for (const f of F2_VARIANTS) {
    const [p] = await prod.listProducts({ handle: f.handle }, { relations: ['options', 'options.values', 'variants'] })
    if (!p) continue
    for (const v of p.variants ?? []) {
      const gen = v.sku === f.sku ? 2 : v.sku === f.f1 ? 1 : null
      if (gen && v.metadata?.formula_generation !== gen) await prod.updateProductVariants(v.id, { metadata: { ...(v.metadata ?? {}), formula_generation: gen } })
    }
    if ((p.variants ?? []).some((v: any) => v.sku === f.sku)) continue
    const opt = (p.options ?? []).find((o: any) => o.title === 'Pack')
    if (!opt) throw new Error(`product ${f.handle} has no Pack option`)
    // the option value must exist on the option AND be in this product's allowed subset (Medusa 2.23 product↔option pivot)
    const [full] = await prod.listProductOptions({ id: opt.id }, { relations: ['values'] })
    let value = (full?.values ?? []).find((v: any) => v.value === F2_OPTION_VALUE)
    if (!value) {
      await updateProductOptionsWorkflow(container).run({ input: { selector: { id: opt.id }, update: { values: [...(full?.values ?? []).map((v: any) => v.value), F2_OPTION_VALUE] } } })
      value = ((await prod.listProductOptions({ id: opt.id }, { relations: ['values'] }))[0]?.values ?? []).find((v: any) => v.value === F2_OPTION_VALUE)
    }
    if (!(opt.values ?? []).some((v: any) => v.value === F2_OPTION_VALUE)) await prod.updateProductOptionValuesOnProduct({ product_id: p.id, product_option_id: opt.id, add: [value.id] })
    await createProductVariantsWorkflow(container).run({ input: { product_variants: [{
      product_id: p.id, title: F2_OPTION_VALUE, sku: f.sku, manage_inventory: true, allow_backorder: false, options: { Pack: F2_OPTION_VALUE },
      metadata: { formula_generation: 2 }, prices: [{ amount: f.price / 100, currency_code: 'eur' }],
      inventory_items: [{ inventory_item_id: itemIds[f.sku], required_quantity: 1 }],
    }] } as any })
    log(`Formula 2 variant ${f.sku} added to ${f.handle}`)
  }
}

/** Existing variants (seeded before inventory tracking): manage_inventory true + link to the SKU's item, if not already linked. */
async function linkExistingVariants(container: any, itemIds: Record<string, string>) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const prod = container.resolve(Modules.PRODUCT)
  const { data } = await query.graph({ entity: 'variant', fields: ['id', 'sku', 'manage_inventory', 'inventory_items.inventory_item_id'], filters: { sku: Object.keys(itemIds) } })
  for (const v of data) {
    if (!(v.inventory_items ?? []).some((i: any) => i?.inventory_item_id)) {
      await link.create({ [Modules.PRODUCT]: { variant_id: v.id }, [Modules.INVENTORY]: { inventory_item_id: itemIds[v.sku] }, data: { required_quantity: 1 } })
      log(`variant ${v.sku} linked to inventory`)
    }
    if (!v.manage_inventory) await prod.updateProductVariants(v.id, { manage_inventory: true })
  }
}

export async function seedRitora(container: any) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const fulfillment = container.resolve(Modules.FULFILLMENT)
  const storeModule = container.resolve(Modules.STORE)
  const pricing = container.resolve(Modules.PRICING)

  // 1. validate + upsert offers (versioned)
  const offers = loadOffers()
  for (const o of offers) {
    const errs = validateOffer(o)
    if (errs.length) throw new Error(`invalid offer: ${errs.join('; ')}`)
  }
  const offerSvc: any = container.resolve('dr_offer')
  for (const o of offers) {
    const [ex] = await offerSvc.listOfferVersionRecords({ offer_id: o.offer_id, version: o.version })
    if (ex) await offerSvc.updateOfferVersionRecords({ id: ex.id, status: o.status, brand: o.brand, data: o })
    else await offerSvc.createOfferVersionRecords({ offer_id: o.offer_id, version: o.version, status: o.status, brand: o.brand, data: o })
  }
  // funnels: seed only when the funnel has no stored version, so edits made via /admin/dr/funnels are never overwritten
  for (const f of loadFunnels()) {
    const errs = validateFunnel(f); if (errs.length) throw new Error(`invalid funnel: ${errs.join('; ')}`)
    const [ex] = await offerSvc.listFunnelVersionRecords({ funnel_id: f.funnel_id })
    if (!ex) await offerSvc.createFunnelVersionRecords({ funnel_id: f.funnel_id, version: f.version, status: f.status, brand: f.brand, data: f })
  }
  log(`offers upserted: ${offers.map(o => `${o.offer_id}@${o.version}`).join(', ')}`)

  // 2. store
  const [store] = await storeModule.listStores()
  await updateStoresWorkflow(container).run({
    input: { selector: { id: store.id }, update: { supported_currencies: [{ currency_code: 'eur', is_default: true }] } },
  })

  // 3. sales channel + publishable key
  let [sc] = await container.resolve(Modules.SALES_CHANNEL).listSalesChannels({ name: brand.salesChannelName })
  if (!sc) {
    ;[sc] = (await createSalesChannelsWorkflow(container).run({
      input: { salesChannelsData: [{ name: brand.salesChannelName, description: 'Ritora storefront' }] },
    })).result
  }
  const apiKeyModule = container.resolve(Modules.API_KEY)
  let [pk] = await apiKeyModule.listApiKeys({ type: 'publishable', title: 'Ritora storefront' })
  if (!pk) {
    ;[pk] = (await createApiKeysWorkflow(container).run({
      input: { api_keys: [{ title: 'Ritora storefront', type: 'publishable', created_by: '' }] },
    })).result
    await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: pk.id, add: [sc.id] } })
  }

  // 4. regions ES + FR (EUR, tax-inclusive) + tax regions
  const regionModule = container.resolve(Modules.REGION)
  const existing = await regionModule.listRegions({})
  const regionIds: Record<string, string> = {}
  for (const [market, m] of Object.entries(brand.markets)) {
    let r = existing.find((x: any) => x.metadata?.market === market)
    if (!r) {
      ;[r] = (await createRegionsWorkflow(container).run({
        input: { regions: [{ name: market.toUpperCase(), currency_code: m.currency, countries: [m.country], payment_providers: ['pp_system_default', ...(process.env.STRIPE_API_KEY ? ['pp_stripe_stripe'] : []), ...(process.env.PAYPAL_CLIENT_ID ? ['pp_paypal_paypal'] : []), ...(process.env.AIRWALLEX_CLIENT_ID && process.env.AIRWALLEX_API_KEY ? ['pp_airwallex_airwallex'] : [])], metadata: { market, brand: 'ritora' } }] },
      })).result
      await createTaxRegionsWorkflow(container).run({
        input: [{ country_code: m.country, provider_id: 'tp_system', default_tax_rate: { rate: vatRate(market), name: `VAT ${market.toUpperCase()}`, code: `vat-${market}` } }],
      }).catch((e: any) => log(`tax region ${market}: ${e.message}`))
    }
    const [pref] = await pricing.listPricePreferences({ attribute: 'region_id', value: r.id })
    if (pref) await pricing.updatePricePreferences(pref.id, { is_tax_inclusive: true })
    else await pricing.createPricePreferences({ attribute: 'region_id', value: r.id, is_tax_inclusive: true })
    regionIds[market] = r.id
  }

  // 5. stock location (Portugal warehouse) + fulfilment set + shipping options
  let [loc] = await container.resolve(Modules.STOCK_LOCATION).listStockLocations({ name: 'Portugal warehouse' })
  if (!loc) {
    ;[loc] = (await createStockLocationsWorkflow(container).run({
      input: { locations: [{ name: 'Portugal warehouse', address: { city: 'Lisboa', country_code: 'PT', address_1: '' } }] },
    })).result
    await link.create({ [Modules.STOCK_LOCATION]: { stock_location_id: loc.id }, [Modules.FULFILLMENT]: { fulfillment_provider_id: 'manual_manual' } })
    await linkSalesChannelsToStockLocationWorkflow(container).run({ input: { id: loc.id, add: [sc.id] } })
    let [profile] = await fulfillment.listShippingProfiles({ type: 'default' })
    if (!profile) {
      ;[profile] = (await createShippingProfilesWorkflow(container).run({ input: { data: [{ name: 'Default', type: 'default' }] } })).result
    }
    const fset = await fulfillment.createFulfillmentSets({
      name: 'Ritora EU shipping', type: 'shipping',
      service_zones: [{ name: 'ES-FR', geo_zones: Object.values(brand.markets).map(m => ({ country_code: m.country, type: 'country' as const })) }],
    })
    await link.create({ [Modules.STOCK_LOCATION]: { stock_location_id: loc.id }, [Modules.FULFILLMENT]: { fulfillment_set_id: fset.id } })
    const rules = [{ attribute: 'enabled_in_store', value: 'true', operator: 'eq' }, { attribute: 'is_return', value: 'false', operator: 'eq' }]
    const mk = (name: string, code: string, amountMajor: number) => ({
      name, price_type: 'flat' as const, provider_id: 'manual_manual', service_zone_id: fset.service_zones[0].id, shipping_profile_id: profile.id,
      type: { label: name, description: name, code },
      prices: [{ currency_code: 'eur', amount: amountMajor }],
      rules,
    })
    await createShippingOptionsWorkflow(container).run({ input: [mk('Free shipping', 'ship-free', 0), mk('Standard shipping 3.90', 'ship-390', 3.9)] as any })
  }

  // 6. inventory items + levels, then products (format is metadata; inventory-managed, required_quantity 1 per pouch)
  const itemIds = await ensureRitoraInventory(container, loc.id)
  const prod = container.resolve(Modules.PRODUCT)
  const have = new Set((await prod.listProducts({})).map((p: any) => p.handle))
  const [profile] = await fulfillment.listShippingProfiles({ type: 'default' })
  for (const p of PRODUCTS) {
    if (have.has(p.handle)) continue
    await createProductsWorkflow(container).run({
      input: { products: [{
        title: p.title, handle: p.handle, status: ProductStatus.PUBLISHED, shipping_profile_id: profile.id,
        sales_channels: [{ id: sc.id }],
        options: [{ title: 'Pack', values: ['Pouch 30'] }],
        metadata: { brand: 'ritora', format: p.format, servings_per_pack: p.servings, supply_days: p.servings, title_i18n: CATALOGUE_TITLES[p.handle].title_i18n },
        variants: [{ title: 'Pouch 30', sku: p.sku, manage_inventory: true, inventory_items: [{ inventory_item_id: itemIds[p.sku], required_quantity: 1 }], options: { Pack: 'Pouch 30' },
          prices: [{ amount: p.price / 100, currency_code: 'eur' }] }],
      }] },
    })
  }
  for (const p of SERVICE_PRODUCTS) {
    if (have.has(p.handle)) continue
    await createProductsWorkflow(container).run({
      input: { products: [{
        title: p.title, handle: p.handle, status: ProductStatus.PUBLISHED, shipping_profile_id: profile.id, sales_channels: [{ id: sc.id }],
        options: [{ title: 'Type', values: ['Protection'] }], metadata: { brand: 'ritora', kind: 'service', title_i18n: CATALOGUE_TITLES[p.handle].title_i18n },
        variants: [{ title: 'Protection', sku: p.sku, manage_inventory: false, options: { Type: 'Protection' }, prices: [{ amount: p.price / 100, currency_code: 'eur' }] }],
      }] },
    })
    log(`service product ${p.sku} created`)
  }
  await ensureCatalogueTitles(container)
  await ensureFormula2Variants(container, itemIds)
  await linkExistingVariants(container, itemIds)
  await attachPackImages(container)
  await ensureTaxInclusivePrices(container)
  log(`done. channel=${sc.id} publishable_key=${pk.token}`)
  return { sales_channel_id: sc.id, publishable_key: pk.token as string, regionIds }
}
