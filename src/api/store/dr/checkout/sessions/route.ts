import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { createSession } from '../../../../../lib/checkout'
import { handle, scId } from '../../_util'
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, () => createSession(req.scope, req.body as any, scId(req)), 201)
}
