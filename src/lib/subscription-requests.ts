/**
 * Member-portal management requests (module `dr_subscription_request`, contract contracts/subscription-requests.ts).
 *
 * The customer submits; the team applies or rejects in the admin API. Nothing here changes a subscription on submit,
 * EXCEPT a `cancel` request, which moves the subscription to `cancel_requested` at once: the renewal job only charges
 * active / past_due / paused subscriptions, so automatic charges stop immediately while the team checks operational
 * details (an order already processed or shipped) before applying (→ cancelled) or rejecting (→ previous status).
 *
 * Applying reuses the subscription module's own command path (`runCommand`) so the same rules, idempotency and lifecycle
 * events apply as everywhere else. Types the subscription record cannot express yet (add-on lines) are completed as an
 * explicit, confirmed manual change.
 */
import type { CancelReason, SubscriptionCommand } from '../../contracts/subscription'
import {
  CANCELLATION_REASONS, DEFAULT_RETENTION_CONFIG, QUANTITY_OPTIONS, SUBSCRIPTION_REQUEST_TYPES,
  type CancellationReason, type ProductKey, type RetentionAlternative, type RetentionConfig, type SubscriptionRequestPayload, type SubscriptionRequestType,
} from '../../contracts/subscription-requests'
import { DEFAULT_BRAND } from './brand'
import { FORMULA_SKUS, complementaryPackItems, formulaOfSku, isComplementaryPack, packLeadProduct } from '../../contracts/offer'
import { DrError, addDays } from './offers'
import { stripeClient } from './payments/gateway'
import { runCommand, toDto } from './subscriptions'

const reqSvc = (c: any): any => c.resolve('dr_subscription_request')
const subSvc = (c: any): any => c.resolve('dr_subscription')

/** Status a subscription takes the moment a cancellation is requested. Never charged by the renewal job. */
export const CANCEL_REQUESTED = 'cancel_requested'
/** Types whose application the subscription record cannot express yet (add-on lines): the team makes the change and confirms. */
export const MANUAL_TYPES: ReadonlySet<SubscriptionRequestType> = new Set(['add_product', 'remove_product', 'add_shipping_protection', 'remove_shipping_protection'])
const ENDED = new Set(['cancelled', 'expired'])
const MAX_COMMENT = 1000

// ---------- subscription shape helpers (tolerant of the `lines` record from the add-on sprint) ----------
interface Line { sku: string; qty: number; kind?: string; addon_id?: string }
function linesOf(sub: any): Line[] {
  if (Array.isArray(sub?.lines) && sub.lines.length) return sub.lines
  return (sub?.items ?? []).map((i: any) => ({ sku: i.sku, qty: i.qty, kind: 'pack' }))
}
const packLines = (sub: any) => linesOf(sub).filter(l => (l.kind ?? 'pack') === 'pack')
export function productOfSku(sku: string): ProductKey | null {
  return formulaOfSku(sku)?.product ?? null
}
/** The product's SKU in the formula generation of the subscription's pack (F1 subscriptions stay F1). */
export function skuFor(product: ProductKey, sub: any): string {
  const gen = packLines(sub).map(l => formulaOfSku(l.sku)?.generation).find(Boolean) ?? 1
  return FORMULA_SKUS[product][gen]
}
/** The product of the pack: the single product, or the LEAD product of a complementary pack (v7: 2 Vesper + 1 Baseline →
 *  relax); null for the routine (one of each) or no pouch. */
export function packProduct(sub: any): ProductKey | null {
  return packLeadProduct(packLines(sub))
}
export const packQty = (sub: any) => packLines(sub).reduce((n, l) => n + l.qty, 0)
/**
 * The pack items a quantity / product change asks for, keeping the subscription's COMPOSITION: a complementary pack (v7) stays
 * complementary (quantity 3 of Vesper → 2 Vesper + 1 Baseline), a single-product pack (v6 and older) stays single-product.
 * The swap command then prices it from the published bundle with exactly these items.
 */
export function packItemsFor(sub: any, product: ProductKey, qty: number): { sku: string; qty: number }[] {
  const gen = packLines(sub).map(l => formulaOfSku(l.sku)?.generation).find(Boolean) ?? 1
  if (isComplementaryPack(packLines(sub))) { const items = complementaryPackItems(product, qty, gen); if (items) return items }
  return [{ sku: FORMULA_SKUS[product][gen], qty }]
}
const hasAddonProduct = (sub: any, p: ProductKey) => linesOf(sub).some(l => l.kind === 'addon' && productOfSku(l.sku) === p)
const hasProtection = (sub: any) => linesOf(sub).some(l => l.kind === 'protection' || l.addon_id === 'shipping-protection' || l.sku === 'RIT-SHIP-PROTECT')

