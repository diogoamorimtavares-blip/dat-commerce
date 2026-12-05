import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOwned, runCommand } from '../../../../../../lib/subscriptions'
import { bffCustomer, handle } from '../../../_util'
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => {
    const who = bffCustomer(req)
    const sub = await getOwned(req.scope, req.params.id, who)
    return runCommand(req.scope, sub, req.body as any, String(req.headers['idempotency-key'] ?? ''))
  })
}
