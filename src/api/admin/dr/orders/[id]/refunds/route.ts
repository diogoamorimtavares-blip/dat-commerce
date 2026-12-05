import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { refundOrder } from '../../../../../../lib/payments/refunds'
import { handle } from '../../../../../store/dr/_util'
/** POST /admin/dr/orders/:id/refunds { amount_minor?, reason?, idempotency_key? } — full (default) or partial refund of any DR order. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const b: any = req.body ?? {}
  const actor = (req as any).auth_context?.actor_id
  await handle(res, async () => refundOrder(req.scope, req.params.id, {
    amount_minor: b.amount_minor === undefined ? undefined : Number(b.amount_minor), reason: b.reason ? String(b.reason).slice(0, 200) : undefined,
    idempotency_key: b.idempotency_key ?? (req.headers['idempotency-key'] as string | undefined), actor,
  }), 201)
}
