import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOwned } from '../../../../../lib/subscriptions'
import { retentionFor } from '../../../../../lib/subscription-requests'
import { DrError } from '../../../../../lib/offers'
import { bffCustomer, handle } from '../../_util'

/** GET /store/dr/subscription-requests/retention?subscription_id=&reason= — configured alternatives for that reason. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => {
    const who = bffCustomer(req)
    const id = String((req.query as any).subscription_id ?? '')
    if (!id) throw new DrError('subscription_required', 'subscription_id required', 400)
    const sub = await getOwned(req.scope, id, who)
    return retentionFor(req.scope, sub, String((req.query as any).reason ?? '') as any)
  })
}
