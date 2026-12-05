import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listFunnels, saveFunnelVersion } from '../../../../lib/funnels'
import { handle } from '../../../store/dr/_util'
// Admin session / secret API key only (Medusa protects /admin/*). GET → current version of each funnel; POST → stores the NEXT version.
export async function GET(req: MedusaRequest, res: MedusaResponse) { await handle(res, async () => ({ funnels: await listFunnels(req.scope) })) }
export async function POST(req: MedusaRequest, res: MedusaResponse) { await handle(res, async () => ({ funnel: await saveFunnelVersion(req.scope, req.body as any) }), 201) }
