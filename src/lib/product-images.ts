/**
 * Product pack images. Hosted by the brand (default `https://ritora.shop/ritora/products/`, datsites `public/ritora/products/`),
 * never on a Shopify CDN: those URLs die when the legacy store is deactivated (docs/PLATFORM_SHOPIFY_INDEPENDENCE.md §6.2).
 * Override with DR_PRODUCT_IMAGE_BASE (e.g. an R2 public bucket URL).
 */
export const DEFAULT_PRODUCT_IMAGE_BASE = 'https://ritora.shop/ritora/products'
export const PACK_IMAGE_FILES: Record<string, string[]> = {
  'ritora-relax': ['relax_1.png', 'relax_5.png'],
  'ritora-metabolism': ['metabolism_1.png', 'metabolism_5.png'],
}
export function productImageBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.DR_PRODUCT_IMAGE_BASE?.trim() || DEFAULT_PRODUCT_IMAGE_BASE).replace(/\/+$/, '')
}
export function packImages(env: NodeJS.ProcessEnv = process.env): Record<string, string[]> {
  const base = productImageBase(env)
  return Object.fromEntries(Object.entries(PACK_IMAGE_FILES).map(([h, files]) => [h, files.map(f => `${base}/${f}`)]))
}
/** True when a product's images are absent or all point at a legacy Shopify CDN (safe to replace; admin uploads are kept). */
export function needsImages(images: { url: string }[] | undefined | null): boolean {
  return !images?.length || images.every(i => /(^|\/\/)cdn\.shopify\.com\//.test(i.url))
}
