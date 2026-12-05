/** Seller (merchant-of-record) entity per payment provider, for reconciliation. Values: pt | uk | hk (pt = Sublime e Otimista, the default EU seller and the Portuguese RITORA Stripe account; hk = DAT Global Services Limited / Airwallex). */
export type ProviderId = 'stripe' | 'paypal' | 'airwallex' | 'manual_test'
export interface Routing { order?: string[]; entity?: Record<string, string | undefined> }
/** Entity for a provider: explicit routing (funnel/market) first, else env DR_PAYMENT_ENTITY_<PROVIDER>. */
export function sellerEntity(provider: string, routing?: Routing): string | null {
  const v = (routing?.entity?.[provider] ?? process.env[`DR_PAYMENT_ENTITY_${provider.toUpperCase()}`])?.trim().toLowerCase()
  return v === 'pt' || v === 'uk' || v === 'hk' ? v : null // anything else is a config error: ignored rather than stamped on money records
}
/** Checkout success redirect: DR_CHECKOUT_SUCCESS_URL with the checkout session token appended (?session_token=<id>). */
export function successUrl(sessionToken: string): string {
  const base = process.env.DR_CHECKOUT_SUCCESS_URL || 'https://ritora.shop/checkout/success'
  return `${base}${base.includes('?') ? '&' : '?'}session_token=${encodeURIComponent(sessionToken)}`
}
export function airwallexEnabled() { return !!(process.env.AIRWALLEX_CLIENT_ID && process.env.AIRWALLEX_API_KEY) }
export function enabledProviders(routing?: Routing, testKind?: 'test' | 'controlled' | null): { id: ProviderId; seller_entity: string | null }[] {
  const on: Record<string, boolean> = {
    stripe: !!process.env.STRIPE_API_KEY,
    airwallex: airwallexEnabled(),
    paypal: !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET),
    manual_test: process.env.DR_ALLOW_MANUAL_TEST === 'true' || process.env.NODE_ENV !== 'production' || testKind === 'test', // in production only with a valid test token
  }
  const envOrder = (process.env.DR_PAYMENT_PROVIDER_ORDER || 'stripe,airwallex,paypal').split(',').map(s => s.trim()).filter(Boolean)
  const order = routing?.order?.length ? routing.order : envOrder
  const list = [...order.filter(x => x !== 'manual_test'), 'manual_test']
  return list.filter(id => on[id]).map(id => ({ id: id as ProviderId, seller_entity: sellerEntity(id, routing) }))
}
/** Merge funnel routing for a market: market override > funnel-level > (env, applied by the callers above). */
export function routingFor(payment: { provider_order?: string[]; entity?: Record<string, string>; markets?: Record<string, { provider_order?: string[]; entity?: Record<string, string> }> } | undefined, market?: string): Routing {
  const m = market ? payment?.markets?.[market] : undefined
  return { order: m?.provider_order?.length ? m.provider_order : payment?.provider_order, entity: { ...(payment?.entity ?? {}), ...(m?.entity ?? {}) } }
}
