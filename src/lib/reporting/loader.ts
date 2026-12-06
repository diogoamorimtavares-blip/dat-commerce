import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import type { ReportingParams } from './params'
import { ReportingError } from './params'
import { sha256Email, type OrderFact, type RefundFact } from './rows'

/**
 * Read-only data access for the reporting API. SELECTs only, over the Medusa Postgres (order, payment, refund,
 * dr_subscription, dr_event_log, dr_funnel_version). DR orders = orders whose metadata carries the `dr` snapshot.
 * Money in Medusa tables is stored in major units (numeric); converted to EUR minor units here.
 */
const pg = (c: any): any => c.resolve(ContainerRegistrationKeys.PG_CONNECTION)
const minor = (v: any) => Math.round(Number(v ?? 0) * 100)
const CHUNK = 500
const MAX_AGG_ORDERS = 200_000
const chunks = <T>(a: T[], n = CHUNK) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

/** Test exclusion over order.metadata (top-level flags + dr snapshot). */
export const NOT_TEST_SQL = `not (coalesce(o.metadata->>'test','false') = 'true' or coalesce(o.metadata->>'controlled_test','false') = 'true' or coalesce(o.metadata->'dr'->>'test','false') = 'true' or coalesce(o.metadata->'dr'->>'controlled_test','false') = 'true')`

function drOrders(c: any, p: ReportingParams, opts: { range?: boolean; markets?: boolean } = {}) {
  const k = pg(c)
  const q = k({ o: 'order' }).whereNull('o.deleted_at').whereRaw(`o.metadata->'dr' is not null`).whereRaw(`coalesce(o.is_draft_order, false) = false`)
  if (opts.range !== false) q.where(`o.${p.date_field}`, '>=', p.start).andWhere(`o.${p.date_field}`, '<', p.end)
  if (p.brands) q.whereIn(k.raw(`coalesce(o.metadata->'dr'->>'brand', 'ritora')`), p.brands)
  if (p.markets && opts.markets !== false) q.whereIn(k.raw(`o.metadata->'dr'->>'market'`), p.markets)
  if (!p.include_test) q.whereRaw(NOT_TEST_SQL)
  return q
}

/** One page of DR order ids (keyset on (created_at|updated_at, id), or offset with ?page). */
export async function pageOrderIds(c: any, p: ReportingParams): Promise<{ ids: string[]; next: { t: string; id: string } | { o: number } | null }> {
  const col = `o.${p.date_field}`
  const q = drOrders(c, p).select('o.id', `${col} as t`).orderBy([{ column: col, order: 'asc' }, { column: 'o.id', order: 'asc' }]).limit(p.limit + 1)
  if (p.page) q.offset((p.page - 1) * p.limit)
  else if (p.cursor && 't' in p.cursor) { const cur = p.cursor; q.whereRaw(`(${col}, o.id) > (?, ?)`, [new Date(cur.t), cur.id]) }
  else if (p.cursor) throw new ReportingError('invalid_cursor', 'cursor does not belong to this endpoint')
  const rows = await q
  const more = rows.length > p.limit
  const pageRows = rows.slice(0, p.limit)
  const last = pageRows[pageRows.length - 1]
  const next = !more ? null : p.page ? { o: p.page * p.limit } : { t: new Date(last.t).toISOString(), id: last.id }
  return { ids: pageRows.map((r: any) => r.id), next }
}

export async function orderIdsInRange(c: any, p: ReportingParams, opts: { range?: boolean; markets?: boolean } = {}): Promise<string[]> {
  const rows = await drOrders(c, p, opts).select('o.id').orderBy([{ column: 'o.created_at', order: 'asc' }, { column: 'o.id', order: 'asc' }]).limit(MAX_AGG_ORDERS + 1)
  if (rows.length > MAX_AGG_ORDERS) throw new ReportingError('result_too_large', `more than ${MAX_AGG_ORDERS} orders; narrow the date range or filter by brand/market`, 413)
  return rows.map((r: any) => r.id)
}

