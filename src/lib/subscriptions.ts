import { randomUUID } from 'node:crypto'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { createOrdersWorkflow } from '@medusajs/medusa/core-flows'
import { DUNNING_RETRY_DAYS, RENEWAL_REMINDER_DAYS_BEFORE, type SaveOffer, type SubscriptionCommand, type CancelReason } from '../../contracts/subscription'
import { RENEWAL_LEAD_DAYS, RITORA_CADENCE_DAYS, SERVICE_SKUS, perPersonSupplyDays, type OfferVersion } from '../../contracts/offer'
import type { AvailableAddon, SubscriptionLine, SubscriptionLinesResponse } from '../../contracts/subscription'
import { linesTotal, packRenewalLines, splitByWeight, subscriptionLines } from './addons'
import type { Address } from '../../contracts/store-api'
import { DEFAULT_BRAND, brandDisplayId } from './brand'
import { chargeOffSession } from './charger'
import { paypalApi, paypalVaultFromSetupToken } from './paypal'
import { awxCreateIntent } from './airwallex'
import { emitLifecycle } from './events'
import { gatewayFor, stripeClient } from './payments/gateway'
import { recordOrderCharge } from './payments/record'
import { sellerEntity } from './entities'
import { DrError, addDays, allocateLines, vatIncluded } from './offers'
import { renewalCharge, type RenewalPromotion } from './promotions'
import { vatRate } from './brand'
import { lineTitle, nameLocale, offerTitle } from '../../contracts/naming'
import { activeSku, addonInActiveGeneration, lineFormula } from './formula'

const svc = (c: any): any => c.resolve('dr_subscription')
export const DUNNING_CANCEL_AFTER_DAYS = 14
export const MAX_PAUSE_DAYS = 90
const SAVE_DISCOUNT_PERCENT = () => Number(process.env.SAVE_DISCOUNT_PERCENT ?? 10)

// ---------- creation ----------
const idOf = (x: any): string => (x == null ? '' : typeof x === 'string' ? x : x.id ?? '')
export function vaultRef(provider: string, session: any, dr: any, cartId: string): { ref: string; customer?: string } {
  // Stripe session data is the PaymentIntent; after authorization Medusa stores it with payment_method EXPANDED (object).
  if (provider === 'stripe') return { ref: `${idOf(session?.customer)}|${idOf(session?.payment_method)}`, customer: idOf(session?.customer) || undefined }
  if (provider === 'paypal') return { ref: `vault:${session?.vault_id ?? ''}` }
  if (provider === 'airwallex') return { ref: `awx:${session?.customer_id ?? ''}|${session?.consent_id ?? ''}`, customer: session?.customer_id }
  return { ref: `manual_test:${dr.test_vault ?? 'ok'}:${cartId}` }
}

/** cadence_days, items, prices and lines are SNAPSHOTTED here from the order's offer version: a later offer version (e.g. the
 *  2026-12-06 move to 28 days) never changes an existing subscription. */
export async function createSubscriptionFromOrder(container: any, p: { order: any; cart: any; dr: any; offer: OfferVersion; terms: any; lines?: SubscriptionLine[]; paymentSessionData: any; renewalPromotions?: RenewalPromotion[] }) {
  const existing = await svc(container).listDrSubscriptions({ origin_order_id: p.order.id })
  if (existing[0]) return existing[0]
  const r = p.terms.renewal
  const vault = vaultRef(p.dr.payment_provider, p.paymentSessionData, p.dr, p.cart.id)
  const a = p.order.shipping_address ?? p.cart.shipping_address
  return svc(container).createDrSubscriptions({
    brand: DEFAULT_BRAND, customer_id: p.order.customer_id ?? p.cart.customer_id ?? '', email: p.order.email,
    status: 'active', offer_id: p.dr.offer_id, offer_version: p.dr.offer_version, tier_id: p.dr.tier_id, market: p.dr.market, locale: p.dr.locale,
    items: r.items, renewal_price_minor: r.price_minor, shipping_minor: r.shipping_minor, currency: 'EUR', cadence_days: r.cadence_days,
    lines: p.lines?.length ? p.lines : packRenewalLines(r), // pack + recurring add-ons
    multi_user: !!r.multi_user, next_charge_at: addDays(new Date(), r.cadence_days),
    payment_provider: p.dr.payment_provider, payment_method_ref: vault.ref, provider_customer_ref: vault.customer ?? null,
    shipping_address: pickAddress(a), origin_order_id: p.order.id,
    attribution_id: p.dr.attribution?.attribution_id ?? null, attribution: p.dr.attribution ?? null, experiment: p.dr.experiment ?? null,
    renewal_promotions: p.renewalPromotions?.length ? p.renewalPromotions : null, // ONLY promotions flagged ritora_apply_to_renewals
    seller_entity: p.dr.seller_entity ?? sellerEntity(p.dr.payment_provider), test: !!p.dr.test, controlled_test: !!p.dr.controlled_test, marketing_consent: !!p.dr.marketing_consent, consent: p.dr.subscription_consent ?? null,
  })
}

function pickAddress(a: any): Address {
  return { first_name: a.first_name, last_name: a.last_name, address_1: a.address_1, address_2: a.address_2 ?? undefined, city: a.city, postal_code: a.postal_code, province: a.province ?? undefined, country_code: (a.country_code ?? '').toLowerCase(), phone: a.phone ?? undefined }
}

