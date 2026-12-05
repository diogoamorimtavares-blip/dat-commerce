import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { acceptPostPurchase } from '../../../../../../lib/post-purchase'
import { handle, requireBffSecret } from '../../../_util'
// POST /store/dr/post-purchase/:order_id/accept — charges the order's SAVED payment method off-session.
// Server-to-server only: x-dr-bff-secret must match DR_BFF_SECRET (fails closed), AND the call must be bound to the
// buyer: body.session_token = the checkout session token (cart_…) the order was completed from (only the buyer's
// browser received it), or BFF-verified x-dr-customer-id / x-dr-customer-email matching the order (account flow).
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'no-store')
  await handle(res, () => {
    requireBffSecret(req)
    // Customer identity headers are trusted only after the secret check above.
    const customer = { id: String(req.headers['x-dr-customer-id'] ?? '') || undefined, email: String(req.headers['x-dr-customer-email'] ?? '').toLowerCase() || undefined }
    return acceptPostPurchase(req.scope, req.params.order_id, req.body as any, { session_token: (req.body as any)?.session_token, customer })
  })
}
