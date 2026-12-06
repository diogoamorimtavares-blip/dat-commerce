import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listOffers } from '../../../../lib/checkout'
import { saveOfferVersion } from '../../../../lib/funnels'
import { handle } from '../../../store/dr/_util'
// Admin only. GET → current version of each offer; POST → stores the NEXT version (validated: cadence/supply, one default tier, bump/upsell ids exist).
export async function GET(req: MedusaRequest, res: MedusaResponse) { await handle(res, async () => ({ offers: await listOffers(req.scope, undefined, { includePostPurchase: true }) })) }
export async function POST(req: MedusaRequest, res: MedusaResponse) { await handle(res, async () => ({ offer: await saveOfferVersion(req.scope, req.body as any) }), 201) }