// ---------- DTO ----------
/** Lines with their customer-facing localized names (output only — the stored record never carries titles). */
export function titledLines(s: any, lines: SubscriptionLine[] = subscriptionLines(s)): SubscriptionLine[] {
  const loc = nameLocale(s?.locale, s?.market)
  return lines.map(l => ({ ...l, title: lineTitle(l, loc), ...lineFormula(l.sku) }))
}

export function toDto(s: any) {
  const iso = (d: any) => (d ? new Date(d).toISOString() : null)
  const lines = titledLines(s)
  const title = offerTitle(s.offer_id, nameLocale(s.locale, s.market))
  return {
    lines, next_payment_minor: linesTotal(lines) + Number(s.shipping_minor ?? 0),
    id: s.id, brand: s.brand, customer_id: s.customer_id, status: s.status, offer_id: s.offer_id, offer_version: s.offer_version, tier_id: s.tier_id, ...(title ? { title } : {}),
    items: s.items, renewal_price_minor: s.renewal_price_minor, shipping_minor: s.shipping_minor, currency: s.currency, cadence_days: s.cadence_days,
    next_charge_at: iso(s.next_charge_at), paused_until: iso(s.paused_until), payment_provider: s.payment_provider, payment_method_ref: mask(s.payment_method_ref),
    shipping_address_id: `${s.id}:address`, shipping_address: s.shipping_address, origin_order_id: s.origin_order_id, attribution_id: s.attribution_id ?? '',
    failed_attempts: s.failed_attempts, created_at: iso(s.created_at), cancelled_at: iso(s.cancelled_at), cancel_reason: s.cancel_reason,
    next_discount_percent: s.next_discount_percent ?? null, renewal_index: s.renewal_index,
  }
}
const mask = (r: string) => (r ? r.replace(/(.{4}).*(.{4})$/, '$1…$2') : r)

export async function listForCustomer(container: any, who: { id?: string; email?: string }) {
  const filters: any = who.id ? { customer_id: who.id } : { email: who.email }
  const subs = await svc(container).listDrSubscriptions(filters, { order: { created_at: 'DESC' } })
  return subs.map(toDto)
}

export async function getOwned(container: any, id: string, who: { id?: string; email?: string }) {
  const [s] = await svc(container).listDrSubscriptions({ id })
  if (!s || (who.id && s.customer_id !== who.id && s.email !== who.email) || (!who.id && s.email !== who.email)) throw new DrError('subscription_not_found', 'subscription not found', 404)
  return s
}

// ---------- supply / validation ----------
/** Hard floor on delivery frequency = the 28-day Ritora cadence (owner 2026-12-06; was 30). Same code as the datsites mock adapter (cadence_below_supply). */
export const MIN_CADENCE_DAYS = RITORA_CADENCE_DAYS
/** Same rule as validateOffer: the longest-lasting SKU of the pack (a complementary 2 + 1 pack lasts 60 days of its lead product). */
export const supplyDays = (items: { sku: string; qty: number }[]) => perPersonSupplyDays(items)

async function allOffers(container: any): Promise<OfferVersion[]> {
  const recs = await container.resolve('dr_offer').listOfferVersionRecords({ brand: DEFAULT_BRAND })
  return recs.filter((r: any) => r.status !== 'retired').map((r: any) => r.data)
}

// ---------- commands ----------
export async function runCommand(container: any, sub: any, cmd: SubscriptionCommand, idemKey: string, now = new Date()) {
  const log = svc(container)
  if (!idemKey) throw new DrError('idempotency_key_required', 'Idempotency-Key header required', 400)
  const [seen] = await log.listDrSubscriptionCommandLogs({ subscription_id: sub.id, idempotency_key: idemKey })
  if (seen) return seen.result as any
  const result = await applyCommand(container, sub, cmd, now)
  await log.createDrSubscriptionCommandLogs({ subscription_id: sub.id, idempotency_key: idemKey, command: cmd, result })
  return result
}

