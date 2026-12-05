import { createHash } from 'node:crypto'
import { computeOrderCost, pickCostConfig, type CostConfigRecord, type OrderCost } from './costs'

/**
 * Pure transforms: OrderFact (one Medusa DR order + its payments/refunds) → flat reporting rows and aggregates.
 * No I/O here, so the revenue arithmetic is unit-tested in isolation (src/lib/reporting/__tests__).
 *
 * Revenue rules (no double counting):
 *  - every money-bearing event is its own Medusa order: a first order, a renewal (is_renewal, renewal_index >= 1) and a
 *    one-click post-purchase upsell (is_post_purchase, parent_order_id) — so summing order rows never counts one charge twice;
 *  - gross = what the provider charged for that order (VAT-inclusive EUR, after discounts, incl. shipping);
 *  - refunds are separate rows (refund date), and net = gross - refunds;
 *  - EUR minor units (integer cents) are the source of truth; the decimal twin is minor/100.
 */
export interface RefundFact { id: string; amount_minor: number; created_at: Date; reason?: string | null; note?: string | null; source: 'payment' | 'ledger' | 'event' }
export interface PaymentFact { provider_id: string; amount_minor: number; captured: boolean; canceled: boolean }
export interface OrderFact {
  id: string
  display_id: number | null
  created_at: Date
  updated_at?: Date | null
  email: string | null
  customer_id: string | null
  status?: string | null
  meta: Record<string, any>      // metadata.dr
  top: Record<string, any>       // metadata (top-level test flags)
  items: { sku: string; qty: number; bump?: string | null; unit_minor?: number }[]
  total_minor: number            // Medusa order total
  discount_minor: number
  shipping_minor: number
  tax_minor: number
  payments: PaymentFact[]
  refunds: RefundFact[]
  checkout_variant?: string | null
  /** Provider-reported fee for this order's charge(s) from dr_payment_ledger; null = unknown → modelled fee from the cost config. */
  actual_fee_minor?: number | null
  /** Promotion codes applied to the order (Medusa order_promotion link), when the promotions stream records them. */
  promotion_codes?: string[]
}

export const dec = (minor: number | null | undefined) => (minor === null || minor === undefined ? null : Math.round(minor) / 100)
export const sha256Email = (email?: string | null) => (email ? createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex') : null)
export const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10)
export const month = (d: Date | string) => new Date(d).toISOString().slice(0, 7)
export const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null)

export const isTestOrder = (f: Pick<OrderFact, 'meta' | 'top'>) => !!(f.top?.test || f.top?.controlled_test || f.meta?.test || f.meta?.controlled_test)
export const isRenewal = (f: OrderFact) => !!f.meta?.is_renewal || Number(f.meta?.renewal_index ?? 0) > 0
/** Upsell child orders carry post_purchase === true + parent_order_id. (The PARENT's dr.post_purchase is an idempotency map
 *  {key: child_order_id} written by acceptPostPurchase — an object, so never test truthiness.) */
export const isPostPurchase = (f: Pick<OrderFact, 'meta'>) => f.meta?.post_purchase === true || (!!f.meta?.parent_order_id && f.meta?.is_renewal !== true)
export const brandOf = (f: OrderFact) => String(f.meta?.brand ?? 'ritora')
/** Stable customer identity: Medusa customer id, else a hash of the email (never the email itself). */
export const customerKey = (f: Pick<OrderFact, 'customer_id' | 'email'>) => f.customer_id || (f.email ? `email:${sha256Email(f.email)}` : null)

export function purchaseType(f: OrderFact): 'subscription' | 'one_time' {
  if (isPostPurchase(f)) return 'one_time' // upsell orders are one-off charges even when the parent was a subscription
  if (isRenewal(f)) return 'subscription'
  return f.meta?.offer?.purchase === 'subscription' ? 'subscription' : 'one_time'
}

