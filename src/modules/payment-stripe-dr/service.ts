import StripeProviderService from '@medusajs/payment-stripe/dist/services/stripe-provider'
import { getSmallestUnit } from '@medusajs/payment-stripe/dist/utils/get-smallest-unit'
import type { InitiatePaymentInput, InitiatePaymentOutput, RefundPaymentInput, RefundPaymentOutput } from '@medusajs/framework/types'

/**
 * Stripe provider for DR checkouts = the stock @medusajs/payment-stripe card provider (same identifier `stripe`, registered
 * with id `stripe` → pp_stripe_stripe, webhook /hooks/payment/stripe_stripe) plus:
 *  - setup_future_usage defaults to off_session (the card is saved on the Medusa customer's Stripe customer for renewals and
 *    one-click upsells; matches the storefront Payment Element's setupFutureUsage),
 *  - refunds record the Stripe refund id in payment.data.dr_refunds, keyed by the Medusa refund, so the ledger / 'Refund Issued'
 *    event dedups against the charge.refunded / refund.* webhooks.
 * Everything else (3DS status mapping, webhooks for payment_intent.*, account holders) is the stock implementation.
 */
class DrStripeProviderService extends (StripeProviderService as any) {
  static identifier = 'stripe'

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const data: any = { ...(input.data ?? {}) }
    if (data.setup_future_usage === undefined) data.setup_future_usage = 'off_session'
    return (super.initiatePayment as any)({ ...input, data })
  }

  async refundPayment({ amount, data, context }: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const d: any = data ?? {}
    if (!d.id) throw new Error('No payment intent ID provided while refunding payment')
    const medusaRefundId = (context as any)?.idempotency_key
    let refund: any
    try {
      refund = await (this as any).stripe_.refunds.create(
        { amount: getSmallestUnit(amount as any, d.currency), payment_intent: d.id, metadata: { medusa_refund_id: medusaRefundId ?? '' } },
        { idempotencyKey: medusaRefundId },
      )
    } catch (e: any) {
      if (e?.code === 'charge_already_refunded') return { data: d }
      throw (this as any).buildError('An error occurred in refundPayment', e)
    }
    const entry = { medusa_refund_id: medusaRefundId ?? null, provider_refund_id: refund.id, amount_minor: refund.amount, status: refund.status, created: refund.created }
    const prior = Array.isArray(d.dr_refunds) ? d.dr_refunds.filter((x: any) => x.provider_refund_id !== refund.id) : []
    return { data: { ...d, dr_refunds: [...prior, entry] } }
  }
}
export default DrStripeProviderService as any
