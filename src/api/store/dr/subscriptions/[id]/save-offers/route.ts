import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOwned, saveOffersFor } from '../../../../../../lib/subscriptions'
import { bffCustomer, handle } from '../../../_util'
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => {
    const sub = await getOwned(req.scope, req.params.id, bffCustomer(req))
    return { save_offers: saveOffersFor(sub, req.query.reason as any) }
  })
}
