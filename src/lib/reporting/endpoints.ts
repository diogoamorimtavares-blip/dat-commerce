import { ensureCostConfig, estimateItems, provenanceOf, type CostConfigRecord } from './costs'
import type { ReportingCtx, ReportingResult } from './http'
import {
  firstOrderIds, funnelPostPurchaseLists, listCheckoutSessions, listEvents, listSubscriptions, loadOrderFacts, orderIdsForCustomers, orderIdsForParents,
  orderIdsForSubscriptions, orderIdsInRange, pageOrderIds, refundOrderIdsInRange,
} from './loader'
import { pageRows, ReportingError } from './params'
import { bumpValueOf, funnelDailyRows, type UpsellOutcome } from './funnel'
import {
  brandOf, costRow, customerKey, customerRows, dailySummaryRows, day, dec, grossOf, iso, isPostPurchase, isRenewal, month, orderRow,
  refundRows, refundedOf, sha256Email, touchOf, upsellRow, checkoutVariantOf, isTestOrder, discountCodeOf, type OrderFact,
} from './rows'

/** Endpoint handlers. Each returns flat rows (≤ 60 columns, Reportslayer's per-table limit) + the next cursor. */
async function costConfigs(c: any, brands: Iterable<string>): Promise<CostConfigRecord[]> {
  const out: CostConfigRecord[] = []
  for (const b of new Set(brands)) out.push(...(await ensureCostConfig(c, b)))
  return out
}
const brandsOf = (facts: OrderFact[], p: { brands: string[] | null }) => [...(p.brands ?? []), ...facts.map(brandOf)]

