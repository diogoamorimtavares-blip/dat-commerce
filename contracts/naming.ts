/**
 * Customer-facing NAMES — the one place Medusa takes a product / routine / add-on / gift name from (owner brand spec
 * 2026-12-06, RITORA-BRAND-SPEC §0.9, §13). Every title Medusa produces for a customer (quote lines, next-payment items,
 * order lines, order summary, subscription lines, post-purchase steps, lifecycle-event item titles → Klaviyo) goes through
 * `lineTitle` / `offerTitle`, localized by the order's locale.
 *
 * Identity is NOT renamed: product handles (ritora-relax / ritora-metabolism), SKUs (RIT-RELAX-POUCH-30 / RIT-METAB-POUCH-30),
 * offer ids, add-on ids, bonus ids and product keys ('relax' | 'metabolism') stay, so existing subscriptions and orders keep
 * working. Product names never translate ([01] Vesper / [02] Baseline in every language); routine, add-on and gift names do.
 *
 * Mirrored in datsites `src/direct-response/medusa/contracts/naming.ts`.
 */
export type NameLocale = 'en' | 'es' | 'fr'
export const NAME_LOCALES: readonly NameLocale[] = ['en', 'es', 'fr'] as const

/** Numbered protocols. `full` = "Ritora [01] Vesper"; `short` = "[01] Vesper". Identical in every language. */
export const PRODUCT_NAMES: Record<string, { number: string; name: string; full: string; short: string }> = {
  'RIT-RELAX-POUCH-30': { number: '01', name: 'Vesper', full: 'Ritora [01] Vesper', short: '[01] Vesper' },
  'RIT-METAB-POUCH-30': { number: '02', name: 'Baseline', full: 'Ritora [02] Baseline', short: '[02] Baseline' },
  // Formula 2 SKUs (2026-12-06): same products, same names — no ingredient trademarks in titles
  'RIT-RELAX-POUCH-30-F2': { number: '01', name: 'Vesper', full: 'Ritora [01] Vesper', short: '[01] Vesper' },
  'RIT-METAB-POUCH-30-F2': { number: '02', name: 'Baseline', full: 'Ritora [02] Baseline', short: '[02] Baseline' },
}

/** Medusa product handle → its pouch SKU (handles are identity and never change). */
export const PRODUCT_HANDLE_SKU: Record<string, string> = {
  'ritora-relax': 'RIT-RELAX-POUCH-30',
  'ritora-metabolism': 'RIT-METAB-POUCH-30',
}

/** The two-product routine bundle. */
export const ROUTINE_NAME: Record<NameLocale, string> = {
  en: 'The Two-Sided Day',
  es: 'El Día de Dos Caras',
  fr: 'La Journée à Deux Faces',
}

/** Shipping protection service line (RIT-SHIP-PROTECT). */
export const PROTECTION_NAME: Record<NameLocale, string> = {
  en: 'Delivery protection',
  es: 'Protección del envío',
  fr: 'Protection de la livraison',
}

/** First-order bonuses by bonus_id. */
export const BONUS_NAMES: Record<string, Record<NameLocale, string>> = {
  'guide-routine': {
    en: 'The 90-Day Handover Protocol',
    es: 'Protocolo de Transición de 90 días',
    fr: 'Protocole de Transition 90 jours',
  },
}

const POUCH: Record<NameLocale, [string, string]> = { en: ['pouch', 'pouches'], es: ['bolsa', 'bolsas'], fr: ['sachet', 'sachets'] }
/** "1 pouch" / "2 bolsas" / "3 sachets". */
export const pouches = (n: number, locale: NameLocale) => `${n} ${POUCH[locale][n === 1 ? 0 : 1]}`

/** Offer id → name: the single-product offers (and their post-purchase offers) carry the product name, the routine its own. */
export const OFFER_PRODUCT_SKU: Record<string, string> = {
  'ritora-relax': 'RIT-RELAX-POUCH-30',
  'ritora-metabolism': 'RIT-METAB-POUCH-30',
  'ritora-pp-relax': 'RIT-RELAX-POUCH-30',
  'ritora-pp-metabolism': 'RIT-METAB-POUCH-30',
}
export const ROUTINE_OFFER_IDS: readonly string[] = ['ritora-routine']

