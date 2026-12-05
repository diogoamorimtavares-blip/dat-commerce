import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { findLedger, summarizeLedger } from '../../../../../../lib/payments/ledger'
import { handle } from '../../../../../store/dr/_util'
/** GET /admin/dr/orders/:id/payments — the order's ledger (charges, refunds, disputes) and what is still refundable. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => {
    const rows = await findLedger(req.scope, { order_id: req.params.id })
    const s = summarizeLedger(rows)
    return {
      ledger: rows.map((r: any) => ({ kind: r.kind, provider: r.provider, amount_minor: r.amount_minor, fee_minor: r.fee_minor, net_minor: r.net_minor, provider_payment_id: r.provider_payment_id,
        provider_charge_id: r.provider_charge_id, provider_refund_id: r.provider_refund_id, payout_id: r.payout_id, status: r.status, occurred_at: new Date(r.occurred_at).toISOString() })),
      refundable_minor: s.refundable_minor, refunded_minor: s.refunds_minor, fees_minor: s.fees_minor, net_minor: s.net_minor,
    }
  })
}
