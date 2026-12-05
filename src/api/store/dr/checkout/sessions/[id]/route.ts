import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { buildQuote, updateSession } from '../../../../../../lib/checkout'
import { handle } from '../../../_util'
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => ({ session_id: req.params.id, quote: await buildQuote(req.scope, req.params.id) }))
}
export async function PATCH(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, () => updateSession(req.scope, req.params.id, req.body as any))
}