const itemsKey = (items: { sku: string; qty: number }[]) => items.map(i => `${i.sku}x${i.qty}`).sort().join('+')
/** Real renewal price for a pack of exactly these items (one SKU or a complementary pack), from the published offers. */
export function renewalPriceFor(offers: any[], items: { sku: string; qty: number }[]): number | undefined {
  const want = itemsKey(items)
  for (const o of offers) for (const t of o.tiers ?? []) {
    const r = t.subscription?.renewal
    if (r && itemsKey(r.items) === want) return r.price_minor
  }
  return undefined
}

/** Every non-retired offer version, newest first: a retention price is the newest published bundle with exactly the pack's
 *  items, so a single-product (v6) or Formula 1 subscription still finds its own bundle after v7 (complementary packs). */
async function currentOffers(container: any): Promise<any[]> {
  const recs = await container.resolve('dr_offer').listOfferVersionRecords({ brand: DEFAULT_BRAND })
  return recs.filter((r: any) => r.status !== 'retired').sort((a: any, b: any) => b.version - a.version).map((r: any) => r.data)
}

// ---------- retention configuration ----------
const isPosInt = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max
export function validateRetentionConfig(c: RetentionConfig): string[] {
  const errs: string[] = []
  if (!c || typeof c !== 'object') return ['config must be an object']
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.support_email ?? ''))) errs.push('support_email must be an email')
  const d = c.discount
  if (!d || typeof d.enabled !== 'boolean') errs.push('discount.enabled must be boolean')
  else {
    if (!isPosInt(d.percent, 50)) errs.push('discount.percent must be an integer 1..50')
    if (!isPosInt(d.cycles, 12)) errs.push('discount.cycles must be an integer 1..12')
  }
  const list = (k: 'delay_days_options' | 'pause_days_options' | 'frequency_options_days', min: number, max: number) => {
    const v = c[k]
    if (!Array.isArray(v) || !v.length || v.length > 6 || v.some(n => !Number.isInteger(n) || n < min || n > max)) errs.push(`${k} must be 1..6 integers in ${min}..${max}`)
  }
  list('delay_days_options', 1, 60); list('pause_days_options', 7, 90); list('frequency_options_days', 28, 120)
  if (!isPosInt(c.price_hold_days, 730)) errs.push('price_hold_days must be an integer 1..730')
  const ro = c.reason_order
  if (!Array.isArray(ro) || !ro.length || ro.some(r => !CANCELLATION_REASONS.includes(r)) || new Set(ro).size !== ro.length) errs.push('reason_order must list known reasons, once each')
  const allowed = new Set(['smaller_pack', 'one_pouch', 'discount', 'skip_next', 'delay_next', 'swap_product', 'pause', 'pause_price_hold', 'change_address', 'support', 'comment'])
  for (const r of CANCELLATION_REASONS) {
    const v = c.reasons?.[r]
    if (!Array.isArray(v) || v.some(a => !allowed.has(a))) errs.push(`reasons.${r} must list known alternatives`)
  }
  return errs
}

export async function loadRetentionConfig(container: any): Promise<RetentionConfig> {
  const [row] = await reqSvc(container).listDrRetentionConfigs({ brand: DEFAULT_BRAND })
  const d = structuredClone(DEFAULT_RETENTION_CONFIG)
  if (!row) return d
  // a row stored before a reason / field existed keeps working: missing keys come from the defaults
  return { ...d, ...row.data, discount: { ...d.discount, ...(row.data?.discount ?? {}) }, reasons: { ...d.reasons, ...(row.data?.reasons ?? {}) }, version: row.version }
}

