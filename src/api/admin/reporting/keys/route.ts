import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { createReportingKey, listReportingKeys } from '../../../../lib/reporting/keys'
import { actor, adminHandle } from '../_util'
// Admin session / secret API key only (Medusa protects /admin/*; Cloudflare Access protects it at the edge).
// GET → keys (prefix, scopes, last use; never the secret or its hash). POST { name, scopes?: ['pii'], brands?: [], rate_limit_per_minute? }
// → 201 { key: { key: "dcr_…" (shown ONCE), … } }.
export async function GET(_req: MedusaRequest, res: MedusaResponse) { await adminHandle(res, async () => ({ keys: await listReportingKeys(_req.scope) })) }
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const b: any = req.body ?? {}
  await adminHandle(res, async () => ({ key: await createReportingKey(req.scope, { name: b.name, scopes: b.scopes, brands: b.brands, rate_limit_per_minute: b.rate_limit_per_minute, created_by: actor(req) }) }), 201)
}
