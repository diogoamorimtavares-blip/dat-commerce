import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOffer } from '../../../../../lib/checkout'
import { handle } from '../../_util'
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => ({ offer: await getOffer(req.scope, req.params.offer_id, req.query.version ? Number(req.query.version) : undefined) }))
}
