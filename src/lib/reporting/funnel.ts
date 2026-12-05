import { brandOf, day, dec, discountOf, grossOf, purchaseType, touchOf, type OrderFact } from './rows'

/**
 * Checkout funnel per day (pure; no I/O). One checkout SESSION = one DR Medusa cart (`cart.metadata.dr`, created by
 * POST /store/dr/checkout/sessions). Every step is attributed to the day the session STARTED (UTC), so each row is a
 * cohort: "of the sessions started that day, how many reached shipping, payment, submit, an order, an upsell".
 *
 * Step sources (server-side only; landing-page views are browser/pixel data and are not in Medusa):
 *  - checkout_started      the cart exists (also the 'Checkout Started' lifecycle event)
 *  - contact_submitted     cart.email set
 *  - shipping_submitted    cart shipping address with address_1, or a 'Checkout Shipping Submitted' event
 *  - payment_info          a payment collection / provider on the cart, or a 'Checkout Payment Info' event
 *  - submit_attempted      a 'Checkout Submitted' event (one per complete call), or an order exists
 *  - orders                the order completed from the cart (order_cart link)
 *  - post-purchase         the upsell outcome of that order (same rules as /reporting/v1/upsells)
 */
export const FUNNEL_STEP_EVENTS = { shipping: 'Checkout Shipping Submitted', payment: 'Checkout Payment Info', submit: 'Checkout Submitted' } as const

export interface CheckoutSessionFact {
  cart_id: string
  created_at: Date
  meta: Record<string, any>            // cart.metadata.dr (DrCartMeta)
  has_email: boolean
  has_shipping_address: boolean
  has_payment: boolean                 // payment collection linked or a provider recorded
  order_id: string | null
  step_events: string[]                // names of funnel step events recorded for this cart
  submit_attempts: number
  funnel_checkout_variant?: string | null
}
export interface UpsellOutcome { offered: boolean; accepted: boolean; declined: boolean; accepted_gross_minor: number }

export const isTestSession = (s: Pick<CheckoutSessionFact, 'meta'>) => !!(s.meta?.test || s.meta?.controlled_test)

/** The presentation string, e.g. "dr-onepage@1": experiment arm wins, then the funnel version's default, else standard@1. */
export const sessionCheckoutVariant = (s: CheckoutSessionFact) => s.meta?.experiment?.checkout_version ?? s.funnel_checkout_variant ?? 'standard@1'
/** standard | express | funnel. express = an express wallet button (session flag `express`, or an "express" checkout variant). */
export function checkoutType(s: CheckoutSessionFact): 'standard' | 'express' | 'funnel' {
  if (s.meta?.express === true || /express/i.test(sessionCheckoutVariant(s))) return 'express'
  if (s.meta?.funnel_id) return 'funnel'
  return 'standard'
}

export function sessionSteps(s: CheckoutSessionFact) {
  const ev = new Set(s.step_events)
  const ordered = !!s.order_id
  const submit = ev.has(FUNNEL_STEP_EVENTS.submit) || s.submit_attempts > 0 || ordered
  const payment = s.has_payment || ev.has(FUNNEL_STEP_EVENTS.payment) || submit
  const shipping = s.has_shipping_address || ev.has(FUNNEL_STEP_EVENTS.shipping) || payment
  return { started: true, contact: s.has_email || shipping, shipping, payment, submit, ordered }
}

const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 10000) / 10000 : null)

const empty = () => ({
  sessions: 0, contact_submitted: 0, shipping_submitted: 0, payment_info_submitted: 0, submit_attempted: 0, submit_attempts: 0,
  orders: 0, order_value_minor: 0, discount_minor: 0, orders_with_discount: 0, orders_with_bump: 0, bump_value_minor: 0,
  pp_offered: 0, pp_accepted: 0, pp_declined: 0, pp_accepted_value_minor: 0, subscriptions_started: 0, units: 0,
})

/**
 * Grain: day × brand × market × funnel_id × funnel_version × checkout_type × checkout_variant × offer_id × tier_id × purchase_mode
 * × utm_source × utm_campaign. Order value = what the provider charged for the order (VAT-incl. EUR, after discounts, incl.
 * shipping); bump value = the bump lines (unit price × qty, VAT-incl.); post-purchase value = the accepted upsell orders.
 */
