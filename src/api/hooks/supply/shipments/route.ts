import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { emitLifecycle } from '../../../../lib/events'
import { applyShipmentNotice, shipmentProblems, trackingOf } from '../../../../lib/fulfilment/shipments'
import { verify } from '../../../../lib/fulfilment/signature'

/**
 * DAT Supply → Medusa: a parcel left / was delivered / was cancelled. HMAC-signed (SUPPLY_CALLBACK_SECRET, same scheme as
 * the ingest). Writes order.metadata.fulfilment.shipments and emits 'Order Fulfilled' once (Klaviyo shipping flow, analytics).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const raw = (req as any).rawBody ? String((req as any).rawBody) : JSON.stringify(req.body ?? {})
  if (!verify(process.env.SUPPLY_CALLBACK_SECRET, req.get('x-dat-timestamp'), raw, req.get('x-dat-signature'))) {
    return res.status(401).json({ error: 'bad signature' })
  }
  const n: any = req.body
  const problems = shipmentProblems(n)
  if (problems.length) return res.status(422).json({ error: problems.join('; ') })
  const orderId = n.external_id.slice('medusa:'.length)
  const q = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await q.graph({ entity: 'order', fields: ['id', 'email', 'customer_id', 'total', 'metadata'], filters: { id: orderId } })
  const o = data[0]
  if (!o) return res.status(404).json({ error: 'unknown order' })
  const r = applyShipmentNotice(o.metadata, n)
  if (r.changed) await req.scope.resolve(Modules.ORDER).updateOrders(orderId, { metadata: r.metadata })
  if (r.newlyShipped) {
    const d: any = (o.metadata as any)?.dr ?? {}
    await emitLifecycle(req.scope, {
      event_id: `fulfilled:${orderId}:${n.shipment_id}`, name: 'Order Fulfilled', market: d.market ?? 'es', locale: d.locale ?? 'es-ES',
      customer: { id: o.customer_id ?? '', email: o.email, marketing_consent: !!d.marketing_consent }, order_id: orderId,
      ...(d.subscription_id ? { subscription_id: d.subscription_id } : {}), ...(trackingOf(n) ? { tracking: trackingOf(n) } : {}),
      ...(d.test ? { test: true } : {}), ...(d.controlled_test ? { controlled_test: true } : {}),
    } as any)
  }
  return res.status(200).json({ ok: true, changed: r.changed, status: r.metadata.fulfilment?.status ?? null })
}
