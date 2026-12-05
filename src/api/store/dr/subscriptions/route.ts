import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listForCustomer } from '../../../../lib/subscriptions'
import { bffCustomer, handle } from '../_util'
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => ({ subscriptions: await listForCustomer(req.scope, bffCustomer(req)) }))
}