/** Admin edit: merges the patch over the current config, validates, stores version + 1. */
export async function saveRetentionConfig(container: any, patch: Partial<RetentionConfig>, actor?: string): Promise<RetentionConfig> {
  const cur = await loadRetentionConfig(container)
  const next: RetentionConfig = {
    ...cur, ...patch, brand: 'ritora', version: cur.version + 1,
    discount: { ...cur.discount, ...(patch.discount ?? {}) }, reasons: { ...cur.reasons, ...(patch.reasons ?? {}) },
  }
  const errs = validateRetentionConfig(next)
  if (errs.length) throw new DrError('invalid_retention_config', errs.join('; '), 422)
  const s = reqSvc(container)
  const [row] = await s.listDrRetentionConfigs({ brand: DEFAULT_BRAND })
  if (row) await s.updateDrRetentionConfigs({ id: row.id, version: next.version, data: next, updated_by: actor ?? null })
  else await s.createDrRetentionConfigs({ brand: DEFAULT_BRAND, version: next.version, data: next, updated_by: actor ?? null })
  return next
}

// ---------- retention alternatives (pure) ----------
/** Tailored alternatives for a cancellation reason, from configuration + the subscription's real offer prices. */
export function retentionAlternatives(sub: any, reason: CancellationReason, cfg: RetentionConfig, offers: any[]): RetentionAlternative[] {
  const ids = cfg.reasons[reason] ?? []
  const product = packProduct(sub)
  const qty = packQty(sub)
  const out: RetentionAlternative[] = []
  for (const id of ids) {
    if (id === 'one_pouch') {
      if (!product || qty <= 1) continue
      out.push({ alternative_id: id, request: { type: 'change_quantity', payload: { quantity: 1 } }, renewal_price_minor: renewalPriceFor(offers, packItemsFor(sub, product, 1)) })
    } else if (id === 'pause_price_hold') {
      if (sub.status !== 'active') continue
      out.push({ alternative_id: id, request: { type: 'pause', payload: { days: cfg.pause_days_options[cfg.pause_days_options.length - 1] } }, options_days: [...cfg.pause_days_options], price_hold_days: cfg.price_hold_days })
    } else if (id === 'change_address') {
      // informational: the address is changed in the portal (subscription command update_address) or by support
      out.push({ alternative_id: id, request: null, support_email: cfg.support_email })
    } else if (id === 'smaller_pack') {
      const smaller = [...QUANTITY_OPTIONS].reverse().find(q => q < qty)
      if (!smaller || !product) continue
      out.push({ alternative_id: id, request: { type: 'change_quantity', payload: { quantity: smaller } }, renewal_price_minor: renewalPriceFor(offers, packItemsFor(sub, product, smaller)) })
    } else if (id === 'discount') {
      if (!cfg.discount.enabled) continue
      out.push({ alternative_id: id, request: { type: 'retention_discount', payload: { discount_percent: cfg.discount.percent, cycles: cfg.discount.cycles } }, discount_percent: cfg.discount.percent, cycles: cfg.discount.cycles, guarantee_unchanged: true })
    } else if (id === 'skip_next') {
      if (sub.status !== 'active' || !sub.next_charge_at) continue
      out.push({ alternative_id: id, request: { type: 'skip_next', payload: {} } })
    } else if (id === 'delay_next') {
      if (!sub.next_charge_at) continue
      const days = cfg.delay_days_options
      out.push({ alternative_id: id, request: { type: 'delay_next', payload: { days: days[Math.min(1, days.length - 1)] } }, options_days: [...days] })
    } else if (id === 'swap_product') {
      if (!product) continue
      const other: ProductKey = product === 'relax' ? 'metabolism' : 'relax'
      out.push({ alternative_id: id, request: { type: 'swap_product', payload: { product: other } }, renewal_price_minor: renewalPriceFor(offers, packItemsFor(sub, other, qty)) })
    } else if (id === 'pause') {
      if (sub.status !== 'active') continue
      out.push({ alternative_id: id, request: { type: 'pause', payload: { days: cfg.pause_days_options[0] } }, options_days: [...cfg.pause_days_options] })
    } else if (id === 'support') out.push({ alternative_id: id, request: null, support_email: cfg.support_email })
    else if (id === 'comment') out.push({ alternative_id: id, request: null })
  }
  return out
}

// ---------- validation (pure) ----------
export interface RequestInput {
  subscription_id: string
  type: SubscriptionRequestType
  payload?: SubscriptionRequestPayload
  reason?: CancellationReason | null
  alternative?: string | null
  comment?: string | null
}

