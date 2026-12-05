/**
 * Ritora discount codes — native Medusa promotions (admin → Promotions). Idempotent: creates the missing codes, never
 * touches an existing one (edit those in the admin).
 *
 *   npm run seed:promotions   (VPS, compiled: docker compose -p dc-staging exec server npx medusa exec ./scripts/seed-promotions.js)
 *
 * Shared, language-neutral codes: the same code works in ES / FR / any locale; matching is case-insensitive and trims
 * whitespace ("10off", " Welcome " and "EXTRA20" all work). EDIT THE VALUES HERE.
 */
import type { ExecArgs } from '@medusajs/framework/types'
import { seedPromotions, type PromoSeed } from '../src/lib/seed-promotions'

export const RITORA_PROMOTIONS: PromoSeed[] = [
  // owner-confirmed values (2026-12-05). 10 % off the order (products + shipping), first order only (renewals at the normal price)
  { code: '10OFF', type: 'percentage', value: 10, target: 'order', renewals: false },
  // 20 % off the order, first order only
  { code: 'EXTRA20', type: 'percentage', value: 20, target: 'order', renewals: false },
  // welcome code (Klaviyo welcome flow): 10 %, first order only, once per customer email — owner-confirmed 2026-12-05
  { code: 'WELCOME', type: 'percentage', value: 10, target: 'order', renewals: false, per_customer_limit: 1 },
]

export default async function run({ container }: ExecArgs) {
  const res = await seedPromotions(container, RITORA_PROMOTIONS)
  for (const r of res) console.log(`[seed-promotions] ${r.code}: ${r.action} (${r.id})`)
}