async function applyCommand(container: any, sub: any, cmd: SubscriptionCommand, now: Date) {
  const s = svc(container)
  const upd = async (patch: Record<string, unknown>) => toDto(await s.updateDrSubscriptions({ id: sub.id, ...patch }))
  const active = () => { if (sub.status === 'cancelled' || sub.status === 'expired') throw new DrError('subscription_ended', 'subscription is cancelled', 409) }
  const ev = (name: any, extra: object = {}) => lifecycle(container, sub, name, extra)
  switch (cmd.type) {
    case 'skip_next': {
      active()
      const next = addDays(new Date(sub.next_charge_at ?? now), sub.cadence_days)
      const out = await upd({ next_charge_at: next, skipped_next: true })
      await ev('Subscription Skipped'); return { subscription: out }
    }
    case 'pause': {
      active()
      const until = new Date(cmd.until)
      if (isNaN(+until) || until <= now) throw new DrError('invalid_date', 'pause until must be in the future')
      if (until > addDays(now, MAX_PAUSE_DAYS)) throw new DrError('pause_too_long', `max pause is ${MAX_PAUSE_DAYS} days`)
      const out = await upd({ status: 'paused', paused_until: until, next_charge_at: until })
      await ev('Subscription Paused'); return { subscription: out }
    }
    case 'resume': {
      if (sub.status !== 'paused') throw new DrError('not_paused', 'subscription is not paused', 409)
      // Manual resume before the pause ends: charge tomorrow (never immediately). An auto-end instead charges on paused_until,
      // after the Renewal Upcoming reminder (runRenewals).
      const next = addDays(now, 1)
      const out = await upd({ status: 'active', paused_until: null, next_charge_at: next })
      await ev('Subscription Resumed', { next_charge_at: next.toISOString() }); return { subscription: out }
    }
    case 'reschedule': {
      active()
      const d = new Date(cmd.next_charge_at)
      if (isNaN(+d) || d <= now) throw new DrError('invalid_date', 'next charge must be in the future')
      if (d > addDays(now, 180)) throw new DrError('date_too_far', 'max 180 days ahead')
      return { subscription: await upd({ next_charge_at: d }) }
    }
    case 'change_cadence': {
      active()
      const c = cmd.cadence_days
      if (!Number.isInteger(c) || c > 365) throw new DrError('invalid_cadence', `cadence must be ${MIN_CADENCE_DAYS}..365 days`)
      if (c < MIN_CADENCE_DAYS) throw new DrError('cadence_below_supply', `Delivery cannot be more frequent than every ${MIN_CADENCE_DAYS} days`) // floor applies to every subscription, multi_user included
      const need = supplyDays(sub.items) - RENEWAL_LEAD_DAYS
      if (!sub.multi_user && c < need) throw new DrError('cadence_shorter_than_supply', `shipment covers ${need + RENEWAL_LEAD_DAYS} days; cadence must be at least ${need}`)
      return { subscription: await upd({ cadence_days: c, next_charge_at: addDays(now, c) }) }
    }
    case 'swap': {
      active()
      const key = (items: { sku: string; qty: number }[]) => items.map(i => `${i.sku}x${i.qty}`).sort().join('+')
      const offers = (await allOffers(container)).sort((a, b) => b.version - a.version) // the newest bundle with exactly these items
      let match: { price: number; ship: number; offer: OfferVersion; tier: string; multi: boolean; cadence: number } | null = null
      for (const o of offers) for (const t of o.tiers) if (t.subscription && key(t.subscription.renewal.items) === key(cmd.items)) {
        const r = t.subscription.renewal
        match = { price: r.price_minor, ship: r.shipping_minor, offer: o, tier: t.tier_id, multi: !!r.multi_user, cadence: r.cadence_days }
        if (o.offer_id === sub.offer_id) break
      }
      if (!match) throw new DrError('swap_not_supported', 'no offered bundle matches the requested items')
      // stored lines (new subscriptions): replace the pack line(s), keep the recurring add-ons; legacy records keep deriving
      const lines = Array.isArray(sub.lines) && sub.lines.length ? [...packRenewalLines({ items: cmd.items, price_minor: match.price }), ...sub.lines.filter((l: SubscriptionLine) => l.kind === 'addon')] : sub.lines ?? null
      const out = await upd({ items: cmd.items, renewal_price_minor: match.price, shipping_minor: match.ship, offer_id: match.offer.offer_id, offer_version: match.offer.version, tier_id: match.tier, multi_user: match.multi, lines })
      await ev('Product Swapped'); return { subscription: out }
    }
    case 'update_address': {
      active()
      const a = cmd.address
      for (const k of ['first_name', 'last_name', 'address_1', 'city', 'postal_code', 'country_code'] as const) if (!a?.[k]) throw new DrError('invalid_address', `${k} required`)
      if (!['es', 'fr'].includes(a.country_code)) throw new DrError('invalid_address', 'country must be es or fr')
      return { subscription: await upd({ shipping_address: a }) }
    }
    case 'update_payment_method': {
      active()
      const ref = await normalizeSetupRef(sub, cmd.provider_setup_ref)
      const patch: any = { payment_method_ref: ref, failed_attempts: 0, first_failed_at: null }
      if (sub.payment_action) { await cancelPendingIntent(sub); patch.payment_action = null } // the new method replaces the one awaiting SCA
      if (sub.status === 'past_due') { patch.status = 'active'; patch.next_charge_at = now }
      const out = await upd(patch)
      if (sub.status === 'past_due') await ev('Payment Recovered')
      return { subscription: out }
    }
    case 'cancel': {
      if (sub.status === 'cancelled') return { subscription: toDto(sub) }
      const out = await upd({ status: 'cancelled', cancelled_at: now, cancel_reason: cmd.reason, next_charge_at: null })
      await ev('Subscription Cancelled', { cancel_reason: cmd.reason }); return { subscription: out }
    }
    case 'accept_save_offer': {
      active()
      const offers = saveOffersFor(sub, undefined)
      const sid = cmd.save_offer_id === 'swap' ? 'save-swap' : cmd.save_offer_id // legacy id
      const o = offers.find(x => x.save_offer_id === sid)
      if (!o) throw new DrError('save_offer_invalid', 'save offer not available', 404)
      let out
      if (o.kind === 'skip') out = await upd({ next_charge_at: addDays(new Date(sub.next_charge_at ?? now), sub.cadence_days), skipped_next: true })
      else if (o.kind === 'pause') out = await upd({ status: 'paused', paused_until: addDays(now, 30), next_charge_at: addDays(now, 30) })
      else if (o.kind === 'delay_30') out = await upd({ next_charge_at: addDays(new Date(sub.next_charge_at ?? now), 30) })
      else if (o.kind === 'discount_next') out = await upd({ next_discount_percent: o.discount_percent })
      else if (o.kind === 'slower_cadence') out = await upd({ cadence_days: sub.cadence_days + 30, next_charge_at: addDays(new Date(sub.next_charge_at ?? now), 30) })
      else if (o.save_offer_id === 'save-swap') {
        if (!cmd.items?.length) throw new DrError('items_required', 'save-swap needs the replacement items', 422)
        out = (await applyCommand(container, sub, { type: 'swap', items: cmd.items }, now)).subscription
      }
      else if (o.save_offer_id === 'save-qty-1') {
        // 1 pouch / month of the first product: resolved through the swap command so price/offer/tier come from a real published bundle.
        const first = sub.items?.[0]
        if (!first) throw new DrError('save_offer_invalid', 'subscription has no items', 409)
        out = (await applyCommand(container, sub, { type: 'swap', items: [{ sku: first.sku, qty: 1 }] }, now)).subscription
      }
      else throw new DrError('save_offer_unsupported', 'swap via the swap command', 400)
      await ev('Save Offer Accepted'); return { subscription: out }
    }
    case 'add_addon': {
      active()
      const lines = subscriptionLines(sub)
      if (lines.some(l => l.addon_id === cmd.addon_id)) throw new DrError('addon_already_active', 'add-on already on this subscription', 409)
      const a = (await availableAddons(container, sub)).find(x => x.addon_id === cmd.addon_id)
      if (!a) throw new DrError('addon_not_available', `${cmd.addon_id} cannot be added to this subscription`, 422)
      // from the NEXT renewal on; cadence, date and the other lines are unchanged
      return { subscription: await upd({ lines: [...lines, { sku: a.sku, qty: a.qty, renewal_price_minor: a.renewal_price_minor, kind: 'addon', addon_id: a.addon_id }] }) }
    }
    case 'remove_addon': {
      active()
      const lines = subscriptionLines(sub)
      if (!lines.some(l => l.kind === 'addon' && l.addon_id === cmd.addon_id)) throw new DrError('addon_not_active', 'add-on is not on this subscription', 404)
      return { subscription: await upd({ lines: lines.filter(l => l.addon_id !== cmd.addon_id) }) }
    }
  }
  throw new DrError('unknown_command', 'unknown command')
}

