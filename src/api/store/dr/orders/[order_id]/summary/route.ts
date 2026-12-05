import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { orderSummary } from '../../../../../../lib/order-summary'
import { handle, requireBffSecretIfConfigured } from '../../../_util'
// GET /store/dr/orders/:order_id/summary — :order_id is order_… or the checkout session token cart_… (contracts/store-api.ts OrderSummary).
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'no-store')
  await handle(res, async () => { requireBffSecretIfConfigured(req); return { summary: await orderSummary(req.scope, req.params.order_id) } })
}
