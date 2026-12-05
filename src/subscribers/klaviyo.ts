import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import type { LifecycleEvent } from '../../contracts/events'
import { LIFECYCLE_EVENT } from '../lib/events'
import { isTestRecord } from '../lib/test-mode'

/** Klaviyo metrics "Ritora <Event>" (account TdZzTb). No-op unless KLAVIYO_PRIVATE_KEY is set; test / controlled_test events never leave the system. */
export const KLAVIYO_COMPANY_ID = 'TdZzTb'
export function buildKlaviyoEvent(e: LifecycleEvent) {
  return {
    data: {
      type: 'event',
      attributes: {
        profile: { data: { type: 'profile', attributes: { email: e.customer.email, ...(e.customer.first_name ? { first_name: e.customer.first_name } : {}), ...(e.customer.id ? { external_id: e.customer.id } : {}) } } },
        metric: { data: { type: 'metric', attributes: { name: `Ritora ${e.name}` } } },
        properties: {
          market: e.market, locale: e.locale, order_id: e.order_id, subscription_id: e.subscription_id, offer: e.offer, items: e.items, renewal_index: e.renewal_index,
          cancel_reason: e.cancel_reason, failure: e.failure, next_charge_at: e.next_charge_at, marketing_consent: e.customer.marketing_consent,
          // payments: 'Payment Action Required' carries action_url (the email's 3DS link); 'Refund Issued' / 'Dispute Opened' carry amounts.
          ...(e.action_url ? { action_url: e.action_url } : {}), ...(e.payment_provider ? { payment_provider: e.payment_provider } : {}),
          ...(e.refund ? { refund_amount: e.refund.amount_minor / 100, refund_full: e.refund.full } : {}),
          ...(e.promo_codes?.length ? { promo_codes: e.promo_codes, discount: (e.discount_minor ?? 0) / 100 } : {}),
          ...(e.dispute ? { dispute_amount: e.dispute.amount_minor / 100, dispute_reason: e.dispute.reason } : {}),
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
  const r = await fetch('https://a.klaviyo.com/api/events/', {
    method: 'POST',
    headers: { Authorization: `Klaviyo-API-Key ${key}`, revision: process.env.KLAVIYO_API_REVISION ?? '2024-10-15', 'content-type': 'application/vnd.api+json', accept: 'application/vnd.api+json' },
    body: JSON.stringify(buildKlaviyoEvent(e)),
  }).catch((err: any) => { console.error('[klaviyo] network', err.message); return null })
  if (r && !r.ok && r.status !== 409) console.error('[klaviyo] failed', r.status, (await r.text()).slice(0, 300))
}
export const config: SubscriberConfig = { event: LIFECYCLE_EVENT }
