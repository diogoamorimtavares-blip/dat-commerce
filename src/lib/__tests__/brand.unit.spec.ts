import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BRANDS, brandDisplayId, brandSellerEntity, getBrand, loadBrandRegistry, resetBrandRegistry, validateBrand, vatRate } from '../brand'

const ENV = ['FULFILMENT_TARGET', 'FULFILMENT_TARGET_RITORA', 'FULFILMENT_TARGET_NOVA', 'DR_BRAND_REGISTRY_JSON', 'DR_BRAND_REGISTRY_FILE', 'DR_PAYMENT_ENTITY_STRIPE', 'VAT_ES']
const saved: Record<string, string | undefined> = {}
beforeEach(() => { ENV.forEach(k => { saved[k] = process.env[k]; delete process.env[k] }); resetBrandRegistry() })
afterEach(() => { ENV.forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }); resetBrandRegistry() })

const nova = {
  name: 'Nova', salesChannelName: 'Nova', displayPrefix: 'NOV-', displayOffset: 1000, storefrontOrigin: 'https://nova.example',
  markets: { de: { country: 'de', currency: 'eur', vatEnv: 'VAT_DE', vatDefault: 7, locale: 'de-DE' } },
  offers: { offer_ids: ['nova-sleep'] },
  payments: { provider_order: ['stripe'], seller_entity: { default: 'pt', by_provider: {} } },
  klaviyo: { public_key: 'PubKey1', private_key_env: 'NOVA_KLAVIYO_PRIVATE_KEY' },
  tracking: { meta_pixel_id: '123', meta_capi_token_env: 'NOVA_META_CAPI_TOKEN' },
  fulfilment: { target: 'supply', supply_channel_key: 'nova_dat_commerce', supply_store_domain: 'dat-commerce:nova' },
}

describe('brand registry', () => {
  it('ships Ritora with no Shopify and fulfilment target none by default', () => {
    const r = getBrand('ritora')
    expect(r.fulfilment).toEqual({ target: 'none', supply_channel_key: 'ritora_dat_commerce', supply_store_domain: 'dat-commerce:ritora' })
    expect(JSON.stringify(r)).not.toMatch(/shopify/i)
    expect(validateBrand(r)).toEqual([])
  })
  it('back-compat exports keep working', () => {
    expect(BRANDS.ritora.salesChannelName).toBe('Ritora'); expect(Object.keys(BRANDS)).toContain('ritora')
    expect(brandDisplayId(7)).toBe('RIT-10007'); expect(vatRate('es')).toBe(10)
    process.env.VAT_ES = '21'; expect(vatRate('es')).toBe(21)
  })
  it('a new brand is configuration only (env JSON), with its own channel, offers, Klaviyo, pixel and fulfilment', () => {
    process.env.DR_BRAND_REGISTRY_JSON = JSON.stringify({ nova })
    const reg = loadBrandRegistry()
    expect(Object.keys(reg).sort()).toEqual(['nova', 'ritora'])
    expect(reg.nova).toMatchObject({ key: 'nova', klaviyo: { private_key_env: 'NOVA_KLAVIYO_PRIVATE_KEY' }, fulfilment: { target: 'supply' } })
    resetBrandRegistry(); expect(brandDisplayId(5, 'nova')).toBe('NOV-1005'); expect(brandSellerEntity('stripe', 'nova')).toBe('pt')
  })
  it('loads from a file too; env JSON overrides the file; partial overrides deep-merge', () => {
    const p = join(tmpdir(), `brands-${process.pid}.json`)
    writeFileSync(p, JSON.stringify({ nova, ritora: { tracking: { meta_pixel_id: '1065250319377601' } } }))
    process.env.DR_BRAND_REGISTRY_FILE = p
    process.env.DR_BRAND_REGISTRY_JSON = JSON.stringify({ nova: { displayOffset: 2000 } })
    const reg = loadBrandRegistry()
    expect(reg.nova.displayOffset).toBe(2000); expect(reg.nova.displayPrefix).toBe('NOV-')
    expect(reg.ritora.tracking).toEqual({ meta_pixel_id: '1065250319377601', meta_capi_token_env: 'META_CAPI_TOKEN', ga4_api_secret_env: 'GA4_API_SECRET' })
  })
  it('fulfilment target: per-brand env > registry file > global env', () => {
    process.env.FULFILMENT_TARGET = 'supply'
    expect(loadBrandRegistry().ritora.fulfilment.target).toBe('supply')
    process.env.FULFILMENT_TARGET_RITORA = 'none'
    expect(loadBrandRegistry().ritora.fulfilment.target).toBe('none')
    delete process.env.FULFILMENT_TARGET_RITORA
    process.env.DR_BRAND_REGISTRY_JSON = JSON.stringify({ nova: { ...nova, fulfilment: { ...nova.fulfilment, target: 'none' } } })
    expect(loadBrandRegistry().nova.fulfilment.target).toBe('none') // registry explicit beats the global default
  })
  it('refuses invalid brands: a shopify target, bad keys, bad entities, inline secrets', () => {
    process.env.FULFILMENT_TARGET = 'shopify'; expect(() => loadBrandRegistry()).toThrow(/supply\|none/)
    delete process.env.FULFILMENT_TARGET
    process.env.DR_BRAND_REGISTRY_JSON = JSON.stringify({ 'Bad-Key': nova }); expect(() => loadBrandRegistry()).toThrow(/group_brands.key/)
    process.env.DR_BRAND_REGISTRY_JSON = JSON.stringify({ nova: { ...nova, payments: { provider_order: [], seller_entity: { default: 'us', by_provider: {} } } } }); expect(() => loadBrandRegistry()).toThrow(/pt\|uk\|hk/)
    process.env.DR_BRAND_REGISTRY_JSON = JSON.stringify({ nova: { ...nova, klaviyo: { private_key_env: 'pk_live_abcdef' } } }); expect(() => loadBrandRegistry()).toThrow(/secret/)
  })
  it('seller entity: provider env (existing DR_PAYMENT_ENTITY_*) wins, else brand config, else null (unattributed)', () => {
    expect(brandSellerEntity('stripe')).toBeNull()
    process.env.DR_PAYMENT_ENTITY_STRIPE = 'PT'; expect(brandSellerEntity('stripe')).toBe('pt')
  })
})

import { needsImages, packImages, productImageBase } from '../product-images'
describe('product images (no Shopify CDN)', () => {
  it('defaults to the brand host and honours DR_PRODUCT_IMAGE_BASE', () => {
    expect(productImageBase({})).toBe('https://ritora.shop/ritora/products')
    expect(packImages({ DR_PRODUCT_IMAGE_BASE: 'https://img.example.r2.dev/ritora/' } as any)['ritora-relax']).toEqual(['https://img.example.r2.dev/ritora/relax_1.png', 'https://img.example.r2.dev/ritora/relax_5.png'])
    expect(JSON.stringify(packImages({}))).not.toMatch(/shopify/)
  })
  it('replaces only empty or legacy-CDN image sets', () => {
    expect(needsImages([])).toBe(true)
    expect(needsImages([{ url: 'https://cdn.shopify.com/s/files/1/x/relax_1.png' }])).toBe(true)
    expect(needsImages([{ url: 'https://cdn.shopify.com/s/a.png' }, { url: 'https://ritora.shop/x.png' }])).toBe(false)
  })
})