/** Validates a customer request against the subscription + configuration; returns the normalized payload. Throws DrError. */
export function validateRequest(sub: any, input: RequestInput, cfg: RetentionConfig): SubscriptionRequestPayload {
  const t = input.type
  const p = input.payload ?? {}
  const bad = (code: string, msg: string, status = 422): never => { throw new DrError(code, msg, status) }
  if (!SUBSCRIPTION_REQUEST_TYPES.includes(t)) bad('invalid_request_type', `unknown request type ${t}`)
  if (ENDED.has(sub.status)) bad('subscription_ended', 'subscription is cancelled', 409)
  if (sub.status === CANCEL_REQUESTED) bad('cancellation_pending', 'a cancellation is already being reviewed', 409)
  if (input.reason != null && !CANCELLATION_REASONS.includes(input.reason)) bad('invalid_reason', 'unknown cancellation reason')
  if (input.comment != null && String(input.comment).length > MAX_COMMENT) bad('comment_too_long', `max ${MAX_COMMENT} characters`)
  if (input.alternative != null) {
    // A retention alternative must be one the configuration offers for that reason, and must match the request type.
    if (!input.reason) bad('reason_required', 'an alternative needs the cancellation reason')
    const alt = retentionAlternatives(sub, input.reason!, cfg, []).find(a => a.alternative_id === input.alternative)
    if (!alt?.request || alt.request.type !== t) bad('alternative_not_offered', 'this alternative is not offered for that reason')
  }
  const product = packProduct(sub)
  const isProduct = (x: unknown): x is ProductKey => x === 'relax' || x === 'metabolism'
  switch (t) {
    case 'skip_next':
      if (sub.status !== 'active' || !sub.next_charge_at) bad('invalid_state', 'only an active subscription with a next delivery can skip', 409)
      return {}
    case 'delay_next':
      if (!sub.next_charge_at) bad('invalid_state', 'no next delivery to delay', 409)
      if (!cfg.delay_days_options.includes(p.days as number)) bad('invalid_days', `days must be one of ${cfg.delay_days_options.join(', ')}`)
      return { days: p.days }
    case 'pause':
      if (sub.status !== 'active') bad('invalid_state', 'only an active subscription can be paused', 409)
      if (!cfg.pause_days_options.includes(p.days as number)) bad('invalid_days', `days must be one of ${cfg.pause_days_options.join(', ')}`)
      return { days: p.days }
    case 'change_frequency':
      if (!cfg.frequency_options_days.includes(p.cadence_days as number)) bad('invalid_cadence', `cadence must be one of ${cfg.frequency_options_days.join(', ')}`)
      if (p.cadence_days === sub.cadence_days) bad('no_change', 'that is already the delivery frequency')
      return { cadence_days: p.cadence_days }
    case 'change_quantity':
      if (!product) bad('not_supported', 'quantity changes apply to single-product subscriptions', 409)
      if (!(QUANTITY_OPTIONS as readonly number[]).includes(p.quantity as number)) bad('invalid_quantity', 'quantity must be 1, 3 or 5')
      if (p.quantity === packQty(sub)) bad('no_change', 'that is already the quantity')
      return { quantity: p.quantity }
    case 'swap_product':
      if (!product) bad('not_supported', 'swaps apply to single-product subscriptions', 409)
      if (!isProduct(p.product)) bad('invalid_product', 'product must be relax or metabolism')
      if (p.product === product) bad('no_change', 'that is already the product')
      return { product: p.product }
    case 'add_product':
      if (!isProduct(p.product)) bad('invalid_product', 'product must be relax or metabolism')
      if (p.product === product || hasAddonProduct(sub, p.product as ProductKey)) bad('no_change', 'that product is already in the subscription')
      return { product: p.product }
    case 'remove_product':
      if (!isProduct(p.product)) bad('invalid_product', 'product must be relax or metabolism')
      if (!hasAddonProduct(sub, p.product as ProductKey)) bad('no_change', 'that product is not an add-on of this subscription (cancel to stop the main product)')
      return { product: p.product }
    case 'add_shipping_protection':
      if (hasProtection(sub)) bad('no_change', 'shipping protection is already active')
      return {}
    case 'remove_shipping_protection':
      if (!hasProtection(sub)) bad('no_change', 'shipping protection is not active')
      return {}
    case 'retention_discount':
      // Never trust client values: only as the configured alternative, with the configured percent + cycles.
      if (input.alternative !== 'discount' || !cfg.discount.enabled) bad('alternative_not_offered', 'discount is only available as a retention alternative')
      return { discount_percent: cfg.discount.percent, cycles: cfg.discount.cycles }
    case 'cancel':
      if (!input.reason) bad('reason_required', 'a cancellation reason is required')
      return {}
  }
  return bad('invalid_request_type', 'unknown request type')
}

