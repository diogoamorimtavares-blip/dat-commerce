import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { enabledProviders } from '../../../../../lib/entities'
import { getFunnel, routingOf } from '../../../../../lib/funnels'
import { fromRequest } from '../../../../../lib/test-mode'
import { handle } from '../../_util'
/** ?funnel_id=&market= (optional): the funnel's payment routing (market override > funnel > env). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => {
    const fid = req.query.funnel_id as string | undefined
    const kind = fromRequest(req) // manual_test only listed with a valid x-dr-test-token in production
    return { providers: enabledProviders(fid ? routingOf(await getFunnel(req.scope, fid), req.query.market as string | undefined) : undefined, kind) }
  })
}
