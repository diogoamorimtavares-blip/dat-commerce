import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { funnelPublic } from '../../../../../lib/funnels'
import { handle } from '../../_util'
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => ({ funnel: await funnelPublic(req.scope, req.params.funnel_id, req.query.market as string | undefined) }))
}
