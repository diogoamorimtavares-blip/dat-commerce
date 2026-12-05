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
