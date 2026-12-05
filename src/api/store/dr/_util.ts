import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { timingSafeEqual } from 'node:crypto'
import { DrError } from '../../../lib/offers'
import { safeEqual } from '../../../lib/safe-equal'

export async function handle(res: MedusaResponse, fn: () => Promise<unknown>, status = 200) {
  try {
    res.status(status).json((await fn()) as any)
  } catch (e: any) {
    if (e instanceof DrError) return res.status(e.status).json({ code: e.code, message: e.message })
    console.error('[dr]', e)
    res.status(500).json({ code: 'internal_error', message: e?.message ?? 'error' })
  }
}

/** Pilot auth: server-to-server from the datsites BFF. Trust x-dr-customer-* only when x-dr-bff-secret matches DR_BFF_SECRET. */
export function bffCustomer(req: MedusaRequest): { id?: string; email?: string } {
  const secret = process.env.DR_BFF_SECRET
  const got = String(req.headers['x-dr-bff-secret'] ?? '')
  const ok = !!secret && got.length === secret.length && timingSafeEqual(Buffer.from(got), Buffer.from(secret))
  if (!ok) throw new DrError('unauthorized', 'invalid BFF credentials', 401)
  const id = String(req.headers['x-dr-customer-id'] ?? '') || undefined
  const email = String(req.headers['x-dr-customer-email'] ?? '').toLowerCase() || undefined
  if (!id && !email) throw new DrError('unauthorized', 'customer identity required', 401)
  return { id, email }
}

export const scId = (req: any): string | undefined => req.publishable_key_context?.sales_channel_ids?.[0]

/** Server-to-server reads that return order PII: when DR_BFF_SECRET is configured, x-dr-bff-secret must match it. */
export function requireBffSecretIfConfigured(req: MedusaRequest): void {
  const secret = process.env.DR_BFF_SECRET
  if (!secret) return
  if (!safeEqual(String(req.headers['x-dr-bff-secret'] ?? ''), secret)) throw new DrError('unauthorized', 'invalid BFF credentials', 401)
}

/** Money-moving server-to-server calls: x-dr-bff-secret MUST match DR_BFF_SECRET — fails closed when the secret is not configured. */
export function requireBffSecret(req: MedusaRequest): void {
  if (!safeEqual(String(req.headers['x-dr-bff-secret'] ?? ''), process.env.DR_BFF_SECRET ?? '')) throw new DrError('unauthorized', 'invalid BFF credentials', 401)
}
