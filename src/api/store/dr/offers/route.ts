import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listOffers } from '../../../../lib/checkout'
import { handle } from '../_util'
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => ({ offers: await listOffers(req.scope, req.query.market as string | undefined) }))
}