/** Recurring add-ons of the subscription's offer (its own version, else the current one) not yet on the subscription. */
export async function availableAddons(container: any, sub: any): Promise<AvailableAddon[]> {
  const recs = await container.resolve('dr_offer').listOfferVersionRecords({ offer_id: sub.offer_id })
  const live = recs.filter((r: any) => r.status !== 'retired').sort((a: any, b: any) => b.version - a.version)
  const own = recs.find((r: any) => r.version === sub.offer_version)?.data as OfferVersion | undefined
  const offer: OfferVersion | undefined = own?.addons?.length ? own : live[0]?.data
  const have = new Set(subscriptionLines(sub).map(l => l.addon_id).filter(Boolean))
  return (offer?.addons ?? []).filter(a => a.recurring_on_subscription && a.renewal && !have.has(a.addon_id)).map(a => addonInActiveGeneration(a))
    .map(a => ({ addon_id: a.addon_id, kind: a.kind, sku: a.sku, qty: a.qty, renewal_price_minor: a.renewal!.price_minor, title: lineTitle({ ...a, kind: a.kind === 'protection' ? 'protection' : 'addon' }, nameLocale(sub.locale, sub.market)) }))
}

/** GET /store/dr/subscriptions/:id/lines */
export async function linesFor(container: any, sub: any): Promise<SubscriptionLinesResponse> {
  const lines = subscriptionLines(sub)
  return {
    subscription_id: sub.id, lines: titledLines(sub, lines), shipping_minor: Number(sub.shipping_minor ?? 0), next_payment_minor: linesTotal(lines) + Number(sub.shipping_minor ?? 0),
    cadence_days: sub.cadence_days, next_charge_at: sub.next_charge_at ? new Date(sub.next_charge_at).toISOString() : null,
    available_addons: sub.status === 'cancelled' || sub.status === 'expired' ? [] : await availableAddons(container, sub),
  }
}

/** The portal sends what the provider's setup flow returned; store it in the charger's ref format. */
export async function normalizeSetupRef(sub: any, raw: string): Promise<string> {
  const ref = String(raw ?? '').trim()
  if (!ref) throw new DrError('invalid_payment_method', 'provider_setup_ref required')
  if (sub.payment_provider === 'stripe' && /^pm_/.test(ref)) {
    // Stripe SetupIntent result is a bare pm_…: it is attached to the subscription's customer (setup ran on that customer)
    const customer = sub.provider_customer_ref || String(sub.payment_method_ref ?? '').split('|')[0]
    if (!customer) throw new DrError('invalid_payment_method', 'no Stripe customer on this subscription', 409)
    return `${customer}|${ref}`
  }
  if (sub.payment_provider === 'stripe' && !/^cus_[^|]+\|pm_/.test(ref)) throw new DrError('invalid_payment_method', 'expected a Stripe payment method (pm_…)')
  if (sub.payment_provider === 'paypal' && !ref.startsWith('vault:')) {
    return paypalVaultFromSetupToken(ref.replace(/^setup_token:/, ''))
  }
  return ref
}

