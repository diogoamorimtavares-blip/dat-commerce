/**
 * Funnel configuration — what the checkout/storefront funnel sells and how it is paid, EDITABLE WITHOUT A DEPLOY
 * (stored versioned in the dr_offer module, edited via /admin/dr/funnels). Independent of the product catalogue:
 * it only references offer ids (contracts/offer.ts), never products.
 * Owner: Commerce stream. Resolution: highest non-retired version of funnel_id with status 'approved' (or 'provisional' before sign-off).
 */
import type { MarketKey } from './offer'
import type { PaymentProviderId } from './store-api'

export type FunnelStatus = 'provisional' | 'approved' | 'retired'
export type SellerEntityKey = 'pt' | 'uk' | 'hk'

export interface FunnelPaymentRouting {
  /** Button order for the BFF; only configured providers are ever returned. Empty/omitted → env DR_PAYMENT_PROVIDER_ORDER. */
  provider_order?: PaymentProviderId[]
  /** Seller entity per provider (reconciliation). Omitted → env DR_PAYMENT_ENTITY_<PROVIDER>. */
  entity?: Partial<Record<PaymentProviderId, SellerEntityKey>>
  /** Per-market overrides (win over the funnel-level values for that market). */
  markets?: Partial<Record<MarketKey, { provider_order?: PaymentProviderId[]; entity?: Partial<Record<PaymentProviderId, SellerEntityKey>> }>>
}

export interface FunnelVersion {
  funnel_id: string                 // e.g. "ritora-main"
  version: number                   // bumped on every edit; orders snapshot funnel_id@version
  status: FunnelStatus
  brand: 'ritora'
  offer_ids: string[]               // offers presented by this funnel
  default_offer_id: string          // must be in offer_ids
  checkout_variant: string          // default checkout presentation, e.g. "standard@1" | "mobile_dr@1" (experiment may override)
  order_bump_offer_ids: string[]    // override the offers' own bump lists when non-empty
  post_purchase_offer_ids: string[] // one-click upsells after the order (override when non-empty)
  payment?: FunnelPaymentRouting
}

const PROVIDERS = ['stripe', 'paypal', 'airwallex', 'manual_test']
export function validateFunnel(f: FunnelVersion): string[] {
  const e: string[] = []
  if (!f.funnel_id) e.push('funnel_id required')
  if (!f.offer_ids?.length) e.push(`${f.funnel_id}: offer_ids required`)
  else if (!f.offer_ids.includes(f.default_offer_id)) e.push(`${f.funnel_id}: default_offer_id must be one of offer_ids`)
  if (!f.checkout_variant || !/^[a-z0-9_]+@\d+$/.test(f.checkout_variant)) e.push(`${f.funnel_id}: checkout_variant must look like "standard@1"`)
  const chk = (label: string, o?: object) => { for (const k of Object.keys(o ?? {})) if (!PROVIDERS.includes(k)) e.push(`${f.funnel_id}: unknown provider ${k} in ${label}`) }
  const ents = (label: string, o?: Record<string, string>) => { for (const [k, v] of Object.entries(o ?? {})) if (v !== 'pt' && v !== 'uk' && v !== 'hk') e.push(`${f.funnel_id}: ${label}.${k} must be pt|uk|hk`) }
  const order = (label: string, a?: string[]) => { for (const p of a ?? []) if (!PROVIDERS.includes(p)) e.push(`${f.funnel_id}: unknown provider ${p} in ${label}`) }
  const p = f.payment
  if (p) {
    order('provider_order', p.provider_order); chk('entity', p.entity); ents('entity', p.entity as any)
    for (const [m, v] of Object.entries(p.markets ?? {})) { order(`markets.${m}.provider_order`, v?.provider_order); chk(`markets.${m}.entity`, v?.entity); ents(`markets.${m}.entity`, v?.entity as any) }
  }
  return e
}
