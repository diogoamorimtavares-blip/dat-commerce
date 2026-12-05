import { readFileSync } from 'node:fs'

/**
 * Brand registry — the ONE place a DR brand is described. A new brand is a registry entry (env/file JSON), never code
 * and never a Shopify account: brand = sales channel + publishable key + offer set + payment routing + seller entity +
 * Klaviyo account + pixel/GA4 + fulfilment target (Supply sales channel).
 *
 * Secrets are NEVER stored here: fields ending in `_env` name the environment variable that holds the secret.
 *
 * Sources, later wins (deep merge per brand):
 *   1. BUILT_IN (Ritora defaults, below)
 *   2. DR_BRAND_REGISTRY_FILE  — path to a JSON file `{ "<brand>": Partial<BrandConfig> }`
 *   3. DR_BRAND_REGISTRY_JSON  — the same shape inline (12-factor)
 */
export type FulfilmentTarget = 'supply' | 'none'
export type SellerEntityCode = 'pt' | 'uk' | 'hk'

export interface MarketConfig { country: string; currency: 'eur'; vatEnv: string; vatDefault: number; locale: string }

export interface BrandConfig {
  key: string                       // = datgummyos group_brands.key
  name: string
  salesChannelName: string          // Medusa sales channel (brand scope for products, carts, orders)
  publishableKeyEnv?: string        // env var holding the Medusa publishable key the storefront uses
  displayPrefix: string             // brand-namespaced order display ids
  displayOffset: number
  storefrontOrigin: string          // used for CAPI event_source_url and links
  markets: Record<string, MarketConfig>
  offers: { offer_ids: string[] }   // dr_offer records with this brand key; the ids the brand sells
  payments: {
    provider_order: string[]        // button order in checkout
    seller_entity: { default: SellerEntityCode | null; by_provider: Partial<Record<string, SellerEntityCode>> }
  }
  klaviyo: { public_key?: string; private_key_env: string; list_id?: string }
  tracking: { meta_pixel_id?: string; meta_capi_token_env: string; ga4_measurement_id?: string; ga4_api_secret_env?: string }
  fulfilment: {
    target: FulfilmentTarget
    supply_channel_key: string      // datgummyos sales_channels.key
    supply_store_domain: string     // datgummyos sales_channels.external_ref (channel_orders.store_domain)
  }
}

const BUILT_IN: Record<string, BrandConfig> = {
  ritora: {
    key: 'ritora',
    name: 'Ritora',
    salesChannelName: 'Ritora',
    publishableKeyEnv: 'RITORA_PUBLISHABLE_KEY',
    displayPrefix: 'RIT-',
    displayOffset: 10000,
    storefrontOrigin: 'https://ritora.shop',
    markets: {
      es: { country: 'es', currency: 'eur', vatEnv: 'VAT_ES', vatDefault: 10, locale: 'es-ES' },
      fr: { country: 'fr', currency: 'eur', vatEnv: 'VAT_FR', vatDefault: 5.5, locale: 'fr-FR' },
    },
    offers: { offer_ids: ['ritora-relax', 'ritora-metabolism', 'ritora-routine'] },
    payments: { provider_order: ['stripe', 'airwallex', 'paypal'], seller_entity: { default: null, by_provider: {} } },
    klaviyo: { private_key_env: 'KLAVIYO_PRIVATE_KEY' },
    tracking: { meta_capi_token_env: 'META_CAPI_TOKEN', ga4_api_secret_env: 'GA4_API_SECRET' },
    fulfilment: { target: 'none', supply_channel_key: 'ritora_dat_commerce', supply_store_domain: 'dat-commerce:ritora' },
  },
}

export const DEFAULT_BRAND = 'ritora'

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
function merge<T>(base: T, over: any): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T
  const out: any = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj((base as any)[k]) ? merge((base as any)[k], v) : v
  return out
}

const SECRET_LOOKING = /(sk_live|sk_test|pk_live|rk_live|EAA[A-Za-z0-9]{20}|-----BEGIN|shpat_|shpss_)/
export function validateBrand(b: BrandConfig): string[] {
  const e: string[] = []
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(b.key ?? '')) e.push(`brand key "${b.key}" must match group_brands.key format`)
  if (!b.salesChannelName) e.push(`${b.key}: salesChannelName required`)
  if (!b.displayPrefix) e.push(`${b.key}: displayPrefix required`)
  if (!b.markets || !Object.keys(b.markets).length) e.push(`${b.key}: at least one market`)
  if (!['supply', 'none'].includes(b.fulfilment?.target)) e.push(`${b.key}: fulfilment.target must be supply|none (got ${b.fulfilment?.target})`)
  if (b.fulfilment?.target === 'supply' && (!b.fulfilment.supply_channel_key || !b.fulfilment.supply_store_domain))
    e.push(`${b.key}: supply target needs supply_channel_key + supply_store_domain`)
  if (b.fulfilment?.supply_store_domain && !/^dat-commerce:[a-z][a-z0-9_]{1,39}$/.test(b.fulfilment.supply_store_domain))
    e.push(`${b.key}: supply_store_domain must be dat-commerce:<brand>`)
  const ents = [b.payments?.seller_entity?.default, ...Object.values(b.payments?.seller_entity?.by_provider ?? {})]
  for (const s of ents) if (s != null && !['pt', 'uk', 'hk'].includes(s)) e.push(`${b.key}: seller entity "${s}" must be pt|uk|hk`)
  if (SECRET_LOOKING.test(JSON.stringify(b))) e.push(`${b.key}: registry contains what looks like a secret; use *_env names`)
  return e
}