export function saveOffersFor(sub: any, reason?: CancelReason): SaveOffer[] {
  const all: SaveOffer[] = [
    { save_offer_id: 'skip', kind: 'skip' },
    { save_offer_id: 'pause30', kind: 'pause' },
    { save_offer_id: 'delay30', kind: 'delay_30' },
    { save_offer_id: 'slower', kind: 'slower_cadence' },
    { save_offer_id: 'discount_next', kind: 'discount_next', discount_percent: SAVE_DISCOUNT_PERCENT() },
    { save_offer_id: 'save-qty-1', kind: 'swap_product' }, // drop to 1 pouch / month (ids aligned with datsites portal/sub-adapter.ts)
    { save_offer_id: 'save-swap', kind: 'swap_product' }, // taste_or_format: customer picks the replacement via items (same id as datsites portal/sub-adapter.ts)
  ]
  const byReason: Record<string, string[]> = {
    too_much_product: ['save-qty-1', 'skip', 'delay30', 'slower'], too_expensive: ['discount_next', 'slower', 'pause30'],
    no_results: ['save-swap', 'pause30'], taste_or_format: ['save-swap', 'skip'], side_effect: ['pause30'], moving_or_travel: ['pause30', 'delay30'], other: ['skip', 'pause30'],
  }
  if (!reason) return all
  return (byReason[reason] ?? byReason.other).map(id => all.find(o => o.save_offer_id === id)!).filter(Boolean) // reason order = presentation order
}

async function lifecycle(container: any, sub: any, name: any, extra: object = {}) {
  return emitLifecycle(container, {
    name, market: sub.market, locale: sub.locale, customer: { id: sub.customer_id, email: sub.email, marketing_consent: !!sub.marketing_consent },
    subscription_id: sub.id, order_id: sub.origin_order_id, attribution_id: sub.attribution_id ?? undefined, currency: 'EUR',
    ...(sub.offer_id ? { offer: { offer_id: sub.offer_id, version: sub.offer_version, tier_id: sub.tier_id, purchase: 'subscription', ...(offerTitle(sub.offer_id, nameLocale(sub.locale, sub.market)) ? { title: offerTitle(sub.offer_id, nameLocale(sub.locale, sub.market))! } : {}) } } : {}), ...(sub.test ? { test: true } : {}), ...(sub.controlled_test ? { controlled_test: true } : {}), ...extra,
    event_id: `${sub.id}:${name}:${randomUUID()}`,
  } as any)
}

// ---------- renewals + dunning ----------
export interface RenewalReport { charged: string[]; failed: string[]; cancelled: string[]; reminded: string[]; orders: string[] }

/** One scheduler tick. `now` is injectable (fake clock). Idempotent per subscription + due date. */
export async function runRenewals(container: any, now = new Date()): Promise<RenewalReport> {
  const s = svc(container)
  const report: RenewalReport = { charged: [], failed: [], cancelled: [], reminded: [], orders: [] }
  const subs = await s.listDrSubscriptions({ status: ['active', 'past_due', 'paused'] })
  for (const sub of subs) {
    if (!sub.next_charge_at) continue
    const due = new Date(sub.next_charge_at)
    // reminder
    if ((sub.status === 'active' || sub.status === 'paused') && due > now && due <= addDays(now, RENEWAL_REMINDER_DAYS_BEFORE) && (!sub.last_reminder_for || +new Date(sub.last_reminder_for) !== +due)) {
      await s.updateDrSubscriptions({ id: sub.id, last_reminder_for: due })
      await lifecycle(container, sub, 'Renewal Upcoming', { value_minor: renewalCharge(sub, sub.renewal_index + 1).amount_minor, renewal_index: sub.renewal_index + 1, next_charge_at: due.toISOString(), ...recurringEventProps(sub) }); report.reminded.push(sub.id)
    }
    if (due > now) continue
    if (sub.status === 'paused' && sub.paused_until && new Date(sub.paused_until) > now) continue
    const res = await renewOne(container, sub, now)
    if (res.outcome === 'charged') { report.charged.push(sub.id); report.orders.push(res.order_id!) }
    else if (res.outcome === 'cancelled') report.cancelled.push(sub.id)
    else report.failed.push(sub.id)
  }
  return report
}

