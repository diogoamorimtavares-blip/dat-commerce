import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { completeRenewalFromIntent, getOwned } from '../../../../../../../lib/subscriptions'
import { DrError } from '../../../../../../../lib/offers'
import { bffCustomer, handle } from '../../../../_util'
/** POST — after the browser confirmed the intent: creates the renewal order (idempotent; the webhook may have done it already). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => {
    const sub = await getOwned(req.scope, req.params.id, bffCustomer(req))
    if (!sub.payment_action?.intent_id) {
      if (sub.status === 'active') return { status: 'completed', subscription_id: sub.id } // already recovered (webhook first)
      throw new DrError('no_payment_action', 'no payment awaiting authentication', 404)
    }
    const r = await completeRenewalFromIntent(req.scope, sub.id, sub.payment_action.intent_id)
    return { ...r, subscription_id: sub.id }
  })
}
