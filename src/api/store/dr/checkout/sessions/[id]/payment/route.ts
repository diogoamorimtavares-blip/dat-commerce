import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { initPayment } from '../../../../../../../lib/checkout'
import { handle } from '../../../../_util'
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, () => initPayment(req.scope, req.params.id, req.body as any))
}