export async function renewOne(container: any, sub: any, now: Date): Promise<{ outcome: 'charged' | 'failed' | 'cancelled'; order_id?: string }> {
  const s = svc(container)
  const idx = sub.renewal_index + 1
  if (sub.status === 'past_due' && sub.failed_attempts > DUNNING_RETRY_DAYS.length) {
    if (sub.payment_action) await cancelPendingIntent(sub)
    await s.updateDrSubscriptions({ id: sub.id, status: 'cancelled', cancelled_at: now, cancel_reason: 'other', next_charge_at: null, payment_action: null })
    await lifecycle(container, sub, 'Subscription Cancelled', { cancel_reason: 'payment_failed' })
    return { outcome: 'cancelled' }
  }
  // An earlier attempt needed customer authentication: if the customer completed it, that IS this renewal (never charge twice);
  // otherwise void it before a fresh attempt so a late authentication cannot double-charge.
  if (sub.payment_action?.intent_id) {
    const done = await completeRenewalFromIntent(container, sub.id, sub.payment_action.intent_id, now)
    if (done.status === 'completed') return { outcome: 'charged', order_id: done.order_id }
    await cancelPendingIntent(sub)
    sub = { ...sub, payment_action: null }
  }
  // save-offer discount + renewal-flagged promotions (default: none — a checkout code discounts the first order only)
  const rc = renewalCharge(sub, idx)
  const amount = rc.amount_minor
  const promoMeta = rc.promo_minor ? { discount_minor: rc.discount_minor, promo_codes: rc.promo_codes, charged_shipping_minor: rc.shipping_minor } : null
  const key = `renewal:${sub.id}:${idx}:${sub.failed_attempts}`
  const r = await chargeOffSession({ provider: sub.payment_provider, payment_method_ref: sub.payment_method_ref, amount_minor: amount, currency: 'EUR', email: sub.email, idempotency_key: key, description: `Ritora renewal ${idx}`,
    metadata: { dr_kind: 'renewal', subscription_id: sub.id, renewal_index: String(idx), ...(sub.test ? { test: 'true' } : {}), ...(sub.controlled_test ? { controlled_test: 'true' } : {}) } })
  if (r.ok) {
    const order = await applyRenewalSuccess(container, sub, idx, amount, r, now, promoMeta)
    return { outcome: 'charged', order_id: order.id }
  }
  // dunning
  const attempts = sub.failed_attempts + 1
  const firstFailed = sub.first_failed_at ? new Date(sub.first_failed_at) : now
  await lifecycle(container, sub, 'Payment Failed', { failure: { code: r.error_code ?? 'unknown', attempt: attempts, involuntary: true }, renewal_index: idx, value_minor: amount })
  // retries at +1d,+3d,+7d after each failure; after the last retry fails, grace until first failure + 14d, then cancel.
  const retryDays = DUNNING_RETRY_DAYS[attempts - 1]
  const nextAt = retryDays !== undefined ? addDays(now, retryDays) : addDays(firstFailed, DUNNING_CANCEL_AFTER_DAYS)
  const patch: Record<string, unknown> = { id: sub.id, status: 'past_due', failed_attempts: attempts, first_failed_at: firstFailed, next_charge_at: nextAt }
  if (r.requires_action && r.intent_id) {
    // SCA on a merchant-initiated renewal: keep the intent for the customer to confirm on-session; dunning continues meanwhile.
    patch.payment_action = { provider: sub.payment_provider, intent_id: r.intent_id, amount_minor: amount, goods_minor: amount - (promoMeta?.charged_shipping_minor ?? sub.shipping_minor), renewal_index: idx, created_at: now.toISOString(), ...(promoMeta ? { promo: promoMeta } : {}) }
  }
  await s.updateDrSubscriptions(patch)
  if (patch.payment_action) {
    await lifecycle(container, sub, 'Payment Action Required', { action_url: paymentActionUrl(sub), renewal_index: idx, value_minor: amount, payment_provider: sub.payment_provider,
      failure: { code: r.error_code ?? 'authentication_required', attempt: attempts, involuntary: true }, next_charge_at: nextAt.toISOString() })
  }
  return { outcome: 'failed' }
}

/** Customer-facing page where a pending renewal is authenticated (email hook). DR_PAYMENT_ACTION_URL supports {subscription_id} and {market}. */
export function paymentActionUrl(sub: { id: string; market?: string }): string {
  const tpl = process.env.DR_PAYMENT_ACTION_URL || 'https://ritora.shop/{market}/account/?payment_action={subscription_id}'
  return tpl.replace('{subscription_id}', encodeURIComponent(sub.id)).replace('{market}', encodeURIComponent(sub.market ?? 'es'))
}

async function cancelPendingIntent(sub: any) {
  const a = sub.payment_action
  if (!a?.intent_id) return
  try {
    if (a.provider === 'stripe') {
      await (await stripeClient()).paymentIntents.cancel(a.intent_id).catch((e: any) => { if (!/canceled|succeeded/i.test(String(e?.message))) throw e })
    }
  } catch (e: any) { console.warn('[dunning] could not cancel pending intent', a.intent_id, e?.message) }
}

/** Success bookkeeping shared by the scheduler charge and the SCA recovery path. */
async function applyRenewalSuccess(container: any, sub: any, idx: number, amount: number, r: { reference?: string; charge_id?: string | null; fee_minor?: number | null; net_minor?: number | null; balance_transaction_id?: string | null }, now: Date, promo: { discount_minor: number; promo_codes: string[]; charged_shipping_minor: number } | null = null) {
  const s = svc(container)
  // a renewal promotion may discount shipping: the order's shipping line is what was charged
  const orderSub = promo ? { ...sub, shipping_minor: promo.charged_shipping_minor } : sub
  const order = await createRenewalOrder(container, orderSub, idx, amount - orderSub.shipping_minor, r.reference!, now, promo ? { discount_minor: promo.discount_minor, promo_codes: promo.promo_codes, promo_code: promo.promo_codes[0] ?? null } : {}, r)
  const wasPastDue = sub.status === 'past_due'
  await s.updateDrSubscriptions({ id: sub.id, status: 'active', renewal_index: idx, failed_attempts: 0, first_failed_at: null, next_charge_at: addDays(now, sub.cadence_days), next_discount_percent: null, skipped_next: false, paused_until: null, payment_action: null })
  if (wasPastDue) await lifecycle(container, sub, 'Payment Recovered', { order_id: order.id, renewal_index: idx })
  await lifecycle(container, sub, 'Renewal Succeeded', { order_id: order.id, value_minor: amount, renewal_index: idx, ...recurringEventProps(sub), items: order.event_items })
  return order
}