// ---------- DTOs ----------
const iso = (d: any) => (d ? new Date(d).toISOString() : null)
export function adminDto(r: any) {
  return {
    id: r.id, subscription_id: r.subscription_id, customer_id: r.customer_id, email: r.email, type: r.type, payload: r.payload ?? {},
    reason: r.reason ?? null, alternative: r.alternative ?? null, comment: r.comment ?? null, status: r.status, notes: r.notes ?? null,
    customer_note: r.customer_note ?? null, previous_status: r.previous_status ?? null, result: r.result ?? null,
    resolved_at: iso(r.resolved_at), resolved_by: r.resolved_by ?? null, created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  }
}
/** What the customer sees: no team notes, no internal bookkeeping. */
export function storeDto(r: any) {
  const { notes: _n, previous_status: _p, result: _r, resolved_by: _b, customer_id: _c, ...rest } = adminDto(r)
  return rest
}

// ---------- store: create + list ----------
export async function createRequest(container: any, sub: any, input: RequestInput, idemKey: string, now = new Date()) {
  if (!idemKey || idemKey.length < 8) throw new DrError('idempotency_key_required', 'Idempotency-Key header required', 400)
  const s = reqSvc(container)
  const [seen] = await s.listDrSubscriptionRequests({ subscription_id: sub.id, idempotency_key: idemKey })
  if (seen) return { request: storeDto(seen), subscription: toDto((await subSvc(container).listDrSubscriptions({ id: sub.id }))[0]), duplicate: true }
  const cfg = await loadRetentionConfig(container)
  const payload = validateRequest(sub, input, cfg)
  // One open request per type and subscription: an identical submit returns the one under review, a different one waits for it.
  const [open] = await s.listDrSubscriptionRequests({ subscription_id: sub.id, type: input.type, status: 'pending' })
  if (open) {
    if (JSON.stringify(open.payload ?? {}) === JSON.stringify(payload)) return { request: storeDto(open), subscription: toDto(sub), duplicate: true }
    throw new DrError('request_pending', 'a request of this type is already being reviewed', 409)
  }
  const created = await s.createDrSubscriptionRequests({
    brand: sub.brand ?? DEFAULT_BRAND, subscription_id: sub.id, customer_id: sub.customer_id ?? '', email: sub.email, type: input.type, payload,
    reason: input.reason ?? null, alternative: input.alternative ?? null, comment: input.comment ? String(input.comment).slice(0, MAX_COMMENT) : null,
    status: 'pending', idempotency_key: idemKey, previous_status: input.type === 'cancel' ? sub.status : null,
  })
  let updated = sub
  if (input.type === 'cancel') updated = await stopCharges(container, sub, now)
  return { request: storeDto(created), subscription: toDto(updated) }
}

/** Cancellation requested: no further automatic charge from this moment (renewal job skips `cancel_requested`). */
async function stopCharges(container: any, sub: any, _now: Date) {
  const patch: Record<string, unknown> = { id: sub.id, status: CANCEL_REQUESTED }
  if (sub.payment_action?.intent_id) {
    // A renewal awaiting customer authentication must not complete after the customer asked to cancel.
    await voidPendingIntent(sub.payment_action)
    patch.payment_action = null
  }
  return subSvc(container).updateDrSubscriptions(patch)
}

async function voidPendingIntent(a: { provider?: string; intent_id?: string }) {
  if (a.provider !== 'stripe' || !a.intent_id) return
  try {
    await (await stripeClient()).paymentIntents.cancel(a.intent_id)
  } catch (e: any) {
    if (!/canceled|succeeded/i.test(String(e?.message))) console.warn('[sub-requests] could not cancel pending intent', a.intent_id, e?.message)
  }
}

export async function listRequestsForCustomer(container: any, who: { id?: string; email?: string }) {
  const filters: any = who.id ? { customer_id: who.id } : { email: who.email }
  const rows = await reqSvc(container).listDrSubscriptionRequests(filters, { order: { created_at: 'DESC' }, take: 100 })
  return rows.map(storeDto)
}

