import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getSessionState } from '../../../../../../lib/checkout'
import { handle } from '../../../_util'
/** GET /store/dr/checkout/session/:id — restore a checkout session for the clean /es/checkout/ URL (contracts/store-api.ts
 *  GetSessionResponse). Auth: the token returned by create, as header x-dr-session-token (or ?token=). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const h = req.headers['x-dr-session-token']
  const token = (Array.isArray(h) ? h[0] : h) || (typeof (req.query as any)?.token === 'string' ? (req.query as any).token : undefined)
  await handle(res, () => getSessionState(req.scope, req.params.id, token))
}
