import { awxChargeConsent } from './airwallex'
import { paypalChargeVault } from './paypal'
import { registerManualTestIntent, stripeChargeFinancials, stripeClient } from './payments/gateway'
/**
 * Off-session charging of a vaulted payment method (renewals, one-click post-purchase).
 * payment_method_ref formats:  stripe "cus_x|pm_y"  ·  airwallex "awx:<customer>|<consent>"  ·  paypal "vault:<id>"  ·  manual_test "manual_test:<ok|decline|sca>:<tag>"
 * Never stores a PAN — only provider vault tokens.
 *
 * requires_action = the issuer wants the customer to authenticate (SCA, Stripe `authentication_required`). The intent is
 * kept (intent_id + client_secret) so the customer can confirm THAT intent on-session; renewals then run dunning and send
 * the 'Payment Action Required' email hook (subscriptions.ts).
 */
export interface ChargeResult {
  ok: boolean; reference?: string; error_code?: string; requires_action?: boolean
  /** provider intent that needs customer action (requires_action) */
  intent_id?: string; client_secret?: string
  /** reconciliation, when the provider reports it synchronously */
  charge_id?: string | null; fee_minor?: number | null; net_minor?: number | null; balance_transaction_id?: string | null
}
export interface ChargeInput {
  provider: string; payment_method_ref: string; amount_minor: number; currency: 'EUR'; email: string; idempotency_key: string; description: string
  /** stamped on the provider intent (Stripe metadata) so webhooks map back: dr_kind renewal|post_purchase, subscription_id, renewal_index, order_id */
  metadata?: Record<string, string>
}

export async function chargeOffSession(i: ChargeInput): Promise<ChargeResult> {
  if (i.provider === 'manual_test') {
    const [, mode] = i.payment_method_ref.split(':')
    if (mode === 'decline') return { ok: false, error_code: 'card_declined' }
    if (mode === 'sca') {
      const id = `test_pi_${i.idempotency_key.replace(/[^a-zA-Z0-9]/g, '_')}`
      registerManualTestIntent(id, i.amount_minor, i.payment_method_ref)
      return { ok: false, error_code: 'authentication_required', requires_action: true, intent_id: id, client_secret: `${id}_secret_test` }
    }
    return { ok: true, reference: `test_ch_${i.idempotency_key}`, fee_minor: 0 }
  }
  if (i.provider === 'stripe') return stripeChargeOffSession(i)
  if (i.provider === 'paypal') return paypalChargeVault(i)
  if (i.provider === 'airwallex') return awxChargeConsent(i)
  return { ok: false, error_code: 'provider_unknown' }
}

/** Stripe merchant-initiated charge on a saved card (customer + payment_method). */
export async function stripeChargeOffSession(i: ChargeInput): Promise<ChargeResult> {
  let stripe: any
  try { stripe = await stripeClient() } catch { return { ok: false, error_code: 'stripe_not_configured' } }
  const [customer, pm] = i.payment_method_ref.split('|')
  if (!customer || !pm) return { ok: false, error_code: 'payment_method_missing' }
  try {
    const pi = await stripe.paymentIntents.create(
      { amount: i.amount_minor, currency: i.currency.toLowerCase(), customer, payment_method: pm, off_session: true, confirm: true, description: i.description,
        metadata: { brand: 'ritora', ...(i.metadata ?? {}) }, expand: ['latest_charge.balance_transaction'] },
      { idempotencyKey: i.idempotency_key },
    )
    if (pi.status === 'succeeded') {
      const f = pi.latest_charge && typeof pi.latest_charge === 'object' ? stripeChargeFinancials(pi.latest_charge) : null
      return { ok: true, reference: pi.id, charge_id: f?.charge_id ?? (typeof pi.latest_charge === 'string' ? pi.latest_charge : null), fee_minor: f?.fee_minor ?? null, net_minor: f?.net_minor ?? null, balance_transaction_id: f?.balance_transaction_id ?? null }
    }
    if (pi.status === 'requires_action') return { ok: false, error_code: 'authentication_required', requires_action: true, intent_id: pi.id, client_secret: pi.client_secret }
    return { ok: false, error_code: `stripe_${pi.status}`, intent_id: pi.id }
  } catch (e: any) {
    // off_session + confirm: an SCA challenge surfaces as a StripeCardError (code authentication_required) carrying the intent.
    const code = e?.code ?? e?.raw?.code ?? 'stripe_error'
    const pi = e?.raw?.payment_intent ?? e?.payment_intent
    const needsAuth = code === 'authentication_required' || pi?.last_payment_error?.code === 'authentication_required' || pi?.status === 'requires_action'
    return { ok: false, error_code: needsAuth ? 'authentication_required' : (e?.decline_code ?? e?.raw?.decline_code ?? code), requires_action: needsAuth, ...(pi?.id ? { intent_id: pi.id, client_secret: pi.client_secret } : {}) }
  }
}
