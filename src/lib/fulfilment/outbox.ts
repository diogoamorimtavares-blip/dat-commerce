import type { FulfilmentOrder } from '../../../contracts/fulfilment'
import type { FulfilmentAdapter, SendOutcome } from './adapters'
import { fulfilmentProblems } from './order'

/**
 * Transactional-outbox logic for fulfilment (storage-agnostic, so it is unit-tested with an in-memory store and run in
 * Medusa against the `dr_fulfilment_outbox` table). Guarantees:
 *  - one row per external_id (enqueue is idempotent; a re-enqueue never resets a sent row);
 *  - a paid order is never dropped: target `none` → `held`; transient failure → `pending` with backoff;
 *    only a permanent refusal (or MAX_ATTEMPTS) → `dead`, which an operator re-queues;
 *  - Supply is idempotent on external_id, so an at-least-once re-send is safe.
 */
export type OutboxStatus = 'pending' | 'held' | 'sent' | 'dead'
export interface OutboxRow {
  id: string
  external_id: string
  order_id: string
  brand: string
  target: string
  status: OutboxStatus
  attempts: number
  next_attempt_at: Date
  last_error: string | null
  payload: FulfilmentOrder
  response: Record<string, unknown> | null
  sent_at: Date | null
}
export interface OutboxStore {
  findByExternalId(external_id: string): Promise<OutboxRow | null>
  create(row: Omit<OutboxRow, 'id'>): Promise<OutboxRow>
  update(id: string, patch: Partial<OutboxRow>): Promise<OutboxRow>
  /** pending rows due now + held rows (re-evaluated in case the target changed), oldest first. */
  due(now: Date, limit: number): Promise<OutboxRow[]>
}

export const MAX_ATTEMPTS = 12
/** 1m, 2m, 4m … capped at 6h; 12 attempts ≈ 1 day before `dead`. */
export function backoffMs(attempts: number): number { return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 6 * 3600_000) }

export async function enqueue(store: OutboxStore, order: FulfilmentOrder, orderId: string, target: string, now = new Date()): Promise<OutboxRow> {
  const existing = await store.findByExternalId(order.external_id)
  if (existing) {
    // Newer state of the same order (e.g. cancellation) replaces the payload; a sent row is re-sent so Supply sees it.
    if (existing.payload.updated_at >= order.updated_at) return existing
    return store.update(existing.id, { payload: order, status: existing.status === 'dead' ? 'dead' : 'pending', next_attempt_at: now })
  }
  return store.create({ external_id: order.external_id, order_id: orderId, brand: order.brand, target, status: 'pending', attempts: 0, next_attempt_at: now, last_error: null, payload: order, response: null, sent_at: null })
}

export function applyOutcome(row: OutboxRow, out: SendOutcome, now = new Date()): Partial<OutboxRow> {
  switch (out.kind) {
    case 'sent': return { status: 'sent', attempts: row.attempts + 1, response: out.response, last_error: null, sent_at: now, target: 'supply' }
    case 'held': return { status: 'held', last_error: out.reason, target: 'none', next_attempt_at: now }
    case 'dead': return { status: 'dead', attempts: row.attempts + 1, last_error: out.error }
    case 'retry': {
      const attempts = row.attempts + 1
      return attempts >= MAX_ATTEMPTS
        ? { status: 'dead', attempts, last_error: `gave up after ${attempts} attempts: ${out.error}` }
        : { status: 'pending', attempts, last_error: out.error, next_attempt_at: new Date(now.getTime() + backoffMs(attempts)) }
    }
  }
}

export async function dispatch(store: OutboxStore, row: OutboxRow, adapter: FulfilmentAdapter, now = new Date()): Promise<OutboxRow> {
  if (row.status === 'sent' || row.status === 'dead') return row
  const problems = fulfilmentProblems(row.payload)
  const out: SendOutcome = problems.length && adapter.target === 'supply' ? { kind: 'dead', error: `not shippable: ${problems.join(', ')}` } : await adapter.send(row.payload)
  return store.update(row.id, applyOutcome(row, out, now))
}

/** Retry tick: everything due, each through its brand's current adapter. */
export async function drain(store: OutboxStore, adapterFor: (brand: string) => FulfilmentAdapter, now = new Date(), limit = 50) {
  const rows = await store.due(now, limit)
  const result = { sent: 0, pending: 0, held: 0, dead: 0 }
  for (const r of rows) {
    const adapter = adapterFor(r.brand)
    if (r.status === 'held' && adapter.target === 'none') { result.held++; continue } // still parked: no write
    result[(await dispatch(store, r, adapter, now)).status]++
  }
  return result
}

/** Operator action: a dead row goes back to pending (e.g. after a SKU map fix in Supply). */
export async function requeue(store: OutboxStore, external_id: string, now = new Date()) {
  const r = await store.findByExternalId(external_id)
  if (!r) throw new Error(`no outbox row for ${external_id}`)
  return store.update(r.id, { status: 'pending', attempts: 0, next_attempt_at: now, last_error: null })
}