/** Loads (and validates) the registry from built-ins + file + env. Throws on an invalid brand: a misconfigured brand must not boot. */
export function loadBrandRegistry(env: NodeJS.ProcessEnv = process.env): Record<string, BrandConfig> {
  let over: Record<string, any> = {}
  if (env.DR_BRAND_REGISTRY_FILE) over = merge(over, JSON.parse(readFileSync(env.DR_BRAND_REGISTRY_FILE, 'utf8')))
  if (env.DR_BRAND_REGISTRY_JSON) over = merge(over, JSON.parse(env.DR_BRAND_REGISTRY_JSON))
  const out: Record<string, BrandConfig> = {}
  for (const key of new Set([...Object.keys(BUILT_IN), ...Object.keys(over)])) {
    const b = merge(BUILT_IN[key] ?? ({} as BrandConfig), { ...over[key], key }) as BrandConfig
    // Fulfilment target: per-brand env override FULFILMENT_TARGET_<BRAND>, then global FULFILMENT_TARGET, else registry.
    const t = env[`FULFILMENT_TARGET_${key.toUpperCase()}`] ?? (over[key]?.fulfilment?.target ? undefined : env.FULFILMENT_TARGET)
    if (t) b.fulfilment = { ...b.fulfilment, target: t.trim().toLowerCase() as FulfilmentTarget }
    const errs = validateBrand(b)
    if (errs.length) throw new Error(`invalid brand registry: ${errs.join('; ')}`)
    out[key] = b
  }
  return out
}

let cache: Record<string, BrandConfig> | null = null
/** Registry for the running process (env read once). `resetBrandRegistry()` in tests. */
export function brands(): Record<string, BrandConfig> { return (cache ??= loadBrandRegistry()) }
export function resetBrandRegistry() { cache = null }
export function getBrand(key: string = DEFAULT_BRAND): BrandConfig {
  const b = brands()[key]
  if (!b) throw new Error(`unknown brand "${key}"`)
  return b
}

/** Back-compat view (existing callers use BRANDS.ritora / BRANDS[brand]). */
export const BRANDS: Record<string, BrandConfig> = new Proxy({} as Record<string, BrandConfig>, {
  get: (_t, k: string) => brands()[k],
  ownKeys: () => Reflect.ownKeys(brands()),
  getOwnPropertyDescriptor: (_t, k: string) => (k in brands() ? { enumerable: true, configurable: true, value: brands()[k] } : undefined),
  has: (_t, k: string) => k in brands(),
})

export function vatRate(market: string, brand = DEFAULT_BRAND): number {
  const m = getBrand(brand).markets[market]
  const v = process.env[m.vatEnv]
  return v !== undefined && v !== '' ? Number(v) : m.vatDefault
}
export function brandDisplayId(displayId: number, brand = DEFAULT_BRAND): string {
  const b = getBrand(brand)
  return `${b.displayPrefix}${b.displayOffset + displayId}`
}

/**
 * Seller (merchant-of-record) entity for money records: DR_PAYMENT_ENTITY_<PROVIDER> (existing env) →
 * brand.payments.seller_entity.by_provider → brand default → null. NULL means "unattributed" downstream (Finance never guesses).
 * datgummyos doctrine (ADR-2026-10-08-eu-seller-entity): the default seller is PT unless recorded otherwise — the owner
 * decides Ritora's entity (F-1); the registry records it.
 */
export function brandSellerEntity(provider: string, brand = DEFAULT_BRAND, env: NodeJS.ProcessEnv = process.env): SellerEntityCode | null {
  const v = env[`DR_PAYMENT_ENTITY_${provider.toUpperCase()}`]?.trim().toLowerCase()
  if (v === 'pt' || v === 'uk' || v === 'hk') return v
  const s = getBrand(brand).payments.seller_entity
  return s.by_provider[provider] ?? s.default ?? null
}