/** Charged amount. DR orders record total_minor at finalisation (checkout) / creation (renewal, upsell); else the Medusa total. */
export const grossOf = (f: OrderFact) => (Number.isFinite(Number(f.meta?.total_minor)) && f.meta?.total_minor !== null && f.meta?.total_minor !== undefined ? Math.round(Number(f.meta.total_minor)) : f.total_minor)
export const refundedOf = (f: OrderFact) => f.refunds.reduce((n, r) => n + r.amount_minor, 0)
/** Discount code(s) on the order: the customer-entered code, else every applied promotion (automatic ones included), comma-joined. */
export const promoCodeOf = (f: Pick<OrderFact, 'meta'>): string | null => {
  const m = f.meta ?? {}
  if (m.promo_code) return String(m.promo_code)
  const codes: string[] = Array.isArray(m.promo_codes) ? m.promo_codes : Array.isArray(m.promotions) ? m.promotions.map((p: any) => p?.code).filter(Boolean) : []
  return codes.length ? codes.join(',') : null
}
/** Renewal save-offer discounts are recorded on the order (dr.discount_minor); checkout promotions come from Medusa. */
export const discountOf = (f: OrderFact) => Number(f.meta?.discount_minor ?? 0) || Number(f.meta?.promotion?.discount_minor ?? 0) || f.discount_minor
/**
 * Discount code of the order, tolerant of where the coupons stream records it: dr.discount_code / dr.promotion.code /
 * dr.promo_code on the order snapshot, else the Medusa promotion codes linked to the order. null when none.
 */
export function discountCodeOf(f: Pick<OrderFact, 'meta' | 'promotion_codes'>): string | null {
  const pc = promoCodeOf(f)
  if (pc) return pc
  const m = f.meta ?? {}
  const c = m.discount_code ?? m.promotion?.code ?? m.promo_code ?? (Array.isArray(m.promotions) ? m.promotions.map((x: any) => x?.code).filter(Boolean).join(',') : null)
  if (c) return String(c)
  return f.promotion_codes?.length ? [...new Set(f.promotion_codes)].join(',') : null
}
export const providerOf = (f: OrderFact) => f.meta?.payment_provider ?? (f.payments[0]?.provider_id ? providerFromId(f.payments[0].provider_id) : null)
export const providerFromId = (id: string) => id.replace(/^pp_/, '').split('_')[0]
/** What the provider actually charged: captured Medusa payments (checkout), else the off-session charge recorded on the order. */
export function providerChargedOf(f: OrderFact): number {
  const captured = f.payments.filter(p => p.captured && !p.canceled)
  if (captured.length) return captured.reduce((n, p) => n + p.amount_minor, 0)
  if (f.meta?.payment_reference) return grossOf(f)
  const authorised = f.payments.filter(p => !p.canceled)
  return authorised.length ? authorised.reduce((n, p) => n + p.amount_minor, 0) : grossOf(f)
}

/** Attribution touch used for utm columns: the last touch if it carries any campaign signal, else the first touch. */
export function touchOf(attr: any): any {
  const has = (t: any) => !!t && !!(t.utm_source || t.utm_campaign || t.fbclid || t.gclid || t.ttclid || t.fbc)
  if (!attr) return {}
  return has(attr.last_touch) ? attr.last_touch : has(attr.first_touch) ? attr.first_touch : attr.last_touch ?? attr.first_touch ?? {}
}

export function checkoutVariantOf(f: OrderFact): string | null {
  return f.meta?.checkout_variant ?? f.meta?.experiment?.checkout_version ?? f.checkout_variant ?? null
}

export interface RowOpts { pii?: boolean; firstOrderIds?: Set<string> }

