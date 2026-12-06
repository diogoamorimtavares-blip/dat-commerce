import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import type { LifecycleEvent } from '../../contracts/events'
import { LIFECYCLE_EVENT } from '../lib/events'
import { isTestRecord } from '../lib/test-mode'
import { klaviyoPost, marketProfileProps, subscribeOnConsent } from '../lib/klaviyo'

/** Klaviyo metrics "Ritora <Event>" (account TdZzTb). No-op unless KLAVIYO_PRIVATE_KEY is set; test / controlled_test events never leave the system.
 *  Every event sets the profile's Market (ES/FR) + ritora_lang (es/fr); an Order Placed / Subscription Started with explicit
 *  marketing_consent === true also subscribes the email to the Ritora list (KLAVIYO_RITORA_LIST_ID, src/lib/klaviyo.ts). */
export const KLAVIYO_COMPANY_ID = 'TdZzTb'
export function buildKlaviyoEvent(e: LifecycleEvent) {
  return {
    data: {
      type: 'event',
      attributes: {
        profile: { data: { type: 'profile', attributes: { email: e.customer.email, ...(e.customer.first_name ? { first_name: e.customer.first_name } : {}), ...(e.customer.id ? { external_id: e.customer.id } : {}), properties: marketProfileProps(e) } } },
        metric: { data: { type: 'metric', attributes: { name: `Ritora ${e.name}` } } },
        properties: {
          market: e.market, locale: e.locale, order_id: e.order_id, subscription_id: e.subscription_id, offer: e.offer, items: e.items, renewal_index: e.renewal_index,
          cancel_reason: e.cancel_reason, failure: e.failure, next_charge_at: e.next_charge_at, marketing_consent: e.customer.marketing_consent,
          // payments: 'Payment Action Required' carries action_url (the email's 3DS link); 'Refund Issued' / 'Dispute Opened' carry amounts.
          ...(e.action_url ? { action_url: e.action_url } : {}), ...(e.payment_provider ? { payment_provider: e.payment_provider } : {}),
          ...(e.refund ? { refund_amount: e.refund.amount_minor / 100, refund_full: e.refund.full } : {}),
          ...(e.promo_codes?.length ? { promo_codes: e.promo_codes, discount: (e.discount_minor ?? 0) / 100 } : {}),
          ...(e.dispute ? { dispute_amount: e.dispute.amount_minor / 100, dispute_reason: e.dispute.reason } : {}),
          // 'Order Fulfilled': shipping-flow tracking link; 'Checkout Started': the checkout URL (abandonment flow).
          ...(e.tracking?.url ? { tracking_url: e.tracking.url } : {}), ...(e.tracking?.number ? { tracking_number: e.tracking.number } : {}),
          ...(e.tracking?.carrier ? { carrier: e.tracking.carrier } : {}), ...(e.event_source_url ? { checkout_url: e.event_source_url } : {}),
          // every line (pack + add-ons + gifts) is in `items`; subscriptions also carry what each renewal charges
          ...(e.recurring_total_minor !== undefined ? { recurring_total: e.recurring_total_minor / 100 } : {}), ...(e.cadence_days ? { cadence_days: e.cadence_days } : {}),
          currency: 'EUR', value: (e.value_minor ?? 0) / 100,
        },
        value: (e.value_minor ?? 0) / 100, value_currency: 'EUR',
        time: e.occurred_at, unique_id: e.event_id, // idempotent on retries
      },
    },
  }
}
export default async function klaviyoHandler({ event }: SubscriberArgs<LifecycleEvent>) {
  const e = event.data
  const key = process.env.KLAVIYO_PRIVATE_KEY
  if (!key || !e.customer?.email) return
  if (isTestRecord(e)) return
  await klaviyoPost('events/', key, buildKlaviyoEvent(e))
  await subscribeOnConsent(e, key)
}
export const config: SubscriberConfig = { event: LIFECYCLE_EVENT }
