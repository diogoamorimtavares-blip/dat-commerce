import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { acceptPostPurchase } from '../../../../../../lib/post-purchase'
import { handle } from '../../../_util'
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, () => acceptPostPurchase(req.scope, req.params.order_id, req.body as any))
}