/** Full facts for the given order ids, returned in input order. */
export async function loadOrderFacts(c: any, ids: string[]): Promise<OrderFact[]> {
  if (!ids.length) return []
  const k = pg(c)
  const query = c.resolve(ContainerRegistrationKeys.QUERY)
  const base = new Map<string, any>()
  const totals = new Map<string, any>()
  const pays = new Map<string, any[]>()
  const refs = new Map<string, RefundFact[]>()
  const fees = new Map<string, number | null>()
  const promos = new Map<string, string[]>()
  for (const part of chunks(ids)) {
    // promotion codes linked to the order (coupons stream; absent table / no rows → no codes)
    const crows = await k({ op: 'order_promotion' }).join({ pr: 'promotion' }, 'pr.id', 'op.promotion_id').select('op.order_id', 'pr.code')
      .whereIn('op.order_id', part).whereNull('op.deleted_at').catch(() => [] as any[])
    for (const r of crows) if (r.code) promos.set(r.order_id, [...(promos.get(r.order_id) ?? []), r.code])
    for (const r of await k({ o: 'order' }).select('o.id', 'o.display_id', 'o.created_at', 'o.updated_at', 'o.email', 'o.customer_id', 'o.metadata', 'o.status').whereIn('o.id', part)) base.set(r.id, r)
    const { data } = await query.graph({ entity: 'order', fields: ['id', 'total', 'discount_total', 'shipping_total', 'tax_total', 'items.variant_sku', 'items.quantity', 'items.unit_price', 'items.metadata'], filters: { id: part } })
    for (const o of data) totals.set(o.id, o)
    const prows = await k({ opc: 'order_payment_collection' }).join({ p: 'payment' }, 'p.payment_collection_id', 'opc.payment_collection_id')
      .select('opc.order_id', 'p.provider_id', 'p.amount', 'p.captured_at', 'p.canceled_at').whereIn('opc.order_id', part).whereNull('opc.deleted_at').whereNull('p.deleted_at')
    for (const r of prows) pays.set(r.order_id, [...(pays.get(r.order_id) ?? []), { provider_id: r.provider_id, amount_minor: minor(r.amount), captured: !!r.captured_at, canceled: !!r.canceled_at }])
    const rrows = await k({ r: 'refund' }).join({ p: 'payment' }, 'p.id', 'r.payment_id').join({ opc: 'order_payment_collection' }, 'opc.payment_collection_id', 'p.payment_collection_id')
      .leftJoin({ rr: 'refund_reason' }, 'rr.id', 'r.refund_reason_id')
      .select('opc.order_id', 'r.id', 'r.amount', 'r.created_at', 'r.note', 'rr.code', 'rr.label').whereIn('opc.order_id', part).whereNull('r.deleted_at').whereNull('opc.deleted_at')
    for (const r of rrows) refs.set(r.order_id, [...(refs.get(r.order_id) ?? []), { id: r.id, amount_minor: minor(r.amount), created_at: new Date(r.created_at), reason: r.code ?? r.label ?? null, note: r.note ?? null, source: 'payment' }])
    // Payments ledger (dr_payment_ledger, payments stream) when deployed: actual provider fees per charge, and refunds of
    // off-session charges (renewals / upsells have no Medusa payment). A ledger refund that mirrors a Medusa refund
    // (medusa_refund_id) is skipped, so each refund is counted once.
    if (await hasLedger(c)) {
      const lrows = await k('dr_payment_ledger').select('order_id', 'kind', 'ref_key', 'amount_minor', 'fee_minor', 'occurred_at', 'reason', 'medusa_refund_id').whereIn('order_id', part).whereNull('deleted_at')
      for (const l of lrows) {
        if (l.kind === 'charge') { const cur = fees.get(l.order_id); fees.set(l.order_id, cur === null || l.fee_minor === null || l.fee_minor === undefined ? null : (cur ?? 0) + Number(l.fee_minor)) }
        else if (l.kind === 'refund') {
          const have = refs.get(l.order_id) ?? []
          if (l.medusa_refund_id && have.some(r => r.id === l.medusa_refund_id)) continue
          if (have.some(r => r.id === `ledger:${l.ref_key}`)) continue
          refs.set(l.order_id, [...have, { id: `ledger:${l.ref_key}`, amount_minor: Number(l.amount_minor), created_at: new Date(l.occurred_at), reason: l.reason ?? null, note: null, source: 'ledger' }])
        }
      }
    }
    // Last resort: refunds recorded only as 'Order Refunded' lifecycle events count ONLY for orders with no payment-module
    // or ledger refund (never both — no double counting).
    const erows = await k('dr_event_log').select('event_id', 'order_id', 'value_minor', 'occurred_at', 'payload').where('name', 'Order Refunded').whereIn('order_id', part).whereNull('deleted_at')
    for (const e of erows) {
      if ((refs.get(e.order_id) ?? []).some(r => r.source !== 'event')) continue
      refs.set(e.order_id, [...(refs.get(e.order_id) ?? []), { id: `evt:${e.event_id}`, amount_minor: Number(e.value_minor ?? 0), created_at: new Date(e.occurred_at), reason: e.payload?.cancel_reason ?? e.payload?.reason ?? null, note: null, source: 'event' }])
    }
  }
  const variants = await funnelVariants(c)
  const out: OrderFact[] = []
  for (const id of ids) {
    const b = base.get(id); if (!b) continue
    const t = totals.get(id) ?? {}
    const meta = b.metadata?.dr ?? {}
    out.push({
      id, display_id: b.display_id ?? null, created_at: new Date(b.created_at), updated_at: b.updated_at ? new Date(b.updated_at) : null, email: b.email ?? null, customer_id: b.customer_id ?? null, status: b.status ?? null,
      meta, top: b.metadata ?? {},
      items: (t.items ?? []).map((i: any) => ({ sku: i.variant_sku ?? i.metadata?.sku ?? 'unknown', qty: Number(i.quantity ?? 0), bump: i.metadata?.bump ?? i.metadata?.addon_id ?? null, unit_minor: minor(i.unit_price) })),
      total_minor: minor(t.total), discount_minor: minor(t.discount_total), shipping_minor: minor(t.shipping_total), tax_minor: minor(t.tax_total),
      payments: pays.get(id) ?? [], refunds: (refs.get(id) ?? []).sort((a, z) => +a.created_at - +z.created_at),
      actual_fee_minor: fees.has(id) ? fees.get(id)! : null,
      promotion_codes: promos.get(id) ?? [],
      checkout_variant: meta.funnel_id ? variants.get(`${meta.funnel_id}@${meta.funnel_version}`) ?? variants.get(meta.funnel_id) ?? null : null,
    })
  }
  return out
}

