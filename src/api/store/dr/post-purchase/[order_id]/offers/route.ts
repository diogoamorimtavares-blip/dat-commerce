import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { postPurchaseOffers } from '../../../../../../lib/post-purchase'
import { handle } from '../../../_util'
// GET /store/dr/post-purchase/:order_id/offers → { order_id, steps: PostPurchaseStep[] } — priced exactly as accept charges.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'no-store')
  await handle(res, () => postPurchaseOffers(req.scope, req.params.order_id))
}