export function orderRow(f: OrderFact, o: RowOpts = {}) {
  const m = f.meta ?? {}
  const a = m.attribution ?? null
  const t = touchOf(a)
  const gross = grossOf(f), refunded = refundedOf(f)
  const row: Record<string, any> = {
    order_id: f.id,
    display_id: m.display_id ?? (f.display_id !== null ? String(f.display_id) : null),
    created_at: iso(f.created_at),
    updated_at: iso(f.updated_at ?? null),
    date: day(f.created_at),
    brand: brandOf(f),
    market: m.market ?? null,
    customer_id: customerKey(f),
    email_sha256: sha256Email(f.email),
    ...(o.pii ? { email: f.email ?? null } : {}),
    is_new_customer: o.firstOrderIds ? o.firstOrderIds.has(f.id) : null,
    offer_id: m.offer?.offer_id ?? null,
    offer_version: m.offer?.version ?? null,
    tier_id: m.offer?.tier_id ?? null,
    purchase_type: purchaseType(f),
    funnel_id: m.funnel_id ?? null,
    funnel_version: m.funnel_version ?? null,
    checkout_variant: checkoutVariantOf(f),
    experiment_arm: m.experiment?.arm ?? null,
    is_renewal: isRenewal(f),
    renewal_index: Number(m.renewal_index ?? 0),
    subscription_id: m.subscription_id ?? null,
    is_post_purchase: isPostPurchase(f),
    parent_order_id: m.parent_order_id ?? null,
    units: f.items.reduce((n, i) => n + i.qty, 0),
    currency: 'EUR',
    gross_minor: gross, gross: dec(gross),
    discount_minor: discountOf(f), discount_code: discountCodeOf(f),
    promo_code: promoCodeOf(f),
    shipping_minor: f.shipping_minor, shipping: dec(f.shipping_minor),
    vat_minor: f.tax_minor,
    refunded_minor: refunded, refunded: dec(refunded),
    net_minor: gross - refunded, net: dec(gross - refunded),
    provider: providerOf(f),
    provider_reference: m.payment_reference ?? null,
    seller_entity: m.seller_entity ?? null,
    is_test: isTestOrder(f),
    utm_source: t.utm_source ?? null,
    utm_medium: t.utm_medium ?? null,
    utm_campaign: t.utm_campaign ?? null,
    utm_content: t.utm_content ?? null,
    utm_term: t.utm_term ?? null,
    fbclid: t.fbclid ?? null,
    gclid: t.gclid ?? null,
    has_fbc: !!(a?.last_touch?.fbc || a?.first_touch?.fbc),
    has_fbp: !!(a?.last_touch?.fbp || a?.first_touch?.fbp),
    ad_id: a?.ad_id ?? null,
    adset_id: a?.adset_id ?? null,
    campaign_id: a?.campaign_id ?? null,
    creative_id: a?.creative_id ?? null,
    landing_path: t.landing_path ?? a?.first_touch?.landing_path ?? null,
    referrer: t.referrer ?? a?.first_touch?.referrer ?? null,
    first_touch_utm_source: a?.first_touch?.utm_source ?? null,
    first_touch_utm_campaign: a?.first_touch?.utm_campaign ?? null,
    attribution_id: m.attribution_id ?? a?.attribution_id ?? null,
  }
  return row
}

export function refundRows(f: OrderFact) {
  const m = f.meta ?? {}
  return f.refunds.map(r => ({
    refund_id: r.id,
    refunded_at: iso(r.created_at),
    date: day(r.created_at),
    order_id: f.id,
    display_id: m.display_id ?? null,
    order_created_at: iso(f.created_at),
    brand: brandOf(f),
    market: m.market ?? null,
    customer_id: customerKey(f),
    offer_id: m.offer?.offer_id ?? null,
    tier_id: m.offer?.tier_id ?? null,
    purchase_type: purchaseType(f),
    funnel_id: m.funnel_id ?? null,
    is_renewal: isRenewal(f),
    renewal_index: Number(m.renewal_index ?? 0),
    is_post_purchase: isPostPurchase(f),
    subscription_id: m.subscription_id ?? null,
    provider: providerOf(f),
    seller_entity: m.seller_entity ?? null,
    currency: 'EUR',
    amount_minor: r.amount_minor, amount: dec(r.amount_minor),
    order_gross_minor: grossOf(f),
    is_full_refund: r.amount_minor >= grossOf(f),
    reason: r.reason ?? null,
    source: r.source,
    is_test: isTestOrder(f),
  }))
}

