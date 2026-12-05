/**
 * Warehouse-only checkout funnel steps, written straight into dr_event_log (the lifecycle event table) — NOT emitted on the
 * `dr.lifecycle` bus, so they never reach Klaviyo, Meta CAPI or fulfilment. Read by GET /reporting/v1/funnel_daily.
 * Idempotent on (event_id, name); a failure never breaks checkout.
 */
export type FunnelStep = 'Checkout Shipping Submitted' | 'Checkout Payment Info' | 'Checkout Submitted'

export function funnelStepRecord(step: FunnelStep, cartId: string, dr: Record<string, any>, suffix: string, extra: Record<string, any> = {}, at = new Date()) {
  const event_id = `${dr?.purchase_event_id ?? cartId}:${suffix}`
  return {
    event_id, name: step, brand: dr?.brand ?? 'ritora', market: dr?.market ?? null, order_id: null, subscription_id: null,
    attribution_id: dr?.attribution?.attribution_id ?? null, value_minor: null, occurred_at: at,
    payload: {
      event_id, name: step, occurred_at: at.toISOString(), cart_id: cartId, market: dr?.market ?? null,
      funnel_id: dr?.funnel_id ?? null, funnel_version: dr?.funnel_version ?? null, checkout_version: dr?.experiment?.checkout_version ?? null,
      offer: dr?.offer_id ? { offer_id: dr.offer_id, version: dr.offer_version, tier_id: dr.tier_id, purchase: dr.purchase } : null,
      bumps: dr?.bumps ?? [], ...(dr?.express ? { express: true } : {}),
      ...(dr?.test ? { test: true } : {}), ...(dr?.controlled_test ? { controlled_test: true } : {}), ...extra,
    },
  }
}

export async function recordFunnelStep(container: any, step: FunnelStep, cartId: string, dr: Record<string, any>, suffix: string, extra: Record<string, any> = {}): Promise<void> {
  try {
    const svc: any = container.resolve('dr_event')
    const rec = funnelStepRecord(step, cartId, dr, suffix, extra)
    const [dup] = await svc.listDrEventLogs({ event_id: rec.event_id, name: rec.name })
    if (dup) return
    await svc.createDrEventLogs(rec)
  } catch (e: any) {
    if (!/unique|duplicate/i.test(e?.message ?? '')) console.error('[funnel-event]', step, cartId, e?.message)
  }
}
