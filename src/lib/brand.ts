/** Brand registry — multi-brand: add a row, never hard-code brand logic elsewhere. */
export interface BrandConfig {
  key: 'ritora'
  salesChannelName: string
  displayPrefix: string // brand-namespaced order display ids
  displayOffset: number
  markets: Record<string, { country: string; currency: 'eur'; vatEnv: string; vatDefault: number; locale: string }>
}
export const BRANDS: Record<string, BrandConfig> = {
  ritora: {
    key: 'ritora',
    salesChannelName: 'Ritora',
    displayPrefix: 'RIT-',
    displayOffset: 10000,
    markets: {
      es: { country: 'es', currency: 'eur', vatEnv: 'VAT_ES', vatDefault: 10, locale: 'es-ES' },
      fr: { country: 'fr', currency: 'eur', vatEnv: 'VAT_FR', vatDefault: 5.5, locale: 'fr-FR' },
    },
  },
}
export const DEFAULT_BRAND = 'ritora'
export function vatRate(market: string, brand = DEFAULT_BRAND): number {
  const m = BRANDS[brand].markets[market]
  const v = process.env[m.vatEnv]
  return v !== undefined && v !== '' ? Number(v) : m.vatDefault
}
export function brandDisplayId(displayId: number, brand = DEFAULT_BRAND): string {
  const b = BRANDS[brand]
  return `${b.displayPrefix}${b.displayOffset + displayId}`
}