/** 'es-ES' → es, 'fr' → fr, 'en-GB' → en; anything else falls back to the market's language, then English (the master). */
export function nameLocale(locale?: string | null, market?: string | null): NameLocale {
  const l = String(locale ?? '').slice(0, 2).toLowerCase()
  if ((NAME_LOCALES as readonly string[]).includes(l)) return l as NameLocale
  const m = String(market ?? '').toLowerCase()
  return m === 'es' || m === 'fr' ? m : 'en'
}

export interface NamedLine { sku: string; qty?: number; kind?: string; addon_id?: string; bonus_id?: string }

/**
 * The customer-facing title of one line:
 *   pack / post-purchase pouch line → "Ritora [01] Vesper"
 *   complement add-on               → "[02] Baseline — 1 pouch" (ES "— 1 bolsa", FR "— 1 sachet")
 *   shipping protection             → "Delivery protection" (localized)
 *   digital guide (gift)            → "The 90-Day Handover Protocol" (localized)
 * Unknown lines fall back to `fallback` (the Medusa title), then the SKU.
 */
export function lineTitle(l: NamedLine, locale: NameLocale, fallback?: string | null): string {
  const bonusId = l.bonus_id ?? (l.sku?.startsWith('bonus:') ? l.sku.slice(6) : undefined)
  if (bonusId && BONUS_NAMES[bonusId]) return BONUS_NAMES[bonusId][locale]
  if (l.sku === 'RIT-SHIP-PROTECT' || l.addon_id === 'shipping-protection' || l.kind === 'protection') return PROTECTION_NAME[locale]
  const p = PRODUCT_NAMES[l.sku]
  if (p) {
    // the complement add-on (opt-in extra pouch of the other protocol); legacy bump lines (addon_id bump:<offer>) read as the product
    if (l.kind === 'addon' && l.addon_id && !l.addon_id.startsWith('bump:')) return `${p.short} — ${pouches(l.qty ?? 1, locale)}`
    return p.full
  }
  return fallback || l.sku
}

/** Customer-facing offer name ("Ritora [01] Vesper", "The Two-Sided Day"), or null for an unknown offer. */
export function offerTitle(offerId: string | null | undefined, locale: NameLocale): string | null {
  if (!offerId) return null
  if (ROUTINE_OFFER_IDS.includes(offerId)) return ROUTINE_NAME[locale]
  const sku = OFFER_PRODUCT_SKU[offerId]
  return sku ? PRODUCT_NAMES[sku].full : null
}

/** What a post-purchase step sells, e.g. "[02] Baseline — 2 pouches". */
export function postPurchaseTitle(items: { sku: string; qty: number }[], locale: NameLocale): string {
  const skus = [...new Set(items.map(i => i.sku))]
  const n = items.reduce((a, i) => a + i.qty, 0)
  if (skus.length === 1 && PRODUCT_NAMES[skus[0]]) return `${PRODUCT_NAMES[skus[0]].short} — ${pouches(n, locale)}`
  return items.map(i => lineTitle({ sku: i.sku, qty: i.qty, kind: 'pack' }, locale)).join(' + ')
}

/** Medusa catalogue product titles (single language: English is the master) by handle — seeded + updated in place. */
export const CATALOGUE_TITLES: Record<string, { title: string; title_i18n: Record<NameLocale, string> }> = {
  'ritora-relax': { title: 'Ritora [01] Vesper', title_i18n: { en: 'Ritora [01] Vesper', es: 'Ritora [01] Vesper', fr: 'Ritora [01] Vesper' } },
  'ritora-metabolism': { title: 'Ritora [02] Baseline', title_i18n: { en: 'Ritora [02] Baseline', es: 'Ritora [02] Baseline', fr: 'Ritora [02] Baseline' } },
  'ritora-shipping-protection': { title: PROTECTION_NAME.en, title_i18n: { ...PROTECTION_NAME } },
}