let ledgerKnown: boolean | null = null
/** True once the payments stream's dr_payment_ledger table exists (checked once per process, re-checked while absent). */
export async function hasLedger(c: any): Promise<boolean> {
  if (ledgerKnown) return true
  const r = await pg(c).raw(`select to_regclass('public.dr_payment_ledger') is not null as ok`).catch(() => null)
  ledgerKnown = !!r?.rows?.[0]?.ok
  return ledgerKnown
}

/** funnel_id@version → checkout_variant, plus funnel_id → latest variant. */
export async function funnelVariants(c: any): Promise<Map<string, string>> {
  const rows = await pg(c)('dr_funnel_version').select('funnel_id', 'version', 'data').whereNull('deleted_at').orderBy('version', 'asc').catch(() => [])
  const m = new Map<string, string>()
  for (const r of rows) { const v = r.data?.checkout_variant; if (v) { m.set(`${r.funnel_id}@${r.version}`, v); m.set(r.funnel_id, v) } }
  return m
}
export async function funnelPostPurchaseLists(c: any): Promise<Map<string, string[]>> {
  const rows = await pg(c)('dr_funnel_version').select('funnel_id', 'version', 'data').whereNull('deleted_at').orderBy('version', 'asc').catch(() => [])
  const m = new Map<string, string[]>()
  for (const r of rows) { const v = r.data?.post_purchase_offer_ids ?? []; m.set(`${r.funnel_id}@${r.version}`, v); m.set(r.funnel_id, v) }
  return m
}

const CKEY = `coalesce(o.customer_id, 'email:' || encode(sha256(convert_to(lower(trim(o.email)), 'UTF8')), 'hex'))`

/** Acquisition (non-renewal, non-upsell) order ids that are the FIRST of their (brand, customer) — over all time. */
export async function firstOrderIds(c: any, facts: OrderFact[], p: ReportingParams): Promise<Set<string>> {
  const keys = [...new Set(facts.map(f => f.customer_id || (f.email ? `email:${sha256Email(f.email)}` : null)).filter(Boolean) as string[])]
  const out = new Set<string>()
  const k = pg(c)
  for (const part of chunks(keys)) {
    const q = k({ o: 'order' }).whereNull('o.deleted_at').whereRaw(`o.metadata->'dr' is not null`)
      .whereRaw(`coalesce(o.metadata->'dr'->>'is_renewal','false') <> 'true'`).whereRaw(`coalesce(o.metadata->'dr'->>'post_purchase','false') <> 'true'`).whereRaw(`o.metadata->'dr'->>'parent_order_id' is null`)
      .whereIn(k.raw(CKEY), part)
    if (!p.include_test) q.whereRaw(NOT_TEST_SQL)
    const rows = await k.select('id').from(q.clone().select(k.raw(`distinct on (coalesce(o.metadata->'dr'->>'brand','ritora'), ${CKEY}) o.id`)).orderByRaw(`coalesce(o.metadata->'dr'->>'brand','ritora'), ${CKEY}, o.created_at asc, o.id asc`).as('f'))
    for (const r of rows) out.add(r.id)
  }
  return out
}

