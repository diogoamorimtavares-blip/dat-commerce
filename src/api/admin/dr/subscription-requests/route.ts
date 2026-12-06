import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listRequestsAdmin } from '../../../../lib/subscription-requests'
import { handle } from '../../../store/dr/_util'

/** GET /admin/dr/subscription-requests?status=pending&type=cancel,pause&subscription_id=&email=&limit=&offset= (admin auth). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q: any = req.query ?? {}
  await handle(res, async () => listRequestsAdmin(req.scope, {
    status: q.status ? String(q.status) : undefined, type: q.type ? String(q.type) : undefined,
    subscription_id: q.subscription_id ? String(q.subscription_id) : undefined, email: q.email ? String(q.email) : undefined,
    limit: q.limit ? Number(q.limit) : undefined, offset: q.offset ? Number(q.offset) : undefined,
  }))
}