export async function retentionFor(container: any, sub: any, reason: CancellationReason) {
  if (!CANCELLATION_REASONS.includes(reason)) throw new DrError('invalid_reason', 'unknown cancellation reason')
  const cfg = await loadRetentionConfig(container)
  return {
    alternatives: retentionAlternatives(sub, reason, cfg, await currentOffers(container)),
    config: { support_email: cfg.support_email, delay_days_options: cfg.delay_days_options, pause_days_options: cfg.pause_days_options, frequency_options_days: cfg.frequency_options_days,
      price_hold_days: cfg.price_hold_days, reason_order: cfg.reason_order, quantity_options: [...QUANTITY_OPTIONS] },
  }
}

// ---------- admin: list / view / apply / reject ----------
export async function listRequestsAdmin(container: any, q: { status?: string; type?: string; subscription_id?: string; email?: string; limit?: number; offset?: number }) {
  const filters: any = {}
  if (q.status) filters.status = q.status.split(',')
  if (q.type) filters.type = q.type.split(',')
  if (q.subscription_id) filters.subscription_id = q.subscription_id
  if (q.email) filters.email = q.email.toLowerCase()
  const take = Math.min(Math.max(Number(q.limit) || 50, 1), 200)
  const skip = Math.max(Number(q.offset) || 0, 0)
  const [rows, count] = await reqSvc(container).listAndCountDrSubscriptionRequests(filters, { order: { created_at: 'DESC' }, take, skip })
  return { requests: rows.map(adminDto), count, limit: take, offset: skip }
}

async function loadPair(container: any, id: string) {
  const [r] = await reqSvc(container).listDrSubscriptionRequests({ id })
  if (!r) throw new DrError('request_not_found', 'request not found', 404)
  const [sub] = await subSvc(container).listDrSubscriptions({ id: r.subscription_id })
  if (!sub) throw new DrError('subscription_not_found', 'subscription not found', 404)
  return { r, sub }
}

export async function getRequestAdmin(container: any, id: string) {
  const { r, sub } = await loadPair(container, id)
  return { request: adminDto(r), subscription: toDto(sub) }
}

const CANCEL_REASON_MAP: Record<CancellationReason, CancelReason> = {
  too_expensive: 'too_expensive', too_much_product: 'too_much_product', not_satisfied: 'no_results', temporary: 'moving_or_travel', delivery_issues: 'other', other: 'other',
  travelling: 'moving_or_travel', not_noticed: 'no_results', try_other: 'taste_or_format', moving: 'moving_or_travel', still_cancel: 'other',
}

/** The subscription command that applies a request, or null for a manual type. */
export function commandFor(r: { type: SubscriptionRequestType; payload: SubscriptionRequestPayload; reason?: string | null; comment?: string | null }, sub: any, now: Date): SubscriptionCommand | null {
  const p = r.payload ?? {}
  switch (r.type) {
    case 'skip_next': return { type: 'skip_next' }
    case 'delay_next': return { type: 'reschedule', next_charge_at: addDays(new Date(sub.next_charge_at ?? now), p.days!).toISOString() }
    case 'pause': return { type: 'pause', until: addDays(now, p.days!).toISOString() }
    case 'change_frequency': return { type: 'change_cadence', cadence_days: p.cadence_days! }
    case 'change_quantity': return { type: 'swap', items: packItemsFor(sub, packProduct(sub)!, p.quantity!) }
    case 'swap_product': return { type: 'swap', items: packItemsFor(sub, p.product!, packQty(sub)) }
    case 'cancel': return { type: 'cancel', reason: CANCEL_REASON_MAP[(r.reason ?? 'other') as CancellationReason] ?? 'other', comment: r.comment ?? undefined }
    default: return null
  }
}

