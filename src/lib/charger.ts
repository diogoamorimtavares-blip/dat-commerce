import { awxChargeConsent } from './airwallex'
import { paypalChargeVault } from './paypal'
/**
 * Off-session charging of a vaulted payment method (renewals, one-click post-purchase).
 * payment_method_ref formats:  stripe "cus_x|pm_y"  ·  airwallex "awx:<customer>|<consent>"  ·  paypal "vault:<id>"  ·  manual_test "manual_test:<ok|decline>:<tag>"
 * Never stores a PAN — only provider vault tokens.
 */
export interface ChargeResult { ok: boolean; reference?: string; error_code?: string; requires_action?: boolean }
export interface ChargeInput { provider: string; payment_method_ref: string; amount_minor: number; currency: 'EUR'; email: string; idempotency_key: string; description: string }

export async function chargeOffSession(i: ChargeInput): Promise<ChargeResult> {
  if (i.provider === 'manual_test') {
    const [, mode] = i.payment_method_ref.split(':')
    return mode === 'decline' ? { ok: false, error_code: 'card_declined' } : { ok: true, reference: `test_ch_${i.idempotency_key}` }
  }
  if (i.provider === 'stripe') {
    const key = process.env.STRIPE_API_KEY
    if (!key) return { ok: false, error_code: 'stripe_not_configured' }
    const { default: Stripe } = await import('stripe')
    const stripe = new Stripe(key)
    const [customer, pm] = i.payment_method_ref.split('|')
    try {
      const pi = await stripe.paymentIntents.create(
        { amount: i.amount_minor, currency: 'eur', customer, payment_method: pm, off_session: true, confirm: true, description: i.description, receipt_email: undefined },
        { idempotencyKey: i.idempotency_key },
      )
      return pi.status === 'succeeded' ? { ok: true, reference: pi.id } : { ok: false, error_code: `stripe_${pi.status}`, requires_action: pi.status === 'requires_action' }
    } catch (e: any) {
      return { ok: false, error_code: e?.code ?? e?.raw?.code ?? 'stripe_error', requires_action: e?.code === 'authentication_required' }
    }
  }
  if (i.provider === 'paypal') {
    return paypalChargeVault(i)
  }
  if (i.provider === 'airwallex') return awxChargeConsent(i)
  return { ok: false, error_code: 'provider_unknown' }
}
