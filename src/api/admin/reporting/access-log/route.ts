import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { adminHandle } from '../_util'
/** GET /admin/reporting/access-log?key_id=&limit= — the reporting API audit trail, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q: any = req.query ?? {}
  const take = Math.min(Math.max(Number(q.limit ?? 200) || 200, 1), 5000)
  await adminHandle(res, async () => ({ access_log: await (req.scope.resolve('dr_reporting') as any).listDrReportingAccessLogs(q.key_id ? { key_id: String(q.key_id) } : {}, { order: { occurred_at: 'DESC' }, take }) }))
}
