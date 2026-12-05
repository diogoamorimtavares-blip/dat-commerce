import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ensureCostConfig, listCostConfigs, saveCostConfig } from '../../../../lib/reporting/costs'
import { actor, adminHandle } from '../_util'
/**
 * GET  /admin/reporting/costs?brand=ritora → every version (seeds the PLACEHOLDER v1 if the brand has none).
 * POST /admin/reporting/costs { brand, data: CostConfigData, source, effective_from?, placeholder?, notes? } → the NEXT version.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const brand = String((req.query as any).brand ?? 'ritora').toLowerCase()
  await adminHandle(res, async () => { await ensureCostConfig(req.scope, brand); return { cost_configs: await listCostConfigs(req.scope, brand) } })
}
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await adminHandle(res, async () => ({ cost_config: await saveCostConfig(req.scope, { ...(req.body as any), created_by: actor(req) }) }), 201)
}