/** All DR order ids of the given customers (all time) — for LTV. */
export async function orderIdsForCustomers(c: any, keys: string[], p: ReportingParams): Promise<string[]> {
  const k = pg(c); const out: string[] = []
  for (const part of chunks(keys)) {
    const q = k({ o: 'order' }).select('o.id').whereNull('o.deleted_at').whereRaw(`o.metadata->'dr' is not null`).whereIn(k.raw(CKEY), part)
    if (!p.include_test) q.whereRaw(NOT_TEST_SQL)
    for (const r of await q) out.push(r.id)
  }
  return out
}

export async function orderIdsForSubscriptions(c: any, subIds: string[], p: ReportingParams): Promise<string[]> {
  const k = pg(c); const out: string[] = []
  for (const part of chunks(subIds)) {
    const q = k({ o: 'order' }).select('o.id').whereNull('o.deleted_at').whereIn(k.raw(`o.metadata->'dr'->>'subscription_id'`), part)
    if (!p.include_test) q.whereRaw(NOT_TEST_SQL)
    for (const r of await q) out.push(r.id)
  }
  return out
}

export async function orderIdsForParents(c: any, parentIds: string[]): Promise<string[]> {
  const k = pg(c); const out: string[] = []
  for (const part of chunks(parentIds)) for (const r of await k({ o: 'order' }).select('o.id').whereNull('o.deleted_at').whereIn(k.raw(`o.metadata->'dr'->>'parent_order_id'`), part)) out.push(r.id)
  return out
}

/** Refunds created in range (payment-module refunds + event refunds), with their order id. Filters apply to the order. */
export async function refundOrderIdsInRange(c: any, p: ReportingParams): Promise<string[]> {
  const base = drOrders(c, p, { range: false })
  const a = await base.clone().join({ opc: 'order_payment_collection' }, 'opc.order_id', 'o.id').join({ pm: 'payment' }, 'pm.payment_collection_id', 'opc.payment_collection_id')
    .join({ r: 'refund' }, 'r.payment_id', 'pm.id').whereNull('r.deleted_at').where('r.created_at', '>=', p.start).andWhere('r.created_at', '<', p.end).distinct('o.id')
  const b = await base.clone().join({ e: 'dr_event_log' }, 'e.order_id', 'o.id').where('e.name', 'Order Refunded').whereNull('e.deleted_at')
    .where('e.occurred_at', '>=', p.start).andWhere('e.occurred_at', '<', p.end).distinct('o.id')
  const l = (await hasLedger(c)) ? await base.clone().join({ l: 'dr_payment_ledger' }, 'l.order_id', 'o.id').where('l.kind', 'refund').whereNull('l.deleted_at')
    .where('l.occurred_at', '>=', p.start).andWhere('l.occurred_at', '<', p.end).distinct('o.id') : []
  return [...new Set([...a, ...b, ...l].map((r: any) => r.id))]
}

export async function listSubscriptions(c: any, p: ReportingParams, opts: { range?: boolean; ids?: string[]; customerKeys?: string[] } = {}) {
  const k = pg(c)
  const q = k({ s: 'dr_subscription' }).select('s.*').whereNull('s.deleted_at')
  if (opts.range !== false) q.where(`s.${p.date_field}`, '>=', p.start).andWhere(`s.${p.date_field}`, '<', p.end)
  if (p.brands) q.whereIn('s.brand', p.brands)
  if (p.markets && opts.range !== false) q.whereIn('s.market', p.markets)
  if (!p.include_test) q.where('s.test', false).andWhere('s.controlled_test', false)
  if (opts.ids) q.whereIn('s.id', opts.ids)
  if (opts.customerKeys) q.where(qq => { qq.whereIn('s.customer_id', opts.customerKeys!.filter(x => !x.startsWith('email:'))).orWhereIn(k.raw(`'email:' || encode(sha256(convert_to(lower(trim(s.email)), 'UTF8')), 'hex')`), opts.customerKeys!.filter(x => x.startsWith('email:'))) })
  q.orderBy([{ column: `s.${p.date_field}`, order: 'asc' }, { column: 's.id', order: 'asc' }]).limit(MAX_AGG_ORDERS)
  return q
}

