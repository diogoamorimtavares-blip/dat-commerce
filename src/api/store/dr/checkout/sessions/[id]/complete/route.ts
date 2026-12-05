import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { completeSession } from '../../../../../../../lib/checkout'
import { handle } from '../../../../_util'
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, () => completeSession(req.scope, req.params.id, (req.body as any)?.idempotency_key ?? ''))
}