export async function ordersEndpoint({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> {
  const { ids, next } = await pageOrderIds(c, p)
  const facts = await loadOrderFacts(c, ids)
  const firsts = await firstOrderIds(c, facts, p)
  return { rows: facts.map(f => orderRow(f, { pii: p.pii, firstOrderIds: firsts })), next }
}

export async function costsEndpoint({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> {
  const { ids, next } = await pageOrderIds(c, p)
  const facts = await loadOrderFacts(c, ids)
  const cfgs = await costConfigs(c, brandsOf(facts, p).length ? brandsOf(facts, p) : ['ritora'])
  return { rows: facts.map(f => costRow(f, cfgs)), next, meta: { cost_configs: cfgs.map(configSummary), cost_note: 'Costs come from dr_cost_config (versioned, admin-editable). Every cost item carries provenance (confirmed | estimate); cost_estimate_items lists the estimated items that priced the row, cost_all_confirmed=true only when none did.' } }
}

export const configSummary = (c: CostConfigRecord) => ({ brand: c.brand, version: c.version, status: c.status, effective_from: iso(c.effective_from as any), placeholder: c.placeholder, source: c.source, estimate_items: estimateItems(c.data) })

/** The cost config itself, flattened: one row per (version, component, key). */
export async function costConfigEndpoint({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> {
  const cfgs = await costConfigs(c, p.brands ?? ['ritora'])
  const rows: Record<string, any>[] = []
  for (const cfg of cfgs) {
    const base = { brand: cfg.brand, version: cfg.version, status: cfg.status, effective_from: iso(cfg.effective_from as any), placeholder: cfg.placeholder, source: cfg.source }
    const d = cfg.data
    const item = (component: string, key: string, provKey: string, value_minor: number, pct: number | null) => {
      const pv = provenanceOf(d, component, provKey)
      rows.push({ ...base, component, key, value_minor, value: dec(value_minor), pct,
        item_status: pv.status, is_estimate: pv.status !== 'confirmed', item_basis: pv.basis ?? null, item_source: pv.source, item_as_of: pv.as_of || null, item_url: pv.url ?? null, item_note: pv.note ?? null })
    }
    for (const [k, v] of Object.entries(d.sku_cogs_minor)) item('cogs_per_unit', k, k, v, null)
    if (d.default_cogs_minor !== null && d.default_cogs_minor !== undefined) item('cogs_per_unit', '*default', '*default', d.default_cogs_minor, null)
    for (const [k, v] of Object.entries(d.packaging_minor_per_order)) item('packaging_per_order', k, k, v, null)
    for (const [k, v] of Object.entries(d.fulfilment_minor_per_order)) item('fulfilment_per_order', k, k, v, null)
    for (const [m, steps] of Object.entries(d.shipping_cost_minor)) for (const [u, v] of Object.entries(steps)) item('shipping_cost_by_units', `${m}:${u}+`, m, v, null)
    for (const [k, f] of Object.entries(d.payment_fees)) item('payment_fee', k, k, f.fixed_minor, f.pct)
  }
  const pg = pageRows(rows, p)
  return { rows: pg.rows, next: pg.next, total: pg.total, meta: { cost_configs: cfgs.map(configSummary) } }
}

export async function refundsEndpoint({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> {
  const facts = await loadOrderFacts(c, await refundOrderIdsInRange(c, p))
  const rows = facts.flatMap(refundRows).filter(r => new Date(r.refunded_at!) >= p.start && new Date(r.refunded_at!) < p.end)
    .sort((a, b) => a.refunded_at!.localeCompare(b.refunded_at!) || a.refund_id.localeCompare(b.refund_id))
  const pg = pageRows(rows, p)
  return { rows: pg.rows, next: pg.next, total: pg.total }
}

export async function dailySummaryEndpoint({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> {
  const facts = await loadOrderFacts(c, await orderIdsInRange(c, p))
  const refundFacts = await loadOrderFacts(c, await refundOrderIdsInRange(c, p))
  const refunds = refundFacts.flatMap(order => order.refunds.filter(r => r.created_at >= p.start && r.created_at < p.end).map(refund => ({ refund, order })))
  const firsts = await firstOrderIds(c, facts, p)
  const cfgs = await costConfigs(c, [...brandsOf(facts, p), ...refundFacts.map(brandOf)].length ? [...brandsOf(facts, p), ...refundFacts.map(brandOf)] : ['ritora'])
  const rows = dailySummaryRows(facts, refunds, cfgs, firsts)
  const pg = pageRows(rows, p)
  return { rows: pg.rows, next: pg.next, total: pg.total, meta: { cost_configs: cfgs.map(configSummary), attribution: 'orders on order date (UTC); refunds on refund date (UTC)' } }
}

export async function customersEndpoint({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> {
  // cohort = customers whose FIRST order falls in the range; LTV uses all of their orders up to now.
  const inRange = await loadOrderFacts(c, await orderIdsInRange(c, p, { markets: false }))
  const firsts = await firstOrderIds(c, inRange, p)
  const cohort = inRange.filter(f => firsts.has(f.id) && (!p.markets || p.markets.includes(f.meta?.market)))
  const keys = [...new Set(cohort.map(customerKey).filter(Boolean) as string[])]
  const all = await loadOrderFacts(c, await orderIdsForCustomers(c, keys, p))
  const subs = keys.length ? await listSubscriptions(c, p, { range: false, customerKeys: keys }) : []
  const cfgs = await costConfigs(c, all.length ? all.map(brandOf) : p.brands ?? ['ritora'])
  const cohortIds = new Set(cohort.map(f => f.id))
  const rows = customerRows(all, subs, cfgs, { pii: p.pii }).filter(r => cohortIds.has(r.first_order_id))
  const pg = pageRows(rows, p)
  return { rows: pg.rows, next: pg.next, total: pg.total, meta: { cohort: 'customers whose first order date is in [start_date, end_date]; ltv/contribution = all their orders to date (net of refunds)' } }
}

export async function subscriptionsEndpoint({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> {
  const subs = await listSubscriptions(c, p)
  const pg = pageRows(subs, p)
  const ids = pg.rows.map((s: any) => s.id)
  const facts = ids.length ? await loadOrderFacts(c, await orderIdsForSubscriptions(c, ids, p)) : []
  const bySub = new Map<string, OrderFact[]>()
  for (const f of facts) { const sid = f.meta?.subscription_id; if (sid) bySub.set(sid, [...(bySub.get(sid) ?? []), f]) }
  const pauses = ids.length ? await listEvents(c, p, ['Subscription Paused'], { range: false, subscriptionIds: ids }) : []
  const pausedAt = new Map<string, Date>()
  for (const e of pauses) pausedAt.set(e.subscription_id, new Date(e.occurred_at))
  const rows = pg.rows.map((s: any) => {
    const orders = bySub.get(s.id) ?? []
    const origin = orders.find(o => o.id === s.origin_order_id)
    const paid = orders.reduce((n, o) => n + grossOf(o), 0), refunded = orders.reduce((n, o) => n + refundedOf(o), 0)
    const t = touchOf(s.attribution)
    const items: { sku: string; qty: number }[] = Array.isArray(s.items) ? s.items : []
    return {
      subscription_id: s.id, brand: s.brand, market: s.market, customer_id: s.customer_id || (s.email ? `email:${sha256Email(s.email)}` : null), email_sha256: sha256Email(s.email), ...(p.pii ? { email: s.email } : {}),
      status: s.status, created_at: iso(s.created_at), created_date: day(s.created_at), cohort_month: month(s.created_at),
      cancelled_at: iso(s.cancelled_at), cancel_reason: s.cancel_reason ?? null, is_paused: s.status === 'paused', paused_at: s.status === 'paused' ? iso(pausedAt.get(s.id) ?? null) : null, paused_until: iso(s.paused_until),
      plan: `${s.offer_id}@${s.offer_version}:${s.tier_id}`, offer_id: s.offer_id, offer_version: s.offer_version, tier_id: s.tier_id,
      quantity: items.reduce((n, i) => n + Number(i.qty ?? 0), 0), items: items.map(i => `${i.sku}x${i.qty}`).join('+'), cadence_days: s.cadence_days,
      next_charge_at: iso(s.next_charge_at), currency: 'EUR', renewal_price_minor: s.renewal_price_minor, renewal_price: dec(s.renewal_price_minor), shipping_minor: s.shipping_minor,
      next_discount_percent: s.next_discount_percent ?? null, renewals_count: s.renewal_index, failed_attempts: s.failed_attempts, first_failed_at: iso(s.first_failed_at), is_past_due: s.status === 'past_due',
      orders_count: orders.length, total_paid_minor: paid, total_paid: dec(paid), refunded_minor: refunded, refunded: dec(refunded), net_paid_minor: paid - refunded, net_paid: dec(paid - refunded),
      origin_order_id: s.origin_order_id, funnel_id: origin?.meta?.funnel_id ?? null, checkout_variant: origin ? checkoutVariantOf(origin) : s.experiment?.checkout_version ?? null,
      discount_code: origin ? discountCodeOf(origin) : s.renewal_promotion?.code ?? null, renewal_discount_code: s.renewal_promotion?.code ?? null,
      experiment_arm: s.experiment?.arm ?? null, provider: s.payment_provider, seller_entity: s.seller_entity ?? null,
      utm_source: t.utm_source ?? null, utm_campaign: t.utm_campaign ?? null, utm_content: t.utm_content ?? null, ad_id: s.attribution?.ad_id ?? null, creative_id: s.attribution?.creative_id ?? null,
      is_test: !!(s.test || s.controlled_test), updated_at: iso(s.updated_at),
    }
  })
  return { rows, next: pg.next, total: pg.total }
}

const RENEWAL_EVENTS = ['Renewal Succeeded', 'Payment Failed', 'Payment Recovered', 'Subscription Cancelled']
const OUTCOMES = ['succeeded', 'failed', 'recovered', 'cancelled_dunning'] as const
function outcomeOf(e: any): typeof OUTCOMES[number] | null {
  if (e.name === 'Renewal Succeeded') return 'succeeded'
  if (e.name === 'Payment Failed') return 'failed'
  if (e.name === 'Payment Recovered') return 'recovered'
  if (e.name === 'Subscription Cancelled' && e.payload?.cancel_reason === 'payment_failed') return 'cancelled_dunning'
  return null
}

/** Renewal charges + dunning attempts from dr_event_log. ?outcome=succeeded,failed,recovered,cancelled_dunning. */
export function renewalsEndpoint(only?: readonly string[]) {
  return async ({ container: c, params: p }: ReportingCtx): Promise<ReportingResult> => {
    const evs: { e: any; outcome: string | null }[] = (await listEvents(c, p, RENEWAL_EVENTS)).map((e: any) => ({ e, outcome: outcomeOf(e) })).filter((x: any) => x.outcome && (!only || only.includes(x.outcome)))
    const subIds = [...new Set(evs.map(x => x.e.subscription_id).filter(Boolean))] as string[]
    const subs = subIds.length ? await listSubscriptions(c, { ...p, include_test: true, markets: null }, { range: false, ids: subIds }) : []
    const sm = new Map<string, any>(subs.map((s: any) => [s.id, s]))
    const rows: Record<string, any>[] = evs.map(({ e, outcome }) => {
      const s: any = sm.get(e.subscription_id) ?? {}
      const pl = e.payload ?? {}
      const amount = e.value_minor ?? null
      return {
        event_id: e.event_id, occurred_at: iso(e.occurred_at), date: day(e.occurred_at), brand: e.brand, market: e.market, subscription_id: e.subscription_id,
        customer_id: s.customer_id || pl.customer?.id || null, outcome, is_dunning: outcome !== 'succeeded',
        renewal_index: pl.renewal_index ?? null, attempt: pl.failure?.attempt ?? null, failure_code: pl.failure?.code ?? null,
        order_id: outcome === 'succeeded' || outcome === 'recovered' ? e.order_id ?? null : null,
        currency: 'EUR', amount_minor: amount, amount: dec(amount),
        offer_id: s.offer_id ?? pl.offer?.offer_id ?? null, tier_id: s.tier_id ?? pl.offer?.tier_id ?? null, cadence_days: s.cadence_days ?? null,
        subscription_created_at: iso(s.created_at), cohort_month: s.created_at ? month(s.created_at) : null, subscription_status: s.status ?? null,
        provider: s.payment_provider ?? null, is_test: !!(pl.test || pl.controlled_test),
      }
    })
    const want = p.outcomes
    const filtered = want ? rows.filter(r => want.includes(r.outcome!)) : rows
    const pg = pageRows(filtered, p)
    return { rows: pg.rows, next: pg.next, total: pg.total, meta: { source: 'dr_event_log (Renewal Succeeded / Payment Failed / Payment Recovered / dunning cancellation)', outcomes: only ?? OUTCOMES } }
  }
}

export async function upsellsEndpoint({ container: c, params: p, now }: ReportingCtx): Promise<ReportingResult> {
  const parents = (await loadOrderFacts(c, await orderIdsInRange(c, p))).filter(f => !isRenewal(f) && !isPostPurchase(f))
  const ids = parents.map(f => f.id)
  const children = ids.length ? await loadOrderFacts(c, await orderIdsForParents(c, ids)) : []
  const evs = ids.length ? await listEvents(c, { ...p, markets: null }, ['Post Purchase Offered', 'Post Purchase Declined'], { range: false, orderIds: ids }) : []
  const offered = new Map<string, { at: Date; offer_ids: string[] }>(), declined = new Map<string, Date>()
  for (const e of evs) {
    if (e.name === 'Post Purchase Offered') offered.set(e.order_id, { at: new Date(e.occurred_at), offer_ids: e.payload?.offer_ids ?? (e.payload?.offer?.offer_id ? [e.payload.offer.offer_id] : []) })
    else declined.set(e.order_id, new Date(e.occurred_at))
  }
  const lists = await funnelPostPurchaseLists(c)
  const window = Number(process.env.REPORTING_UPSELL_WINDOW_MINUTES ?? 60)
  const rows = parents.map(f => {
    const fl = f.meta?.funnel_id ? lists.get(`${f.meta.funnel_id}@${f.meta.funnel_version}`) ?? lists.get(f.meta.funnel_id) ?? [] : []
    const list = fl.length ? fl : f.meta?.offer?.snapshot?.post_purchase_offer_ids ?? []
    return upsellRow(f, children, { offered: offered.get(f.id), declined: declined.get(f.id) }, list, now, window)
  })
  const pg = pageRows(rows, p)
  return { rows: pg.rows, next: pg.next, total: pg.total, meta: { offer_signal: "'event' = Post Purchase Offered/Declined events; 'inferred' = eligible order (saved payment method + post-purchase list), declined after the window", window_minutes: window } }
}

/**
 * Checkout funnel per day (cohort of sessions started that day): sessions → contact → shipping → payment info → submit →
 * orders → bump → post-purchase → subscriptions, with conversion rates. Source: DR carts + order_cart + the funnel step
 * events in dr_event_log + the upsell logic of /upsells.
 */
export async function funnelDailyEndpoint({ container: c, params: p, now }: ReportingCtx): Promise<ReportingResult> {
  const sessions = await listCheckoutSessions(c, p)
  const orderIds = [...new Set(sessions.map(s => s.order_id).filter(Boolean) as string[])]
  const facts = orderIds.length ? await loadOrderFacts(c, orderIds) : []
  const orders = new Map(facts.filter(f => p.include_test || !isTestOrder(f)).map(f => [f.id, f]))
  const parents = [...orders.values()].filter(f => !isRenewal(f) && !isPostPurchase(f))
  const pids = parents.map(f => f.id)
  const children = pids.length ? await loadOrderFacts(c, await orderIdsForParents(c, pids)) : []
  const evs = pids.length ? await listEvents(c, { ...p, markets: null }, ['Post Purchase Offered', 'Post Purchase Declined'], { range: false, orderIds: pids }) : []
  const offered = new Map<string, { at: Date; offer_ids: string[] }>(), declined = new Map<string, Date>()
  for (const e of evs) {
    if (e.name === 'Post Purchase Offered') offered.set(e.order_id, { at: new Date(e.occurred_at), offer_ids: e.payload?.offer_ids ?? [] })
    else declined.set(e.order_id, new Date(e.occurred_at))
  }
  const lists = await funnelPostPurchaseLists(c)
  const window = Number(process.env.REPORTING_UPSELL_WINDOW_MINUTES ?? 60)
  const upsells = new Map<string, UpsellOutcome>()
  for (const f of parents) {
    const fl = f.meta?.funnel_id ? lists.get(`${f.meta.funnel_id}@${f.meta.funnel_version}`) ?? lists.get(f.meta.funnel_id) ?? [] : []
    const u = upsellRow(f, children, { offered: offered.get(f.id), declined: declined.get(f.id) }, fl.length ? fl : f.meta?.offer?.snapshot?.post_purchase_offer_ids ?? [], now, window)
    upsells.set(f.id, { offered: u.offered, accepted: u.accepted, declined: u.declined, accepted_gross_minor: u.accepted_gross_minor })
  }
  const bumps = new Map(facts.map(f => [f.id, bumpValueOf(f.items)]))
  const rows = funnelDailyRows(sessions, orders, upsells, bumps)
  const pg = pageRows(rows, p)
  return {
    rows: pg.rows, next: pg.next, total: pg.total,
    meta: {
      attribution: 'every step on the day the checkout session started (UTC); a session = one DR checkout cart',
      steps: 'checkout_started → contact_submitted → shipping_submitted → payment_info_submitted → submit_attempted → orders; post-purchase per order (pp_offered / pp_accepted / pp_declined); subscriptions_started',
      not_recorded: 'landing-page sessions / product views are browser-pixel data and are not in Medusa; sessions = checkout sessions',
      upsell_window_minutes: window,
    },
  }
}

export { ReportingError }
