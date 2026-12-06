import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { applyRequest } from '../../../../../../lib/subscription-requests'
import { handle } from '../../../../../store/dr/_util'

/** POST /admin/dr/subscription-requests/:id/apply { notes?, customer_note?, confirm_manual? } — applies the change (admin auth). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const b: any = req.body ?? {}
  const actor = (req as any).auth_context?.actor_id
  await handle(res, async () => applyRequest(req.scope, req.params.id, {
    notes: b.notes ? String(b.notes).slice(0, 2000) : undefined, customer_note: b.customer_note ? String(b.customer_note).slice(0, 500) : undefined,
    confirm_manual: b.confirm_manual === true, actor,
  }))
}