export function costFor(f: OrderFact, configs: CostConfigRecord[]): (OrderCost & { cost_source: string; fee_source: 'provider' | 'model' }) | null {
  const cfg = pickCostConfig(configs, brandOf(f), f.created_at)
  if (!cfg) return null
  const c = computeOrderCost(cfg, { market: f.meta?.market, provider: providerOf(f), gross_minor: grossOf(f), items: f.items })
  if (f.actual_fee_minor !== null && f.actual_fee_minor !== undefined) {
    c.total_cost_minor += f.actual_fee_minor - c.payment_fee_minor
    c.payment_fee_minor = f.actual_fee_minor
    c.estimate_items = c.estimate_items.filter(k => !k.startsWith('payment_fee:'))
    return { ...c, fee_source: 'provider' as const, cost_source: cfg.source }
  }
  return { ...c, fee_source: 'model' as const, cost_source: cfg.source }
}

export function costRow(f: OrderFact, configs: CostConfigRecord[]) {
  const c = costFor(f, configs)
  const gross = grossOf(f), refunded = refundedOf(f)
  const netExVat = netExVatOf(f)
  return {
    order_id: f.id, date: day(f.created_at), created_at: iso(f.created_at), updated_at: iso(f.updated_at ?? null), brand: brandOf(f), market: f.meta?.market ?? null,
    offer_id: f.meta?.offer?.offer_id ?? null, funnel_id: f.meta?.funnel_id ?? null, provider: providerOf(f),
    is_renewal: isRenewal(f), is_post_purchase: isPostPurchase(f), units: f.items.reduce((n, i) => n + i.qty, 0), currency: 'EUR',
    gross_minor: gross, discount_minor: discountOf(f), discount_code: discountCodeOf(f), refunded_minor: refunded, vat_minor: f.tax_minor, net_ex_vat_minor: netExVat,
    cogs_minor: c?.cogs_minor ?? null, cogs: dec(c?.cogs_minor),
    packaging_minor: c?.packaging_minor ?? null, fulfilment_minor: c?.fulfilment_minor ?? null, fulfilment: dec((c?.fulfilment_minor ?? 0) + (c?.packaging_minor ?? 0)),
    shipping_cost_minor: c?.shipping_cost_minor ?? null, shipping_cost: dec(c?.shipping_cost_minor),
    payment_fee_minor: c?.payment_fee_minor ?? null, payment_fee: dec(c?.payment_fee_minor), payment_fee_source: c?.fee_source ?? null,
    total_cost_minor: c?.total_cost_minor ?? null, total_cost: dec(c?.total_cost_minor),
    contribution_minor: c ? netExVat - c.total_cost_minor : null, contribution: c ? dec(netExVat - c.total_cost_minor) : null,
    cogs_complete: c?.cogs_complete ?? false, missing_cogs_skus: c?.missing_cogs_skus.join(',') || null,
    cost_version: c?.cost_version ?? null, cost_placeholder: c?.cost_placeholder ?? true, cost_source: c?.cost_source ?? 'no cost config',
    cost_all_confirmed: c ? c.estimate_items.length === 0 && c.cogs_complete : false, cost_estimate_items: c ? c.estimate_items.join(',') || null : 'no cost config',
    is_test: isTestOrder(f),
  }
}

/** Revenue kept after refunds, without VAT (VAT is the government's, not revenue). VAT is reduced pro rata to what was refunded. */
export function netExVatOf(f: OrderFact): number {
  const gross = grossOf(f), refunded = Math.min(refundedOf(f), gross)
  if (gross <= 0) return 0
  const keptShare = (gross - refunded) / gross
  return Math.round((gross - refunded) - f.tax_minor * keptShare)
}

