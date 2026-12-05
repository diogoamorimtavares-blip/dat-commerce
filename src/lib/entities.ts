/** Seller (merchant-of-record) entity per payment provider, for reconciliation. Values: uk | hk (or any label set in env). */
export type ProviderId = 'stripe' | 'paypal' | 'airwallex' | 'manual_test'
export function sellerEntity(provider: string): string | null {
  const v = process.env[`DR_PAYMENT_ENTITY_${provider.toUpperCase()}`]
  return v ? v.trim().toLowerCase() : null
}
export function airwallexEnabled() { return !!(process.env.AIRWALLEX_CLIENT_ID && process.env.AIRWALLEX_API_KEY) }
export function enabledProviders(): { id: ProviderId; seller_entity: string | null }[] {
  const on: Record<string, boolean> = {
    stripe: !!process.env.STRIPE_API_KEY,
    airwallex: airwallexEnabled(),
    paypal: !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET),
    manual_test: process.env.DR_ALLOW_MANUAL_TEST === 'true' || process.env.NODE_ENV !== 'production',
  }
  const order = (process.env.DR_PAYMENT_PROVIDER_ORDER || 'stripe,airwallex,paypal').split(',').map(s => s.trim()).filter(Boolean)
  const list = [...order, 'manual_test']
  return list.filter(id => on[id]).map(id => ({ id: id as ProviderId, seller_entity: sellerEntity(id) }))
}
