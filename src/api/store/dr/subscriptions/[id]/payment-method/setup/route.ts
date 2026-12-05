import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOwned, paymentMethodSetup } from '../../../../../../../lib/subscriptions'
import { bffCustomer, handle } from '../../../../_util'
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => paymentMethodSetup(req.scope, await getOwned(req.scope, req.params.id, bffCustomer(req))))
}
