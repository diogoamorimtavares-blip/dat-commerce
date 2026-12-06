import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getRequestAdmin } from '../../../../../lib/subscription-requests'
import { handle } from '../../../../store/dr/_util'

/** GET /admin/dr/subscription-requests/:id → { request, subscription } (admin auth). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => getRequestAdmin(req.scope, req.params.id))
}
