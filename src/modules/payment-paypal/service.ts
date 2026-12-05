import { AbstractPaymentProvider, MedusaError } from '@medusajs/framework/utils'
import type {
  AuthorizePaymentInput, AuthorizePaymentOutput, CancelPaymentInput, CancelPaymentOutput, CapturePaymentInput, CapturePaymentOutput,
  DeletePaymentInput, DeletePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, InitiatePaymentInput, InitiatePaymentOutput,
  ProviderWebhookPayload, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, UpdatePaymentInput, UpdatePaymentOutput, WebhookActionResult,
} from '@medusajs/framework/types'
import { paypalApi, verifyPaypalWebhook } from '../../lib/paypal'

const fmt = (v: unknown) => Number(v).toFixed(2)

/**
 * PayPal (v2 Orders) Medusa payment provider, ported from datsites src/direct-response/payments/paypal-provider.ts.
 * Flow: initiate → PayPal order (id in session data.paypal_order_id; vault requested when the cart is a subscription) →
 * buyer approves in the PayPal sheet → authorizePayment captures and records data.vault_id for off-session renewals.
 * Needs PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET; sandbox by default (PAYPAL_ENV=live to go live). Webhooks (/hooks/payment/paypal_paypal)
 * are verified through PayPal's verify-webhook-signature API with PAYPAL_WEBHOOK_ID. purchase_units[0].custom_id = Medusa session id.
 * Covered by mocked-HTTP jest tests only; not exercised against PayPal sandbox yet.
 */
class PayPalProviderService extends AbstractPaymentProvider<Record<string, unknown>> {
  static identifier = 'paypal'

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const subscription = (input.data as any)?.vault === true || (input.data as any)?.setup_future_usage === 'off_session'
    const body: any = {
      intent: 'CAPTURE',
      purchase_units: [{ amount: { currency_code: input.currency_code.toUpperCase(), value: fmt(input.amount) }, description: 'Ritora order', ...((input.data as any)?.session_id ? { custom_id: String((input.data as any).session_id) } : {}) }],
      payment_source: { paypal: { experience_context: { shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW', return_url: (input.data as any)?.return_url ?? process.env.PAYPAL_RETURN_URL ?? 'https://ritora.shop/checkout/return', cancel_url: (input.data as any)?.cancel_url ?? process.env.PAYPAL_RETURN_URL ?? 'https://ritora.shop/checkout' }, ...(subscription ? { attributes: { vault: { store_in_vault: 'ON_SUCCESS', usage_type: 'MERCHANT', customer_type: 'CONSUMER', permit_multiple_payment_tokens: false } } } : {}) } },
    }
    const o = await paypalApi('/v2/checkout/orders', { method: 'POST', body, requestId: (input.context as any)?.idempotency_key })
    return { id: o.id, status: 'pending', data: { paypal_order_id: o.id, currency: input.currency_code.toUpperCase(), approval_url: o.links?.find((l: any) => l.rel === 'payer-action')?.href, vault: subscription } }
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const id = (input.data as any)?.paypal_order_id
    let o = await paypalApi(`/v2/checkout/orders/${id}`)
    if (o.status === 'APPROVED') o = await paypalApi(`/v2/checkout/orders/${id}/capture`, { method: 'POST', body: {}, requestId: `capture:${id}` })
    if (o.status !== 'COMPLETED') return { status: 'requires_more', data: { ...(input.data as any), paypal_status: o.status } }
    const cap = o.purchase_units?.[0]?.payments?.captures?.[0]
    const vault = o.payment_source?.paypal?.attributes?.vault
    return { status: 'captured', data: { ...(input.data as any), paypal_status: o.status, capture_id: cap?.id, vault_id: vault?.status === 'VAULTED' ? vault.id : undefined } }
  }

  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> { return { data: input.data } }
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> { return { data: input.data } }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> { return { data: input.data } }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> { return { data: input.data } }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> { return { data: input.data, status: 'pending' } }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const cap = (input.data as any)?.capture_id
    if (!cap) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'no PayPal capture to refund')
    const medusaRefundId = (input.context as any)?.idempotency_key
    const r = await paypalApi(`/v2/payments/captures/${cap}/refund`, { method: 'POST', body: { amount: { value: fmt(input.amount), currency_code: String((input.data as any)?.currency ?? 'EUR').toUpperCase() } }, requestId: medusaRefundId ? `refund:${medusaRefundId}` : `refund:${cap}:${input.amount}` })
    const entry = { medusa_refund_id: medusaRefundId ?? null, provider_refund_id: r.id, amount_minor: Math.round(Number(r.amount?.value ?? input.amount) * 100), status: String(r.status ?? 'COMPLETED').toLowerCase() }
    const prior = ((input.data as any)?.dr_refunds ?? []).filter((x: any) => x.provider_refund_id !== r.id)
    return { data: { ...(input.data as any), dr_refunds: [...prior, entry] } }
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const s = (input.data as any)?.paypal_status
    return { status: s === 'COMPLETED' ? 'captured' : 'pending' }
  }

  /** Buyer approved / capture completed outside the complete call (closed tab): lets Medusa complete the cart from the webhook. */
  async getWebhookActionAndData(p: ProviderWebhookPayload['payload']): Promise<WebhookActionResult> {
    const ev: any = p.data
    if (!(await verifyPaypalWebhook(p.headers as any, ev))) return { action: 'not_supported' }
    const r = ev?.resource ?? {}
    if (ev?.event_type === 'CHECKOUT.ORDER.APPROVED') {
      const pu = r.purchase_units?.[0]
      if (!pu?.custom_id) return { action: 'not_supported' }
      return { action: 'authorized', data: { session_id: pu.custom_id, amount: Number(pu.amount?.value ?? 0) } as any }
    }
    if (ev?.event_type === 'PAYMENT.CAPTURE.COMPLETED' && r.custom_id) return { action: 'captured', data: { session_id: r.custom_id, amount: Number(r.amount?.value ?? 0) } as any }
    if (ev?.event_type === 'PAYMENT.CAPTURE.DENIED' && r.custom_id) return { action: 'failed', data: { session_id: r.custom_id, amount: Number(r.amount?.value ?? 0) } as any }
    return { action: 'not_supported' }
  }
}
export default PayPalProviderService