export async function applyRequest(container: any, id: string, opts: { notes?: string; customer_note?: string; confirm_manual?: boolean; actor?: string }, now = new Date()) {
  const { r, sub } = await loadPair(container, id)
  if (r.status !== 'pending') throw new DrError('request_resolved', `request is already ${r.status}`, 409)
  if (r.type !== 'cancel' && (ENDED.has(sub.status) || sub.status === CANCEL_REQUESTED)) throw new DrError('subscription_ended', 'the subscription is cancelled or a cancellation is pending — reject this request', 409)
  let result: Record<string, unknown>
  let subOut = sub
  if (MANUAL_TYPES.has(r.type)) {
    // Add-on lines are not on this subscription record: the team makes the change and confirms it explicitly.
    if (opts.confirm_manual !== true) throw new DrError('manual_change_required', 'this change is made by the team; resend with confirm_manual: true once it is done', 409)
    result = { applied: 'manual' }
  } else if (r.type === 'retention_discount') {
    const pct = Number(r.payload?.discount_percent); const cycles = Number(r.payload?.cycles ?? 1)
    subOut = await subSvc(container).updateDrSubscriptions({ id: sub.id, next_discount_percent: pct })
    result = { applied: 'discount', discount_percent: pct, cycles, cycles_remaining: cycles - 1, next_for_renewal_index: sub.renewal_index + 1 }
  } else {
    const cmd = commandFor(r, sub, now)!
    const out: any = await runCommand(container, sub, cmd, `request:${r.id}`, now)
    subOut = (await subSvc(container).listDrSubscriptions({ id: sub.id }))[0] ?? subOut
    result = { applied: 'command', command: cmd, subscription_status: out?.subscription?.status ?? subOut.status }
    if (r.alternative === 'pause_price_hold') {
      // Price hold: a pause never changes the subscription's renewal price (renewal_price_minor / lines are untouched by the
      // pause command), so the price is held; the commitment is recorded for the team / support with its end date.
      const days = (await loadRetentionConfig(container)).price_hold_days
      result = { ...result, price_hold_days: days, price_held_until: addDays(now, days).toISOString(), renewal_price_minor: subOut.renewal_price_minor }
    }
  }
  const updated = await reqSvc(container).updateDrSubscriptionRequests({
    id: r.id, status: 'completed', result, resolved_at: now, resolved_by: opts.actor ?? null,
    notes: opts.notes ?? r.notes ?? null, customer_note: opts.customer_note ?? r.customer_note ?? null,
  })
  return { request: adminDto(updated), subscription: toDto(subOut) }
}

export async function rejectRequest(container: any, id: string, opts: { notes?: string; customer_note?: string; actor?: string }, now = new Date()) {
  const { r, sub } = await loadPair(container, id)
  if (r.status !== 'pending') throw new DrError('request_resolved', `request is already ${r.status}`, 409)
  let subOut = sub
  if (r.type === 'cancel' && sub.status === CANCEL_REQUESTED) {
    // Cancellation withdrawn (e.g. the customer changed their mind): restore the previous status, never charge in the past.
    const prev = r.previous_status && !ENDED.has(r.previous_status) && r.previous_status !== CANCEL_REQUESTED ? r.previous_status : 'active'
    const patch: Record<string, unknown> = { id: sub.id, status: prev }
    const due = sub.next_charge_at ? new Date(sub.next_charge_at) : null
    if (!due || due <= now) patch.next_charge_at = addDays(now, 1)
    subOut = await subSvc(container).updateDrSubscriptions(patch)
  }
  const updated = await reqSvc(container).updateDrSubscriptionRequests({
    id: r.id, status: 'rejected', resolved_at: now, resolved_by: opts.actor ?? null,
    notes: opts.notes ?? r.notes ?? null, customer_note: opts.customer_note ?? r.customer_note ?? null,
  })
  return { request: adminDto(updated), subscription: toDto(subOut) }
}

/**
 * A retention discount for N cycles: the subscription carries one `next_discount_percent` (consumed by the next renewal).
 * After each renewal this re-arms it until the cycles are used. Idempotent per renewal index.
 */
export async function carryRetentionDiscounts(container: any): Promise<string[]> {
  const s = reqSvc(container)
  const rows = await s.listDrSubscriptionRequests({ type: 'retention_discount', status: 'completed' })
  const touched: string[] = []
  for (const r of rows) {
    const res = r.result ?? {}
    if (!(Number(res.cycles_remaining) > 0)) continue
    const [sub] = await subSvc(container).listDrSubscriptions({ id: r.subscription_id })
    if (!sub || sub.status !== 'active' && sub.status !== 'paused') continue
    if (sub.renewal_index < Number(res.next_for_renewal_index) || sub.next_discount_percent != null) continue
    await subSvc(container).updateDrSubscriptions({ id: sub.id, next_discount_percent: Number(res.discount_percent) })
    await s.updateDrSubscriptionRequests({ id: r.id, result: { ...res, cycles_remaining: Number(res.cycles_remaining) - 1, next_for_renewal_index: sub.renewal_index + 1 } })
    touched.push(sub.id)
  }
  return touched
}