export async function listEvents(c: any, p: ReportingParams, names: string[], opts: { range?: boolean; orderIds?: string[]; subscriptionIds?: string[] } = {}) {
  const k = pg(c)
  const q = k({ e: 'dr_event_log' }).select('e.*').whereNull('e.deleted_at').whereIn('e.name', names)
  if (opts.range !== false) q.where('e.occurred_at', '>=', p.start).andWhere('e.occurred_at', '<', p.end)
  if (p.brands) q.whereIn('e.brand', p.brands)
  if (p.markets) q.whereIn('e.market', p.markets)
  if (!p.include_test) q.whereRaw(`not (coalesce(e.payload->>'test','false') = 'true' or coalesce(e.payload->>'controlled_test','false') = 'true')`)
  if (opts.orderIds) q.whereIn('e.order_id', opts.orderIds)
  if (opts.subscriptionIds) q.whereIn('e.subscription_id', opts.subscriptionIds)
  return q.orderBy([{ column: 'e.occurred_at', order: 'asc' }, { column: 'e.id', order: 'asc' }]).limit(MAX_AGG_ORDERS)
}

/**
 * Checkout sessions (DR carts) started in range, with what each one reached. Filters: brand / market / test on the cart's
 * dr metadata. Step events are the warehouse-only funnel events written by src/lib/funnel-events.ts.
 */
export async function listCheckoutSessions(c: any, p: ReportingParams): Promise<import('./funnel').CheckoutSessionFact[]> {
  const k = pg(c)
  const q = k({ c: 'cart' }).leftJoin({ a: 'cart_address' }, 'a.id', 'c.shipping_address_id')
    .select('c.id', 'c.created_at', 'c.email', 'c.metadata', 'a.address_1')
    .whereNull('c.deleted_at').whereRaw(`c.metadata->'dr' is not null`)
    .where('c.created_at', '>=', p.start).andWhere('c.created_at', '<', p.end)
  if (p.brands) q.whereIn(k.raw(`coalesce(c.metadata->'dr'->>'brand', 'ritora')`), p.brands)
  if (p.markets) q.whereIn(k.raw(`c.metadata->'dr'->>'market'`), p.markets)
  if (!p.include_test) q.whereRaw(`not (coalesce(c.metadata->'dr'->>'test','false') = 'true' or coalesce(c.metadata->'dr'->>'controlled_test','false') = 'true')`)
  const carts = await q.orderBy([{ column: 'c.created_at', order: 'asc' }, { column: 'c.id', order: 'asc' }]).limit(MAX_AGG_ORDERS + 1)
  if (carts.length > MAX_AGG_ORDERS) throw new ReportingError('result_too_large', `more than ${MAX_AGG_ORDERS} checkout sessions; narrow the date range or filter by brand/market`, 413)
  const ids = carts.map((r: any) => r.id)
  const orderOf = new Map<string, string>(), paid = new Set<string>(), steps = new Map<string, string[]>(), submits = new Map<string, number>()
  for (const part of chunks(ids)) {
    for (const r of await k({ oc: 'order_cart' }).join({ o: 'order' }, 'o.id', 'oc.order_id').select('oc.cart_id', 'oc.order_id')
      .whereIn('oc.cart_id', part).whereNull('oc.deleted_at').whereNull('o.deleted_at')) orderOf.set(r.cart_id, r.order_id)
    for (const r of await k('cart_payment_collection').select('cart_id').whereIn('cart_id', part).whereNull('deleted_at')) paid.add(r.cart_id)
    const evs = await k('dr_event_log').select('name', 'payload').whereNull('deleted_at')
      .whereIn('name', ['Checkout Shipping Submitted', 'Checkout Payment Info', 'Checkout Submitted'])
      .where('occurred_at', '>=', p.start).whereIn(k.raw(`payload->>'cart_id'`), part)
    for (const e of evs) {
      const cid = e.payload?.cart_id; if (!cid) continue
      steps.set(cid, [...(steps.get(cid) ?? []), e.name])
      if (e.name === 'Checkout Submitted') submits.set(cid, (submits.get(cid) ?? 0) + 1)
    }
  }
  const variants = await funnelVariants(c)
  return carts.map((r: any) => {
    const dr = r.metadata?.dr ?? {}
    return {
      cart_id: r.id, created_at: new Date(r.created_at), meta: dr, has_email: !!r.email, has_shipping_address: !!r.address_1,
      has_payment: paid.has(r.id) || !!dr.payment_provider, order_id: orderOf.get(r.id) ?? dr.order_id ?? null,
      step_events: steps.get(r.id) ?? [], submit_attempts: submits.get(r.id) ?? 0,
      funnel_checkout_variant: dr.funnel_id ? variants.get(`${dr.funnel_id}@${dr.funnel_version}`) ?? variants.get(dr.funnel_id) ?? null : null,
    }
  })
}