// ---------- aggregates ----------
/** First non-renewal, non-upsell order per (brand, customer). Input: every order of those customers (all time). */
export function firstOrders(facts: OrderFact[]): Map<string, OrderFact> {
  const out = new Map<string, OrderFact>()
  const sorted = [...facts].sort((a, b) => +a.created_at - +b.created_at || a.id.localeCompare(b.id))
  for (const f of sorted) {
    if (isRenewal(f) || isPostPurchase(f)) continue
    const k = customerKey(f)
    if (!k) continue
    const key = `${brandOf(f)}|${k}`
    if (!out.has(key)) out.set(key, f)
  }
  return out
}

export function customerRows(facts: OrderFact[], subs: any[], configs: CostConfigRecord[], o: { pii?: boolean } = {}) {
  const firsts = firstOrders(facts)
  const byCust = new Map<string, OrderFact[]>()
  for (const f of facts) {
    const k = customerKey(f); if (!k) continue
    const key = `${brandOf(f)}|${k}`
    byCust.set(key, [...(byCust.get(key) ?? []), f])
  }
  const subsBy = new Map<string, any[]>()
  for (const s of subs) {
    const k = s.customer_id || (s.email ? `email:${sha256Email(s.email)}` : null); if (!k) continue
    const key = `${s.brand ?? 'ritora'}|${k}`
    subsBy.set(key, [...(subsBy.get(key) ?? []), s])
  }
  const rows: Record<string, any>[] = []
  for (const [key, first] of firsts) {
    const all = byCust.get(key) ?? [first]
    const gross = all.reduce((n, f) => n + grossOf(f), 0)
    const refunded = all.reduce((n, f) => n + refundedOf(f), 0)
    let contribution = 0, costsComplete = true
    for (const f of all) { const c = costFor(f, configs); if (!c) { costsComplete = false; continue } contribution += netExVatOf(f) - c.total_cost_minor; if (c.estimate_items.length || !c.cogs_complete) costsComplete = false }
    const ss = subsBy.get(key) ?? []
    const active = ss.filter(s => ['active', 'paused', 'past_due'].includes(s.status))
    const t = touchOf(first.meta?.attribution)
    const email = all.find(f => f.email)?.email ?? null
    const last = all.reduce((a, b) => (+b.created_at > +a.created_at ? b : a))
    rows.push({
      customer_id: customerKey(first), email_sha256: sha256Email(email), ...(o.pii ? { email } : {}), brand: brandOf(first),
      first_order_id: first.id, first_order_at: iso(first.created_at), first_order_date: day(first.created_at), cohort_month: month(first.created_at),
      first_market: first.meta?.market ?? null, first_funnel_id: first.meta?.funnel_id ?? null, first_checkout_variant: checkoutVariantOf(first),
      first_offer_id: first.meta?.offer?.offer_id ?? null, first_tier_id: first.meta?.offer?.tier_id ?? null, first_purchase_type: purchaseType(first),
      first_order_gross_minor: grossOf(first), first_order_gross: dec(grossOf(first)),
      first_utm_source: t.utm_source ?? null, first_utm_campaign: t.utm_campaign ?? null, first_utm_content: t.utm_content ?? null,
      first_ad_id: first.meta?.attribution?.ad_id ?? null, first_creative_id: first.meta?.attribution?.creative_id ?? null,
      orders_count: all.length, acquisition_orders: all.filter(f => !isRenewal(f) && !isPostPurchase(f)).length,
      renewals_count: all.filter(isRenewal).length, upsell_orders: all.filter(isPostPurchase).length,
      currency: 'EUR', gross_minor: gross, gross: dec(gross), refunded_minor: refunded, refunded: dec(refunded),
      ltv_minor: gross - refunded, ltv: dec(gross - refunded),
      contribution_minor: contribution, contribution: dec(contribution), contribution_uses_placeholder_costs: !costsComplete,
      last_order_at: iso(last.created_at), subscriptions_count: ss.length, active_subscriptions: active.length, has_active_subscription: active.length > 0,
      is_test: isTestOrder(first),
    })
  }
  return rows.sort((a, b) => a.first_order_at.localeCompare(b.first_order_at) || a.customer_id.localeCompare(b.customer_id))
}

