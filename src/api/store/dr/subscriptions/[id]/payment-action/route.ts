import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { getOwned, paymentActionFor } from '../../../../../../lib/subscriptions'
import { bffCustomer, handle } from '../../../_util'
/** GET — the renewal intent awaiting customer authentication (SCA): client_secret for stripe.confirmCardPayment. BFF only. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => paymentActionFor(await getOwned(req.scope, req.params.id, bffCustomer(req))))
}