/** Every recurring line + the recurring total, on subscription lifecycle events (Klaviyo matches the renewal order). */
export function recurringEventProps(sub: any) {
  const lines = subscriptionLines(sub)
  return {
    recurring_total_minor: linesTotal(lines) + Number(sub.shipping_minor ?? 0), cadence_days: sub.cadence_days,
    items: titledLines(sub, lines).map(l => ({ sku: l.sku, qty: l.qty, unit_minor: Math.round(l.renewal_price_minor / l.qty), title: l.title, kind: l.kind, ...(l.addon_id ? { addon_id: l.addon_id } : {}), recurring: true })),
  }
}

/**
 * A renewal intent that needed SCA was confirmed by the customer (portal complete call, the provider webhook, or the next
 * dunning tick). Idempotent and race-safe: only the caller that still sees the matching payment_action creates the order.
 */
export async function completeRenewalFromIntent(container: any, subscriptionId: string, intentId: string, now = new Date()): Promise<{ status: 'completed' | 'requires_action' | 'noop'; order_id?: string }> {
  const locking = container.resolve(Modules.LOCKING)
  return locking.execute(`dr:renewal:${subscriptionId}`, async () => {
    const [sub] = await svc(container).listDrSubscriptions({ id: subscriptionId })
    const a = sub?.payment_action
    if (!sub || !a || a.intent_id !== intentId) return { status: 'noop' as const }
    const it = await gatewayFor(a.provider).retrieveIntent!(intentId)
    if (it.status !== 'succeeded') return { status: 'requires_action' as const }
    const amount = Number(a.amount_minor)
    const f = it.financials
    const order = await applyRenewalSuccess(container, sub, Number(a.renewal_index), amount, { reference: intentId, charge_id: f?.charge_id ?? null, fee_minor: f?.fee_minor ?? null, net_minor: f?.net_minor ?? null, balance_transaction_id: f?.balance_transaction_id ?? null }, now, a.promo ?? null)
    return { status: 'completed' as const, order_id: order.id }
  })
}

/** GET /store/dr/subscriptions/:id/payment-action — what the browser needs to authenticate the pending renewal. */
export async function paymentActionFor(sub: any) {
  const a = sub.payment_action
  if (!a?.intent_id) throw new DrError('no_payment_action', 'no payment awaiting authentication', 404)
  const it = await gatewayFor(a.provider).retrieveIntent!(a.intent_id)
  if (!it.client_secret) throw new DrError('no_payment_action', 'intent unavailable', 404)
  return { provider: a.provider, client_secret: it.client_secret, payment_method: it.payment_method, publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || undefined, amount_minor: Number(a.amount_minor), currency: 'EUR' as const, renewal_index: Number(a.renewal_index), status: it.status }
}

