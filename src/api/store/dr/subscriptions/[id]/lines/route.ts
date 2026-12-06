import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOwned, linesFor } from '../../../../../../lib/subscriptions'
import { bffCustomer, handle } from '../../../_util'
/** GET /store/dr/subscriptions/:id/lines — recurring lines + add-ons the customer can add (contracts/subscription.ts SubscriptionLinesResponse). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => linesFor(req.scope, await getOwned(req.scope, req.params.id, bffCustomer(req))))
}
