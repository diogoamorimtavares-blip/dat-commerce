import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { rejectRequest } from '../../../../../../lib/subscription-requests'
import { handle } from '../../../../../store/dr/_util'

/** POST /admin/dr/subscription-requests/:id/reject { notes?, customer_note? } (admin auth). A rejected cancel restores the previous status. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const b: any = req.body ?? {}
  const actor = (req as any).auth_context?.actor_id
  await handle(res, async () => rejectRequest(req.scope, req.params.id, {
    notes: b.notes ? String(b.notes).slice(0, 2000) : undefined, customer_note: b.customer_note ? String(b.customer_note).slice(0, 500) : undefined, actor,
  }))
}
