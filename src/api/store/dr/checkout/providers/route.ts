import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { enabledProviders } from '../../../../../lib/entities'
export async function GET(_req: MedusaRequest, res: MedusaResponse) { res.json({ providers: enabledProviders() }) }
