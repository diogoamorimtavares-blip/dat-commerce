import { randomUUID } from 'node:crypto'
import { Modules } from '@medusajs/framework/utils'
import type { LifecycleEvent } from '../../contracts/events'

export const LIFECYCLE_EVENT = 'dr.lifecycle'

/** Emit ONE bus event `dr.lifecycle` with data = LifecycleEvent. event_id defaults to a fresh uuid (pass a stable one for dedup). */
export async function emitLifecycle(
  container: any,
  e: Omit<LifecycleEvent, 'event_id' | 'occurred_at' | 'brand'> & { event_id?: string; occurred_at?: string; brand?: 'ritora' },
): Promise<LifecycleEvent> {
  const full: LifecycleEvent = { event_id: e.event_id ?? randomUUID(), occurred_at: e.occurred_at ?? new Date().toISOString(), brand: 'ritora', ...e } as LifecycleEvent
  const bus = container.resolve(Modules.EVENT_BUS)
  await bus.emit({ name: LIFECYCLE_EVENT, data: full })
  return full
}

/**
 * 'Checkout Started' is first emitted at session creation, before there is an email, so Klaviyo drops it. Once the email is
 * known (session update) it is emitted again ONCE per session with the SAME event_id (`<purchase_event_id>:cs`): Klaviyo dedupes
 * on unique_id (the first never reached it), the warehouse log dedupes on event_id+name, Meta CAPI ignores Checkout Started.
 * Returns null when it must not be emitted (no email, already identified, not a DR session).
 */
export function checkoutStartedWithEmail(
  dr: { purchase_event_id?: string; checkout_started_identified?: boolean; market: 'es' | 'fr'; locale: string; offer_id: string; offer_version: number; tier_id: string; purchase: 'subscription' | 'one_time'; marketing_consent?: boolean; attribution?: any; experiment?: any; checkout_url?: string; test?: boolean; controlled_test?: boolean } | null | undefined,
  email: string | undefined, customerId?: string,
) {
  if (!dr?.purchase_event_id || !email || dr.checkout_started_identified) return null
  return {
    name: 'Checkout Started' as const, event_id: `${dr.purchase_event_id}:cs`, market: dr.market, locale: dr.locale,
    customer: { id: customerId ?? '', email, marketing_consent: dr.marketing_consent === true },
    offer: { offer_id: dr.offer_id, version: dr.offer_version, tier_id: dr.tier_id, purchase: dr.purchase },
    attribution_id: dr.attribution?.attribution_id, attribution: dr.attribution, experiment: dr.experiment,
    ...(dr.checkout_url ? { event_source_url: dr.checkout_url } : {}),
    ...(dr.test ? { test: true } : {}), ...(dr.controlled_test ? { controlled_test: true } : {}),
  }
}
