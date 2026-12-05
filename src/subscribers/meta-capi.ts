import { createHash } from 'node:crypto'
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import type { LifecycleEvent } from '../../contracts/events'
import { LIFECYCLE_EVENT } from '../lib/events'

// Subscription Started -> Subscribe (value = renewal amount; event_id = subscribe_event_id shared with the browser pixel).
// Renewals are NOT Purchase: custom RenewalPurchase, so ad optimisation never counts them as acquisition conversions.
const MAP: Record<string, string> = { 'Order Placed': 'Purchase', 'Checkout Started': 'InitiateCheckout', 'Subscription Started': 'Subscribe', 'Renewal Succeeded': 'RenewalPurchase' }
const digits = (v: string) => v.replace(/[^0-9]/g, '')
const norm = (v?: string) => (v ?? '').trim().toLowerCase()
const normAlnum = (v?: string) => norm(v).replace(/[^\p{L}\p{N}]/gu, '') // zp/ct: lowercase, no spaces/punctuation
const hashed = (v: string, f: (x?: string) => string = norm) => (f(v) ? [sha(f(v))] : undefined)
const sha = (v: string) => createHash('sha256').update(v.trim().toLowerCase()).digest('hex')

export function buildCapiPayload(e: LifecycleEvent, attribution?: any) {
  const t = attribution?.last_touch ?? {}
  return {
    event_name: MAP[e.name], event_time: Math.floor(new Date(e.occurred_at).getTime() / 1000), event_id: e.event_id, action_source: 'website',
    event_source_url: e.event_source_url ?? process.env.DR_CHECKOUT_URL ?? 'https://ritora.shop/checkout', // the checkout URL, not the landing path
    user_data: {
      em: e.customer.email ? [sha(e.customer.email)] : undefined,
      ph: e.customer.phone && digits(e.customer.phone) ? [sha(digits(e.customer.phone))] : undefined, // E.164 digits, hashed
      fn: e.customer.first_name ? hashed(e.customer.first_name) : undefined, ln: e.customer.last_name ? hashed(e.customer.last_name) : undefined,
      zp: e.customer.postal_code ? hashed(e.customer.postal_code, normAlnum) : undefined, ct: e.customer.city ? hashed(e.customer.city, normAlnum) : undefined,
      country: e.customer.country_code ? hashed(e.customer.country_code) : undefined,
      fbc: t.fbc, fbp: t.fbp, external_id: e.customer.id ? [sha(e.customer.id)] : undefined,
      client_ip_address: attribution?.client_ip_address, client_user_agent: attribution?.client_user_agent, // NOT hashed (Meta requirement)
    },
    custom_data: { currency: 'EUR', value: (e.value_minor ?? 0) / 100, content_ids: e.items?.map(i => i.sku), num_items: e.items?.reduce((n, i) => n + i.qty, 0), order_id: e.order_id },
  }
}

/** Meta CAPI. Dry-run (log payload) without META_PIXEL_ID + META_CAPI_TOKEN. Consent-aware. event_id is shared with the pixel for dedup.
 *  Renewals are off-session server events not caused by an ad click; they are only sent when META_CAPI_SEND_RENEWALS=true. */
export default async function metaCapiHandler({ event, container }: SubscriberArgs<LifecycleEvent>) {
  const e = event.data
  if (!MAP[e.name]) return
  // test-order isolation: controlled (real-money) tests never reach Meta; manual tests only with an explicit Meta test_event_code
  if (e.controlled_test) { console.log(`[capi] skip ${e.name} ${e.event_id}: controlled_test`); return }
  if (e.test && !process.env.META_TEST_EVENT_CODE) { console.log(`[capi] skip ${e.name} ${e.event_id}: test`); return }
  if (e.name === 'Renewal Succeeded' && process.env.META_CAPI_SEND_RENEWALS !== 'true') return // off by default: not caused by an ad click
  if (e.name === 'Checkout Started') return // no identity yet
  if (!e.customer.marketing_consent && process.env.META_CAPI_REQUIRE_CONSENT !== 'false') {
    console.log(`[capi] skip ${e.name} ${e.event_id}: no marketing consent`); return
  }
  let attribution: any
  if (e.attribution_id) {
    const evsvc: any = container.resolve('dr_event')
    const [first] = await evsvc.listDrEventLogs({ attribution_id: e.attribution_id, name: 'Order Placed' })
    attribution = first?.payload?.attribution
  }
  const payload = buildCapiPayload(e, (e as any).attribution ?? attribution)
  const pixel = process.env.META_PIXEL_ID, token = process.env.META_CAPI_TOKEN
  if (!pixel || !token) { console.log('[capi:dry_run]', JSON.stringify(payload)); return }
  const r = await fetch(`https://graph.facebook.com/v21.0/${pixel}/events?access_token=${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: [payload], ...(process.env.META_TEST_EVENT_CODE ? { test_event_code: process.env.META_TEST_EVENT_CODE } : {}) }) })
  if (!r.ok) console.error('[capi] failed', r.status, await r.text())
}
export const config: SubscriberConfig = { event: LIFECYCLE_EVENT }