const emptyDaily = () => ({
  orders: 0, acquisition_orders: 0, new_customers: 0, new_subscriptions: 0, one_time_orders: 0, renewals: 0, upsell_orders: 0, units: 0,
  gross_minor: 0, discount_minor: 0, shipping_minor: 0, vat_minor: 0, refunds_minor: 0, refunded_orders: 0, net_ex_vat_minor: 0,
  cogs_minor: 0, fulfilment_minor: 0, shipping_cost_minor: 0, payment_fee_minor: 0, total_cost_minor: 0, placeholder_cost_orders: 0, estimate_cost_orders: 0,
})

/**
 * date × brand × market × funnel × offer. Order metrics land on the ORDER date; refunds on the REFUND date (cash view), so
 * sum(gross) over the summary == sum(gross) over /orders and sum(refunds) == sum(amount) over /refunds for the same range.
 * net = gross - refunds of that day. contribution = (gross - refunds - VAT kept) - costs, where VAT kept and costs follow the order.
 */
export function dailySummaryRows(ordersInRange: OrderFact[], refundsInRange: { refund: RefundFact; order: OrderFact }[], configs: CostConfigRecord[], newCustomerOrderIds: Set<string>) {
  const g = new Map<string, { dims: any; m: ReturnType<typeof emptyDaily> }>()
  const bucket = (date: string, f: OrderFact) => {
    const dims = { date, brand: brandOf(f), market: f.meta?.market ?? null, funnel_id: f.meta?.funnel_id ?? null, offer_id: f.meta?.offer?.offer_id ?? null }
    const k = JSON.stringify(dims)
    if (!g.has(k)) g.set(k, { dims, m: emptyDaily() })
    return g.get(k)!.m
  }
  for (const f of ordersInRange) {
    const b = bucket(day(f.created_at), f)
    const gross = grossOf(f)
    b.orders++; b.units += f.items.reduce((n, i) => n + i.qty, 0)
    if (isRenewal(f)) b.renewals++
    else if (isPostPurchase(f)) b.upsell_orders++
    else { b.acquisition_orders++; if (purchaseType(f) === 'subscription') b.new_subscriptions++; else b.one_time_orders++ }
    if (newCustomerOrderIds.has(f.id)) b.new_customers++
    b.gross_minor += gross; b.discount_minor += discountOf(f); b.shipping_minor += f.shipping_minor; b.vat_minor += f.tax_minor
    b.net_ex_vat_minor += gross - f.tax_minor
    const c = costFor(f, configs)
    if (c) { b.cogs_minor += c.cogs_minor; b.fulfilment_minor += c.packaging_minor + c.fulfilment_minor; b.shipping_cost_minor += c.shipping_cost_minor; b.payment_fee_minor += c.payment_fee_minor; b.total_cost_minor += c.total_cost_minor; if (c.cost_placeholder) b.placeholder_cost_orders++; if (c.estimate_items.length || !c.cogs_complete) b.estimate_cost_orders++ }
  }
  for (const { refund, order } of refundsInRange) {
    const b = bucket(day(refund.created_at), order)
    b.refunds_minor += refund.amount_minor; b.refunded_orders++
    const gross = grossOf(order)
    const vatShare = gross > 0 ? order.tax_minor / gross : 0
    b.net_ex_vat_minor -= Math.round(refund.amount_minor * (1 - vatShare))
  }
  return [...g.values()].map(({ dims, m }) => ({
    ...dims, currency: 'EUR',
    orders: m.orders, acquisition_orders: m.acquisition_orders, new_customers: m.new_customers, new_subscriptions: m.new_subscriptions,
    one_time_orders: m.one_time_orders, renewals: m.renewals, upsell_orders: m.upsell_orders, units: m.units, refunded_orders: m.refunded_orders,
    gross_minor: m.gross_minor, gross: dec(m.gross_minor),
    discount_minor: m.discount_minor, discount: dec(m.discount_minor),
    shipping_minor: m.shipping_minor, shipping: dec(m.shipping_minor),
    vat_minor: m.vat_minor, vat: dec(m.vat_minor),
    refunds_minor: m.refunds_minor, refunds: dec(m.refunds_minor),
    net_minor: m.gross_minor - m.refunds_minor, net: dec(m.gross_minor - m.refunds_minor),
    net_ex_vat_minor: m.net_ex_vat_minor, net_ex_vat: dec(m.net_ex_vat_minor),
    cogs_minor: m.cogs_minor, cogs: dec(m.cogs_minor),
    fulfilment_minor: m.fulfilment_minor, fulfilment: dec(m.fulfilment_minor),
    shipping_cost_minor: m.shipping_cost_minor, shipping_cost: dec(m.shipping_cost_minor),
    payment_fee_minor: m.payment_fee_minor, payment_fee: dec(m.payment_fee_minor),
    total_cost_minor: m.total_cost_minor, total_cost: dec(m.total_cost_minor),
    contribution_minor: m.net_ex_vat_minor - m.total_cost_minor, contribution: dec(m.net_ex_vat_minor - m.total_cost_minor),
    placeholder_cost_orders: m.placeholder_cost_orders, estimate_cost_orders: m.estimate_cost_orders,
  })).sort((a, b) => a.date.localeCompare(b.date) || JSON.stringify([a.brand, a.market, a.funnel_id, a.offer_id]).localeCompare(JSON.stringify([b.brand, b.market, b.funnel_id, b.offer_id])))
}

