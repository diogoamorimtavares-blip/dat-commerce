import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import { parseWebhook, processPaymentEvent, providerOf } from '../lib/payments/webhooks'

/**
 * DR side of every provider webhook delivered to /hooks/payment/<provider>_<id> (Stripe stripe_stripe, PayPal paypal_paypal,
 * Airwallex airwallex_airwallex). Medusa's own `payment-webhook-handler` completes carts from the same delivery; this one
 * records refunds / disputes / fees / payouts and completes SCA-authenticated renewals. Verified + processed once per event id.
 * A throw makes the event bus retry (and the receipt is released so the retry re-runs).
 */
export default async function drPaymentWebhookHandler({ event, container }: SubscriberArgs<{ provider: string; payload: any }>) {
  const provider = providerOf(event.data?.provider)
  if (!provider) return
  const parsed = await parseWebhook(provider, event.data.payload ?? {})
  if (!parsed) { console.warn(`[payments] ${provider} webhook rejected: signature / secret`); return }
  const outcome = await processPaymentEvent(container, parsed)
  if (outcome !== 'ignored') console.log(`[payments] ${provider} ${parsed.event_type} ${parsed.event_id}: ${outcome}`)
}
export const config: SubscriberConfig = { event: 'payment.webhook_received', context: { subscriberId: 'dr-payment-webhook' } }
