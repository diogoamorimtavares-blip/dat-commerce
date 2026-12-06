import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOwned } from '../../../../lib/subscriptions'
import { createRequest, listRequestsForCustomer } from '../../../../lib/subscription-requests'
import { DrError } from '../../../../lib/offers'
import { bffCustomer, handle } from '../_util'

/** GET /store/dr/subscription-requests — the signed-in customer's own requests (BFF auth, same as /store/dr/subscriptions). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => ({ requests: await listRequestsForCustomer(req.scope, bffCustomer(req)) }))
}

/** POST /store/dr/subscription-requests — submit a management request for review (a cancel request stops charges at once). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => {
    const who = bffCustomer(req)
    const b: any = req.body ?? {}
    if (!b.subscription_id || typeof b.subscription_id !== 'string') throw new DrError('subscription_required', 'subscription_id required', 400)
    const sub = await getOwned(req.scope, b.subscription_id, who)
    return createRequest(req.scope, sub, {
      subscription_id: sub.id, type: b.type, payload: b.payload && typeof b.payload === 'object' ? b.payload : {},
      reason: b.reason ?? null, alternative: b.alternative ?? null, comment: typeof b.comment === 'string' ? b.comment : null,
    }, String(req.headers['idempotency-key'] ?? b.idempotency_key ?? ''))
  }, 201)
}
