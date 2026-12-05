import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { discoveryDoc } from '../../../lib/reporting/discovery'
/** GET /reporting/v1 — unauthenticated discovery document (no data). Base URL: https://medusa.datops.dev/reporting/v1. */
export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.json(discoveryDoc() as any)
}