/**
 * Upsell funnel per acquisition order. offered/declined come from 'Post Purchase Offered' / 'Post Purchase Declined'
 * dr_event rows when the storefront emits them (offer_signal='event'); until then offered is INFERRED from the order
 * being eligible (saved payment method + a non-empty post-purchase list) and declined = offered, not accepted, after the window.
 */
export function upsellRow(parent: OrderFact, children: OrderFact[], ev: { offered?: { at: Date; offer_ids: string[] }; declined?: Date }, postPurchaseList: string[], now: Date, windowMinutes = 60) {
  const accepted = children.filter(c => isPostPurchase(c) && c.meta?.parent_order_id === parent.id)
  const eligible = !!parent.meta?.payment_method_ref && postPurchaseList.length > 0
  const offered = ev.offered ? true : eligible
  const signal = ev.offered || ev.declined ? 'event' : eligible ? 'inferred' : 'none'
  const windowOver = +now - +parent.created_at > windowMinutes * 60_000
  const status = accepted.length ? 'accepted' : !offered ? 'not_offered' : ev.declined || windowOver ? 'declined' : 'pending'
  const accGross = accepted.reduce((n, c) => n + grossOf(c), 0)
  const t = touchOf(parent.meta?.attribution)
  return {
    parent_order_id: parent.id, display_id: parent.meta?.display_id ?? null, created_at: iso(parent.created_at), date: day(parent.created_at),
    brand: brandOf(parent), market: parent.meta?.market ?? null, funnel_id: parent.meta?.funnel_id ?? null, checkout_variant: checkoutVariantOf(parent),
    offer_id: parent.meta?.offer?.offer_id ?? null, tier_id: parent.meta?.offer?.tier_id ?? null, purchase_type: purchaseType(parent),
    offered, offered_offer_ids: (ev.offered?.offer_ids?.length ? ev.offered.offer_ids : offered ? postPurchaseList : []).join(',') || null, offer_signal: signal,
    status, accepted: accepted.length > 0, declined: status === 'declined', accepted_count: accepted.length,
    accepted_order_ids: accepted.map(c => c.id).join(',') || null, accepted_offer_ids: [...new Set(accepted.map(c => c.meta?.offer?.offer_id).filter(Boolean))].join(',') || null,
    currency: 'EUR', accepted_gross_minor: accGross, accepted_gross: dec(accGross),
    utm_source: t.utm_source ?? null, utm_campaign: t.utm_campaign ?? null, utm_content: t.utm_content ?? null, ad_id: parent.meta?.attribution?.ad_id ?? null,
    is_test: isTestOrder(parent),
  }
}
