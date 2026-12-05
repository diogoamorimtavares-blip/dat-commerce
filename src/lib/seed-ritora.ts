import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ContainerRegistrationKeys, Modules, ProductStatus } from '@medusajs/framework/utils'
import {
  createApiKeysWorkflow, createProductsWorkflow, createRegionsWorkflow, createSalesChannelsWorkflow,
  createShippingOptionsWorkflow, createShippingProfilesWorkflow, createStockLocationsWorkflow,
  createTaxRegionsWorkflow, linkSalesChannelsToApiKeyWorkflow, linkSalesChannelsToStockLocationWorkflow,
  updateStoresWorkflow,
} from '@medusajs/medusa/core-flows'
import { validateOffer, type OfferVersion } from '../../contracts/offer'
import { validateFunnel, type FunnelVersion } from '../../contracts/funnel'
import { BRANDS, vatRate } from './brand'

const brand = BRANDS.ritora
const log = (m: string) => console.log(`[seed:ritora] ${m}`)

export function loadFunnels(): FunnelVersion[] {
  return (JSON.parse(readFileSync(path.join(process.cwd(), 'contracts', 'provisional-funnels.json'), 'utf8')) as { funnels: FunnelVersion[] }).funnels
}

export function loadOffers(): OfferVersion[] {
  const file = path.join(process.cwd(), 'contracts', 'provisional-offers.json')
  const { offers } = JSON.parse(readFileSync(file, 'utf8')) as { offers: OfferVersion[] }
  return offers
}

/** Pack shots already used by the live storefront (datsites src/sites/dr-lab/media/asset-slots.ts RITORA_ASSETS: pack-hero = 1 pouch, multipack = 5 pouches). */
const CDN = 'https://cdn.shopify.com/s/files/1/0836/5948/9496/files'
export const PACK_IMAGES: Record<string, string[]> = {
  'ritora-relax': [`${CDN}/relax_1.png`, `${CDN}/relax_5.png`],
  'ritora-metabolism': [`${CDN}/metabolism_1.png`, `${CDN}/metabolism_5.png`],
}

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

/** Idempotent: sets thumbnail + images on products that have none (never overwrites admin-uploaded images). Safe on already-seeded DBs. */
export async function attachPackImages(container: any) {
  const prod = container.resolve(Modules.PRODUCT)
  for (const p of await prod.listProducts({}, { relations: ['images'] })) {
    const urls = PACK_IMAGES[p.handle]
    if (!urls || p.images?.length) continue
    await prod.updateProducts(p.id, { thumbnail: urls[0], images: urls.map(url => ({ url })) })
    log(`images attached: ${p.handle}`)
  }
}

/** Products. Format is metadata (gummy today; capsules/drops/powders later) — nothing in the model assumes gummies. */
const PRODUCTS = [
  { handle: 'ritora-relax', title: 'Ritora Relax', sku: 'RIT-RELAX-POUCH-30', format: 'gummy', servings: 30, price: 3999 },
  { handle: 'ritora-metabolism', title: 'Ritora Metabolism', sku: 'RIT-METAB-POUCH-30', format: 'gummy', servings: 30, price: 3999 },
]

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

  // 6. products (format is metadata; not inventory-managed — stock truth lives in DAT Supply)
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
        metadata: { brand: 'ritora', format: p.format, servings_per_pack: p.servings, supply_days: p.servings },
        variants: [{ title: 'Pouch 30', sku: p.sku, manage_inventory: false, options: { Pack: 'Pouch 30' },
          prices: [{ amount: p.price / 100, currency_code: 'eur' }] }],
      }] },
    })
  }
  await attachPackImages(container)
  await ensureTaxInclusivePrices(container)
  log(`done. channel=${sc.id} publishable_key=${pk.token}`)
  return { sales_channel_id: sc.id, publishable_key: pk.token as string, regionIds }
}