export async function createRenewalOrder(container: any, sub: any, idx: number, goodsMinor: number, reference: string, now: Date, metaExtra: Record<string, unknown> = {}, charge: { charge_id?: string | null; fee_minor?: number | null; net_minor?: number | null; balance_transaction_id?: string | null } = {}) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const regions = await container.resolve(Modules.REGION).listRegions({})
  const region = regions.find((r: any) => r.metadata?.market === sub.market)
  const [sc] = await container.resolve(Modules.SALES_CHANNEL).listSalesChannels({ name: 'Ritora' })
  // Every recurring line (pack + add-ons) at its renewal price; a renewal discount (save offer / promotion) is spread over the
  // lines in proportion to their price, cent-exact. Post-purchase orders pass no lines (items only).
  const subLines: SubscriptionLine[] = metaExtra.post_purchase ? [] : subscriptionLines(sub)
  const sold: { sku: string; qty: number; unit_minor: number; kind: 'pack' | 'addon'; addon_id?: string }[] = subLines.length
    ? subLines.flatMap((sl, i) => allocateLines([{ sku: sl.sku, qty: sl.qty }], splitByWeight(goodsMinor, subLines.map(x => x.renewal_price_minor))[i]).map(l => ({ ...l, kind: sl.kind, ...(sl.addon_id ? { addon_id: sl.addon_id } : {}) })))
    : allocateLines(sub.items, goodsMinor).map(l => ({ ...l, kind: 'pack' as const }))
  // The record keeps the SKU it was sold with; the ORDER carries the pouch that is produced now (Formula 2 when switched on),
  // so stock is drawn from, and the warehouse ships, the active formula. ordered_sku keeps the subscription's SKU.
  const lines = sold.map(l => (activeSku(l.sku) === l.sku ? l : { ...l, sku: activeSku(l.sku), ordered_sku: l.sku }))
  const { data: variants } = await query.graph({ entity: 'variant', fields: ['id', 'sku', 'title', 'product.title'], filters: { sku: [...new Set(lines.map(l => l.sku))] } })
  const vm = Object.fromEntries(variants.map((v: any) => [v.sku, v]))
  const loc = nameLocale(sub.locale, sub.market)
  const titleOf = (l: { sku: string; qty: number; kind: string; addon_id?: string }) => lineTitle(l, loc, vm[l.sku].product?.title)
  const a = sub.shipping_address
  const addr = { first_name: a.first_name, last_name: a.last_name, address_1: a.address_1, address_2: a.address_2, city: a.city, postal_code: a.postal_code, province: a.province, country_code: a.country_code, phone: a.phone }
  const { result: order } = await createOrdersWorkflow(container).run({
    input: {
      region_id: region.id, sales_channel_id: sc.id, currency_code: 'eur', email: sub.email, customer_id: sub.customer_id || undefined, status: 'pending',
      shipping_address: addr, billing_address: addr,
      items: lines.map(l => ({ variant_id: vm[l.sku].id, title: titleOf(l), variant_sku: l.sku, quantity: l.qty, unit_price: l.unit_minor / 100, is_tax_inclusive: true, requires_shipping: !SERVICE_SKUS.includes(l.sku),
        metadata: { sku: l.sku, kind: l.kind, recurring: !metaExtra.post_purchase, ...(l.addon_id ? { addon_id: l.addon_id } : {}), ...((l as any).ordered_sku ? { ordered_sku: (l as any).ordered_sku } : {}) } })),
      shipping_methods: [{ name: sub.shipping_minor ? 'Standard shipping' : 'Free shipping', amount: sub.shipping_minor / 100, is_tax_inclusive: true }],
      metadata: {},
    } as any,
  })
  const total = goodsMinor + sub.shipping_minor
  const meta = {
    brand: DEFAULT_BRAND, display_id: brandDisplayId(order.display_id), is_renewal: true, renewal_index: idx, subscription_id: sub.id, finalized: true,
    offer: { offer_id: sub.offer_id, version: sub.offer_version, tier_id: sub.tier_id, purchase: 'subscription' }, market: sub.market, locale: sub.locale,
    attribution_id: sub.attribution_id, attribution: sub.attribution, experiment: sub.experiment, payment_provider: sub.payment_provider, seller_entity: sub.seller_entity ?? sellerEntity(sub.payment_provider), payment_reference: reference,
    total_minor: total, tax_included_minor: vatIncluded(total, vatRate(sub.market)), paid_at: now.toISOString(), ...(sub.test ? { test: true } : {}), ...(sub.controlled_test ? { controlled_test: true } : {}), ...metaExtra,
  }
  // flags also top-level on the order (cheap purge/list + fulfilment guard); renewals of test subscriptions stay test
  await container.resolve(Modules.ORDER).updateOrders(order.id, { metadata: { ...(sub.test ? { test: true } : {}), ...(sub.controlled_test ? { controlled_test: true } : {}), dr: meta } })
  await recordOrderCharge(container, {
    order_id: order.id, provider: sub.payment_provider, amount_minor: total, payment_id: reference, charge_id: charge.charge_id ?? null, fee_minor: charge.fee_minor ?? null,
    net_minor: charge.net_minor ?? null, balance_transaction_id: charge.balance_transaction_id ?? null, subscription_id: (meta as any).subscription_id ?? null,
    seller_entity: meta.seller_entity ?? null, test: !!sub.test, controlled_test: !!sub.controlled_test, occurred_at: now, kind_detail: (meta as any).post_purchase ? 'post_purchase' : 'renewal',
  })
  const event_items = lines.map(l => ({ sku: l.sku, qty: l.qty, unit_minor: l.unit_minor, title: titleOf(l), kind: l.kind, ...(l.addon_id ? { addon_id: l.addon_id } : {}), recurring: !metaExtra.post_purchase }))
  return { ...order, metadata: { dr: meta }, event_items }
}

// ---------- payment method update ----------
export async function paymentMethodSetup(container: any, sub: any) {
  if (sub.payment_provider === 'manual_test') return { provider: 'manual_test', client_secret: `manual_test:ok:setup_${sub.id}` }
  if (sub.payment_provider === 'stripe') {
    const key = process.env.STRIPE_API_KEY
    if (!key) throw new DrError('provider_not_configured', 'Stripe is not configured', 503)
    const stripe = await stripeClient()
    let customer = sub.provider_customer_ref || String(sub.payment_method_ref).split('|')[0]
    if (!customer) customer = (await stripe.customers.create({ email: sub.email, metadata: { subscription_id: sub.id } })).id
    const si = await stripe.setupIntents.create({ customer, usage: 'off_session', automatic_payment_methods: { enabled: true } })
    return { provider: 'stripe', client_secret: si.client_secret ?? undefined, publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || undefined }
  }
  if (sub.payment_provider === 'paypal') {
    const t = await paypalApi('/v3/vault/setup-tokens', { method: 'POST', body: { payment_source: { paypal: { usage_type: 'MERCHANT', usage_pattern: 'SUBSCRIPTION_POSTPAID', experience_context: { return_url: process.env.PAYPAL_RETURN_URL ?? 'https://ritora.shop/account', cancel_url: process.env.PAYPAL_RETURN_URL ?? 'https://ritora.shop/account' } } } } })
    return { provider: 'paypal', approval_url: t.links?.find((l: any) => l.rel === 'approve')?.href }
  }
  if (sub.payment_provider === 'airwallex') {
    const it = await awxCreateIntent({ amount_minor: 100, currency: 'EUR', request_id: `setup:${sub.id}:${Date.now()}`, merchant_order_id: `setup:${sub.id}`, customer_id: String(sub.payment_method_ref).replace(/^awx:/, '').split('|')[0] })
    return { provider: 'airwallex', client_secret: it.client_secret, intent_id: it.id }
  }
  throw new DrError('provider_unknown', 'unknown provider')
}
