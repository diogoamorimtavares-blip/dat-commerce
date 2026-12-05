import type { LifecycleEvent } from '../../contracts/events'

/** Klaviyo REST helpers for the Ritora lifecycle subscriber (src/subscribers/klaviyo.ts). Pure builders + one fetch wrapper. */
export const KLAVIYO_API = 'https://a.klaviyo.com/api'
export const DEFAULT_RITORA_LIST_ID = 'UxfbmE'
export const ritoraListId = () => process.env.KLAVIYO_RITORA_LIST_ID || DEFAULT_RITORA_LIST_ID

/** Events whose explicit checkout consent subscribes the buyer to email marketing (one order / subscription start, not every follow-up). */
export const CONSENT_SUBSCRIBE_EVENTS = new Set<LifecycleEvent['name']>(['Order Placed', 'Subscription Started'])

/** Profile properties that drive the flows' language / market splits: Market = ES | FR, ritora_lang = es | fr. */
export function marketProfileProps(e: Pick<LifecycleEvent, 'market' | 'locale'>): { Market?: string; ritora_lang?: string } {
  const market = String(e.market ?? '').toLowerCase()
  const lang = String(e.locale ?? '').slice(0, 2).toLowerCase() || market
  return { ...(market ? { Market: market.toUpperCase() } : {}), ...(lang ? { ritora_lang: lang } : {}) }
}

/** Only an explicit `marketing_consent === true` with an email on a consent event qualifies — never inferred, never test records. */
export function shouldSubscribe(e: LifecycleEvent): boolean {
  if (e.test || e.controlled_test) return false
  if (!CONSENT_SUBSCRIBE_EVENTS.has(e.name)) return false
  return e.customer?.marketing_consent === true && !!e.customer?.email
}

/** POST /api/profile-subscription-bulk-create-jobs body. consented_at = when the event happened (requires historical_import). */
export function buildSubscribeJob(e: LifecycleEvent, listId = ritoraListId()) {
  return {
    data: {
      type: 'profile-subscription-bulk-create-job',
      attributes: {
        custom_source: 'Ritora checkout',
        historical_import: true,
        profiles: { data: [{ type: 'profile', attributes: {
          email: e.customer.email,
          subscriptions: { email: { marketing: { consent: 'SUBSCRIBED', consented_at: e.occurred_at } } },
        } }] },
      },
      relationships: { list: { data: { type: 'list', id: listId } } },
    },
  }
}

/** In-process idempotency: one subscribe job per email + list per process (Klaviyo itself treats a repeat subscribe as a no-op). */
const subscribed = new Set<string>()
export const _resetSubscribed = () => subscribed.clear()

export async function klaviyoPost(path: string, key: string, body: unknown): Promise<boolean> {
  const r = await fetch(`${KLAVIYO_API}/${path}`, {
    method: 'POST',
    headers: { Authorization: `Klaviyo-API-Key ${key}`, revision: process.env.KLAVIYO_API_REVISION ?? '2024-10-15', 'content-type': 'application/vnd.api+json', accept: 'application/vnd.api+json' },
    body: JSON.stringify(body),
  }).catch((err: any) => { console.error(`[klaviyo] ${path} network`, err.message); return null })
  if (r && !r.ok && r.status !== 409) { console.error(`[klaviyo] ${path} failed`, r.status, (await r.text()).slice(0, 300)); return false }
  return !!r
}

export async function subscribeOnConsent(e: LifecycleEvent, key: string | undefined = process.env.KLAVIYO_PRIVATE_KEY): Promise<boolean> {
  if (!key || !shouldSubscribe(e)) return false
  const listId = ritoraListId()
  const k = `${listId}:${e.customer.email.trim().toLowerCase()}`
  if (subscribed.has(k)) return false
  const ok = await klaviyoPost('profile-subscription-bulk-create-jobs/', key, buildSubscribeJob(e, listId))
  if (ok) { if (subscribed.size > 10_000) subscribed.clear(); subscribed.add(k) }
  return ok
}