export function funnelDailyRows(sessions: CheckoutSessionFact[], orders: Map<string, OrderFact>, upsells: Map<string, UpsellOutcome>, bumpLines: Map<string, number> = new Map()) {
  const g = new Map<string, { key: string; dims: { date: string } & Record<string, any>; m: ReturnType<typeof empty> }>()
  for (const s of sessions) {
    const m = s.meta ?? {}
    const t = touchOf(m.attribution)
    const order = s.order_id ? orders.get(s.order_id) ?? null : null
    const dims = {
      date: day(s.created_at), brand: String(m.brand ?? (order ? brandOf(order) : 'ritora')), market: m.market ?? null,
      funnel_id: m.funnel_id ?? null, funnel_version: m.funnel_version ?? null, checkout_type: checkoutType(s), checkout_variant: sessionCheckoutVariant(s),
      offer_id: m.offer_id ?? null, tier_id: m.tier_id ?? null, purchase_mode: m.purchase ?? null,
      utm_source: t.utm_source ?? null, utm_campaign: t.utm_campaign ?? null,
    }
    const k = JSON.stringify(dims)
    if (!g.has(k)) g.set(k, { key: k, dims, m: empty() })
    const b = g.get(k)!.m
    const st = sessionSteps(s)
    b.sessions++
    if (st.contact) b.contact_submitted++
    if (st.shipping) b.shipping_submitted++
    if (st.payment) b.payment_info_submitted++
    if (st.submit) b.submit_attempted++
    b.submit_attempts += Math.max(s.submit_attempts, st.submit ? 1 : 0)
    if (!order) continue
    b.orders++
    b.order_value_minor += grossOf(order)
    b.units += order.items.reduce((n, i) => n + i.qty, 0)
    const disc = discountOf(order)
    b.discount_minor += disc
    if (disc > 0) b.orders_with_discount++
    const bump = bumpLines.get(order.id) ?? 0
    const hasBump = bump > 0 || order.items.some(i => !!i.bump) || (Array.isArray(m.bumps) && m.bumps.length > 0)
    if (hasBump) { b.orders_with_bump++; b.bump_value_minor += bump }
    if (purchaseType(order) === 'subscription' && (order.meta?.subscription_id || order.meta?.offer?.purchase === 'subscription')) b.subscriptions_started++
    const u = upsells.get(order.id)
    if (u) {
      if (u.offered) b.pp_offered++
      if (u.accepted) { b.pp_accepted++; b.pp_accepted_value_minor += u.accepted_gross_minor }
      if (u.declined) b.pp_declined++
    }
  }
  return [...g.values()].sort((a, b) => a.dims.date.localeCompare(b.dims.date) || a.key.localeCompare(b.key)).map(({ dims, m }) => ({
    ...dims, currency: 'EUR',
    sessions: m.sessions, checkout_started: m.sessions, contact_submitted: m.contact_submitted, shipping_submitted: m.shipping_submitted,
    payment_info_submitted: m.payment_info_submitted, submit_attempted: m.submit_attempted, submit_attempts: m.submit_attempts,
    orders: m.orders, units: m.units,
    order_value_minor: m.order_value_minor, order_value: dec(m.order_value_minor), aov_minor: m.orders ? Math.round(m.order_value_minor / m.orders) : null,
    discount_minor: m.discount_minor, orders_with_discount: m.orders_with_discount,
    orders_with_bump: m.orders_with_bump, bump_value_minor: m.bump_value_minor, bump_take_rate: rate(m.orders_with_bump, m.orders),
    pp_offered: m.pp_offered, pp_accepted: m.pp_accepted, pp_declined: m.pp_declined,
    pp_accepted_value_minor: m.pp_accepted_value_minor, pp_accepted_value: dec(m.pp_accepted_value_minor), pp_take_rate: rate(m.pp_accepted, m.pp_offered),
    total_value_minor: m.order_value_minor + m.pp_accepted_value_minor, total_value: dec(m.order_value_minor + m.pp_accepted_value_minor),
    subscriptions_started: m.subscriptions_started, subscription_share: rate(m.subscriptions_started, m.orders),
    shipping_rate: rate(m.shipping_submitted, m.sessions), payment_info_rate: rate(m.payment_info_submitted, m.sessions),
    submit_rate: rate(m.submit_attempted, m.sessions), conversion_rate: rate(m.orders, m.sessions), submit_to_order_rate: rate(m.orders, m.submit_attempted),
  }))
}

/** Value of the bump lines in an order: items flagged `bump` (cart line metadata copied onto the order). */
export const bumpValueOf = (lines: { bump?: string | null; qty: number; unit_minor?: number }[]) => lines.reduce((n, l) => n + (l.bump ? (l.unit_minor ?? 0) * l.qty : 0), 0)
