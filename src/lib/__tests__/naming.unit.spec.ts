import { readFileSync } from 'node:fs'
import { BONUS_NAMES, CATALOGUE_TITLES, lineTitle, nameLocale, offerTitle, postPurchaseTitle, PRODUCT_NAMES } from '../../../contracts/naming'
import { PRODUCT_SKUS } from '../../../contracts/subscription-requests'
import type { OfferVersion } from '../../../contracts/offer'
import { catalogueTitlePatches } from '../seed-ritora'
import { giftLine, nextPaymentItems } from '../checkout'
import { titledLines, toDto, recurringEventProps } from '../subscriptions'
import { postPurchaseStep } from '../post-purchase'

const offers: OfferVersion[] = JSON.parse(readFileSync('contracts/provisional-offers.json', 'utf8')).offers

describe('customer-facing names (brand spec 2026-12-06)', () => {
  it('products: Ritora [01] Vesper / Ritora [02] Baseline, never translated; identity unchanged', () => {
    for (const loc of ['en', 'es', 'fr'] as const) {
      expect(lineTitle({ sku: 'RIT-RELAX-POUCH-30', kind: 'pack', qty: 3 }, loc)).toBe('Ritora [01] Vesper')
      expect(lineTitle({ sku: 'RIT-METAB-POUCH-30', kind: 'pack' }, loc)).toBe('Ritora [02] Baseline')
    }
    // SKUs and product keys are identity and stay
    expect(PRODUCT_SKUS).toEqual({ relax: 'RIT-RELAX-POUCH-30', metabolism: 'RIT-METAB-POUCH-30' })
    expect(Object.keys(PRODUCT_NAMES).sort()).toEqual(['RIT-METAB-POUCH-30', 'RIT-METAB-POUCH-30-F2', 'RIT-RELAX-POUCH-30', 'RIT-RELAX-POUCH-30-F2'])
    // Formula 2 SKUs: same names, no ingredient trademarks
    expect(lineTitle({ sku: 'RIT-RELAX-POUCH-30-F2', kind: 'pack' }, 'es')).toBe('Ritora [01] Vesper')
    expect(lineTitle({ sku: 'RIT-METAB-POUCH-30-F2', qty: 1, kind: 'addon', addon_id: 'complement-metabolism' }, 'fr')).toBe('[02] Baseline — 1 sachet')
  })

  it('add-ons: complement "[02] Baseline — 1 pouch" (localized), protection "Delivery protection" (localized)', () => {
    expect(lineTitle({ sku: 'RIT-METAB-POUCH-30', qty: 1, kind: 'addon', addon_id: 'complement-metabolism' }, 'en')).toBe('[02] Baseline — 1 pouch')
    expect(lineTitle({ sku: 'RIT-METAB-POUCH-30', qty: 1, kind: 'addon', addon_id: 'complement-metabolism' }, 'es')).toBe('[02] Baseline — 1 bolsa')
    expect(lineTitle({ sku: 'RIT-RELAX-POUCH-30', qty: 1, kind: 'addon', addon_id: 'complement-relax' }, 'fr')).toBe('[01] Vesper — 1 sachet')
    expect(lineTitle({ sku: 'RIT-SHIP-PROTECT', qty: 1, kind: 'addon', addon_id: 'shipping-protection' }, 'en')).toBe('Delivery protection')
    expect(lineTitle({ sku: 'RIT-SHIP-PROTECT', qty: 1, kind: 'addon', addon_id: 'shipping-protection' }, 'es')).toBe('Protección del envío')
    expect(lineTitle({ sku: 'RIT-SHIP-PROTECT', qty: 1, kind: 'addon', addon_id: 'shipping-protection' }, 'fr')).toBe('Protection de la livraison')
    // a legacy order-bump line reads as the product
    expect(lineTitle({ sku: 'RIT-METAB-POUCH-30', qty: 1, kind: 'addon', addon_id: 'bump:ritora-metabolism' }, 'es')).toBe('Ritora [02] Baseline')
  })

  it('gift: The 90-Day Handover Protocol (ES / FR)', () => {
    const b = offers[0].bonuses[0]
    expect(b.bonus_id).toBe('guide-routine')
    expect(giftLine(b, 'en').title).toBe('The 90-Day Handover Protocol')
    expect(giftLine(b, 'es').title).toBe('Protocolo de Transición de 90 días')
    expect(giftLine(b, 'fr').title).toBe('Protocole de Transition 90 jours')
    expect(giftLine(b, 'es')).toMatchObject({ sku: 'bonus:guide-routine', bonus_id: 'guide-routine', total_minor: 0, kind: 'gift' })
    expect(lineTitle({ sku: 'bonus:guide-routine' }, 'fr')).toBe(BONUS_NAMES['guide-routine'].fr)
  })

  it('routine: The Two-Sided Day / El Día de Dos Caras / La Journée à Deux Faces', () => {
    expect(offerTitle('ritora-routine', 'en')).toBe('The Two-Sided Day')
    expect(offerTitle('ritora-routine', 'es')).toBe('El Día de Dos Caras')
    expect(offerTitle('ritora-routine', 'fr')).toBe('La Journée à Deux Faces')
    expect(offerTitle('ritora-relax', 'es')).toBe('Ritora [01] Vesper')
    expect(offerTitle('ritora-metabolism', 'fr')).toBe('Ritora [02] Baseline')
    expect(offerTitle('unknown', 'en')).toBeNull()
  })

  it('locale resolution: order locale first, then the market, then English (master)', () => {
    expect(nameLocale('es-ES', 'es')).toBe('es')
    expect(nameLocale('fr-FR')).toBe('fr')
    expect(nameLocale('en-GB', 'es')).toBe('en')
    expect(nameLocale(undefined, 'fr')).toBe('fr')
    expect(nameLocale('de-DE', 'xx')).toBe('en')
  })

  it('next-payment items and subscription lines carry localized titles; stored lines are not rewritten', () => {
    const lines = [{ sku: 'RIT-RELAX-POUCH-30', qty: 3, renewal_price_minor: 6999, kind: 'pack' as const }, { sku: 'RIT-METAB-POUCH-30', qty: 1, renewal_price_minor: 1360, kind: 'addon' as const, addon_id: 'complement-metabolism' }]
    expect(nextPaymentItems(lines, { 'RIT-RELAX-POUCH-30': 'Ritora Relax' }, 'es').map(i => i.title)).toEqual(['Ritora [01] Vesper', '[02] Baseline — 1 bolsa'])
    const sub = { id: 'sub_1', locale: 'fr-FR', market: 'fr', offer_id: 'ritora-relax', offer_version: 4, tier_id: '2+1', items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3 }], renewal_price_minor: 6999, shipping_minor: 0, lines }
    expect(titledLines(sub).map(l => l.title)).toEqual(['Ritora [01] Vesper', '[02] Baseline — 1 sachet'])
    expect((sub.lines[0] as any).title).toBeUndefined()
    const dto: any = toDto(sub)
    expect(dto.title).toBe('Ritora [01] Vesper')
    expect(dto.lines[1].title).toBe('[02] Baseline — 1 sachet')
    expect(recurringEventProps(sub).items.map((i: any) => i.title)).toEqual(['Ritora [01] Vesper', '[02] Baseline — 1 sachet'])
    expect(toDto({ ...sub, offer_id: 'ritora-routine', locale: 'es-ES' }).title).toBe('El Día de Dos Caras')
  })

  it('post-purchase step titles', () => {
    expect(postPurchaseTitle([{ sku: 'RIT-METAB-POUCH-30', qty: 2 }], 'en')).toBe('[02] Baseline — 2 pouches')
    expect(postPurchaseTitle([{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }], 'es')).toBe('[01] Vesper — 1 bolsa')
    const pp = offers.find(o => o.offer_id === 'ritora-pp-metabolism')
    if (pp) expect(postPurchaseStep(pp, 0, 'fr')!.title).toBe('[02] Baseline — 2 sachets')
  })

  it('seed renames existing products in place, idempotently (handles / ids / other metadata untouched)', () => {
    const existing = [
      { id: 'prod_1', handle: 'ritora-relax', title: 'Ritora Relax', metadata: { brand: 'ritora', format: 'gummy' } },
      { id: 'prod_2', handle: 'ritora-metabolism', title: 'Ritora Metabolism', metadata: { brand: 'ritora' } },
      { id: 'prod_3', handle: 'ritora-shipping-protection', title: 'Ritora Shipping Protection', metadata: { kind: 'service' } },
      { id: 'prod_4', handle: 'something-else', title: 'Other', metadata: null },
    ]
    const patches = catalogueTitlePatches(existing)
    expect(patches.map(p => [p.id, p.handle, p.title])).toEqual([
      ['prod_1', 'ritora-relax', 'Ritora [01] Vesper'], ['prod_2', 'ritora-metabolism', 'Ritora [02] Baseline'], ['prod_3', 'ritora-shipping-protection', 'Delivery protection'],
    ])
    expect(patches[0].metadata).toEqual({ brand: 'ritora', format: 'gummy', title_i18n: CATALOGUE_TITLES['ritora-relax'].title_i18n })
    expect(patches[2].metadata.title_i18n).toEqual({ en: 'Delivery protection', es: 'Protección del envío', fr: 'Protection de la livraison' })
    // applying the patches → a second seed changes nothing
    const after = existing.map(p => { const x = patches.find(q => q.id === p.id); return x ? { ...p, title: x.title, metadata: x.metadata } : p })
    expect(catalogueTitlePatches(after)).toEqual([])
  })
})
