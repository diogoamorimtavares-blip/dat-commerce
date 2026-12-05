import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { reconciliationReport } from '../../../../lib/payments/reconciliation'
import { handle } from '../../../store/dr/_util'
/** GET /admin/dr/reconciliation?from&to — admin session / secret API key only (Medusa protects /admin/*). Test orders excluded. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => reconciliationReport(req.scope, { from: (req.query as any).from, to: (req.query as any).to }))
}
