import type { FulfilmentOrder } from '../../../contracts/fulfilment'
import { getBrand, type FulfilmentTarget } from '../brand'
import { sign } from './signature'

/**
 * Fulfilment adapters. Medusa → DAT Supply directly; there is no Shopify adapter for any DAT Commerce brand.
 * `none` keeps the order in the outbox as `held` (nothing lost): flip the brand to `supply` and the retry job sends them.
 */
export type SendOutcome =
  | { kind: 'sent'; response: Record<string, unknown> }   // Supply stored it (or already had it)
  | { kind: 'retry'; error: string; status?: number }      // transient: back off and try again
  | { kind: 'dead'; error: string; status?: number }       // permanent: an operator must look
  | { kind: 'held'; reason: string }                       // target none: kept, not sent

export interface FulfilmentAdapter {
  target: FulfilmentTarget
  send(order: FulfilmentOrder): Promise<SendOutcome>
}

export const noneAdapter: FulfilmentAdapter = { target: 'none', send: async () => ({ kind: 'held', reason: 'FULFILMENT_TARGET=none' }) }

export interface SupplyAdapterOptions {
  url?: string                                 // SUPPLY_INGEST_URL
  secret?: string                              // SUPPLY_INGEST_SECRET (HMAC)
  fetchImpl?: typeof fetch
  timeoutMs?: number
  now?: () => number
}

/** Classifies a Supply HTTP answer. 409 = already stored under this external_id = success (idempotent). */
export function classify(status: number, body: any): SendOutcome {
  if (status >= 200 && status < 300) return { kind: 'sent', response: { status, ...(body && typeof body === 'object' ? body : {}) } }
  if (status === 409) return { kind: 'sent', response: { status, duplicate: true, ...(body && typeof body === 'object' ? body : {}) } }
  const msg = `supply ${status}: ${typeof body === 'string' ? body : JSON.stringify(body ?? {})}`.slice(0, 400)
  if (status === 400 || status === 404 || status === 410 || status === 422) return { kind: 'dead', error: msg, status }
  return { kind: 'retry', error: msg, status } // 401/403 (rotated secret), 408, 429, 5xx
}

export function supplyAdapter(o: SupplyAdapterOptions = {}): FulfilmentAdapter {
  const url = o.url ?? process.env.SUPPLY_INGEST_URL
  const secret = o.secret ?? process.env.SUPPLY_INGEST_SECRET
  const f = o.fetchImpl ?? fetch
  const now = o.now ?? Date.now
  return {
    target: 'supply',
    async send(order) {
      if (!url || !secret) return { kind: 'retry', error: 'SUPPLY_INGEST_URL / SUPPLY_INGEST_SECRET not configured' }
      const body = JSON.stringify(order)
      const ts = Math.floor(now() / 1000)
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 15000)
      try {
        const r = await f(url, {
          method: 'POST', signal: ctl.signal,
          headers: { 'content-type': 'application/json', 'idempotency-key': order.external_id, 'x-dat-timestamp': String(ts), 'x-dat-signature': sign(secret, ts, body), 'x-dat-source': 'dat-commerce' },
          body,
        })
        const text = await r.text()
        let parsed: any = text
        try { parsed = text ? JSON.parse(text) : {} } catch { /* keep text */ }
        return classify(r.status, parsed)
      } catch (e: any) {
        return { kind: 'retry', error: `supply unreachable: ${String(e?.name === 'AbortError' ? 'timeout' : e?.message ?? e)}`.slice(0, 400) }
      } finally { clearTimeout(timer) }
    },
  }
}

/** The adapter for a brand (registry `fulfilment.target`, env-overridable). Unknown targets are refused at registry load. */
export function adapterFor(brand: string, opts: SupplyAdapterOptions = {}): FulfilmentAdapter {
  return getBrand(brand).fulfilment.target === 'supply' ? supplyAdapter(opts) : noneAdapter
}
