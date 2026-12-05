import { AbstractPaymentProvider, MedusaError } from '@medusajs/framework/utils'
import type {
  AuthorizePaymentInput, AuthorizePaymentOutput, CancelPaymentInput, CancelPaymentOutput, CapturePaymentInput, CapturePaymentOutput,
  DeletePaymentInput, DeletePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, InitiatePaymentInput, InitiatePaymentOutput,
  ProviderWebhookPayload, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, UpdatePaymentInput, UpdatePaymentOutput, WebhookActionResult,
} from '@medusajs/framework/types'
import { awx, awxCreateCustomer, awxCreateIntent, verifyAirwallexWebhook } from '../../lib/airwallex'

/**
 * Airwallex Payment Acceptance provider (cards, Apple Pay, Google Pay via the Airwallex hosted/embedded elements).
 * Subscription carts (data.vault = true) get an Airwallex customer; the browser confirms the intent with
 * payment_consent {next_triggered_by:'merchant', merchant_trigger_reason:'scheduled'} so renewals can run merchant-initiated.
 * Registered only when AIRWALLEX_CLIENT_ID + AIRWALLEX_API_KEY are set (demo environment unless AIRWALLEX_ENV=prod).
 * Webhook: /hooks/payment/airwallex_airwallex, HMAC-verified with AIRWALLEX_WEBHOOK_SECRET. Refund / dispute / settlement
 * events are handled by the DR payments layer (src/lib/payments/webhooks.ts) on the same delivery.
 */
class AirwallexProviderService extends AbstractPaymentProvider<Record<string, unknown>> {
  static identifier = 'airwallex'

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const d: any = input.data ?? {}, ctx: any = input.context ?? {}
    const vault = d.vault === true
    const email = ctx.customer?.email ?? d.email
    if (vault && !email) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'email required to store an Airwallex payment consent')
    const customer_id = vault ? await awxCreateCustomer(email) : undefined
    const intent = await awxCreateIntent({
      amount_minor: Math.round(Number(input.amount) * 100), currency: input.currency_code,
      request_id: ctx.idempotency_key ?? d.session_id ?? `i_${Date.now()}`, merchant_order_id: d.cart_id ?? d.session_id ?? 'ritora',
      customer_id, return_url: d.return_url, session_id: d.session_id,
    })
    return { id: intent.id, status: 'pending', data: { session_id: d.session_id, intent_id: intent.id, client_secret: intent.client_secret, customer_id, vault, payment_consent: vault ? { next_triggered_by: 'merchant', merchant_trigger_reason: 'scheduled' } : undefined } }
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const id = (input.data as any)?.intent_id
    const i = await awx(`/pa/payment_intents/${id}`)
    if (i.status === 'SUCCEEDED') {
      const attempt = i.latest_payment_attempt ?? {}
      return { status: 'captured', data: { ...(input.data as any), awx_status: i.status, payment_id: attempt.id, consent_id: attempt.payment_consent_id ?? i.payment_consent_id } }
    }
    if (i.status === 'REQUIRES_CAPTURE') return { status: 'authorized', data: { ...(input.data as any), awx_status: i.status } }
    return { status: i.status === 'CANCELLED' ? 'canceled' : 'requires_more', data: { ...(input.data as any), awx_status: i.status } }
  }

  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    const d: any = input.data
    if (d?.awx_status === 'REQUIRES_CAPTURE') await awx(`/pa/payment_intents/${d.intent_id}/capture`, { request_id: `cap:${d.intent_id}` })
    return { data: input.data }
  }
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const d: any = input.data
    if (d?.intent_id && d.awx_status !== 'SUCCEEDED') await awx(`/pa/payment_intents/${d.intent_id}/cancel`, { request_id: `cancel:${d.intent_id}` }).catch(() => {})
    return { data: input.data }
  }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> { return this.cancelPayment(input as any) as any }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> { return { data: input.data } }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> { return { data: input.data, status: 'pending' } }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const d: any = input.data
    if (!d?.intent_id) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'no Airwallex intent to refund')
    const medusaRefundId = (input.context as any)?.idempotency_key
    const r = await awx('/pa/refunds/create', { request_id: medusaRefundId ? `refund:${medusaRefundId}` : `refund:${d.intent_id}:${input.amount}`, payment_intent_id: d.intent_id, amount: Number(input.amount), reason: 'requested_by_customer' })
    const entry = { medusa_refund_id: medusaRefundId ?? null, provider_refund_id: r.id, amount_minor: Math.round(Number(r.amount ?? input.amount) * 100), status: String(r.status ?? 'RECEIVED').toLowerCase() }
    const prior = (d.dr_refunds ?? []).filter((x: any) => x.provider_refund_id !== r.id)
    return { data: { ...d, dr_refunds: [...prior, entry] } }
  }
  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const s = (input.data as any)?.awx_status
    return { status: s === 'SUCCEEDED' ? 'captured' : s === 'CANCELLED' ? 'canceled' : 'pending' }
  }

  async getWebhookActionAndData(p: ProviderWebhookPayload['payload']): Promise<WebhookActionResult> {
    const raw = typeof p.rawData === 'string' ? p.rawData : (p.rawData as Buffer)?.toString('utf8') ?? JSON.stringify(p.data)
    if (!verifyAirwallexWebhook(raw, p.headers as any)) return { action: 'not_supported' } // bad/stale signature: never act on it
    const ev: any = p.data
    const obj = ev?.data?.object ?? {}
    const session_id = obj.metadata?.session_id // set on the intent at creation; only payment_intent.* events carry it
    const amount = Number(obj.amount ?? 0)
    if (!session_id) return { action: 'not_supported' }
    if (ev?.name === 'payment_intent.succeeded') return { action: 'captured', data: { session_id, amount } as any }
    if (ev?.name === 'payment_intent.cancelled') return { action: 'failed', data: { session_id, amount } as any }
    return { action: 'not_supported' }
  }
}
export default AirwallexProviderService
