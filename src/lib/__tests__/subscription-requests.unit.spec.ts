import offersJson from '../../../contracts/provisional-offers.json'
import { DEFAULT_RETENTION_CONFIG, type RetentionConfig } from '../../../contracts/subscription-requests'
import { runRenewals } from '../subscriptions'
import {
  CANCEL_REQUESTED, commandFor, packProduct, packQty, renewalPriceFor, retentionAlternatives, storeDto, validateRequest, validateRetentionConfig,
} from '../subscription-requests'

// served (Formula 2) + Formula 1 versions: F1 subscriptions are priced from their own F1 offers
const offers = [...(offersJson as any).offers, ...(offersJson as any).formula1_offers]
const cfg = (): RetentionConfig => structuredClone(DEFAULT_RETENTION_CONFIG)
const sub = (over: Record<string, unknown> = {}) => ({
  id: 'drsub_1', status: 'active', email: 'a@example.com', customer_id: 'cus_1', cadence_days: 28, renewal_index: 2,
  next_charge_at: new Date(Date.now() + 10 * 86400000).toISOString(), items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3 }], ...over,
})
const code = (fn: () => unknown) => { try { fn(); return 'ok' } catch (e: any) { return e.code } }

describe('subscription requests — pure rules', () => {
  it('reads pack product + quantity from items, and from add-on `lines` when present', () => {
    expect([packProduct(sub()), packQty(sub())]).toEqual(['relax', 3])
    const withLines = sub({ lines: [{ sku: 'RIT-METAB-POUCH-30', qty: 5, kind: 'pack' }, { sku: 'RIT-RELAX-POUCH-30', qty: 1, kind: 'addon', addon_id: 'complement-relax' }] })
    expect([packProduct(withLines), packQty(withLines)]).toEqual(['metabolism', 5])
    expect(packProduct(sub({ items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }, { sku: 'RIT-METAB-POUCH-30', qty: 1 }] }))).toBeNull()
  })

  it('renewal prices come from the published offers', () => {
    expect(renewalPriceFor(offers, [{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }])).toBe(3799)
    expect(renewalPriceFor(offers, [{ sku: 'RIT-METAB-POUCH-30', qty: 5 }])).toBe(9999)
    expect(renewalPriceFor(offers, [{ sku: 'RIT-METAB-POUCH-30', qty: 7 }])).toBeUndefined()
  })

  it('spec §12 cancel flow defaults: one fix per reason, in the spec order', () => {
    const c = cfg()
    expect(c.reason_order).toEqual(['too_much_product', 'too_expensive', 'travelling', 'not_noticed', 'try_other', 'moving', 'still_cancel'])
    expect(c.discount).toEqual({ enabled: true, percent: 50, cycles: 1 })
    expect(c.pause_days_options).toEqual([30, 60, 90]); expect(c.frequency_options_days).toContain(56); expect(c.price_hold_days).toBe(365)
    const alt = (r: any, s = sub()) => retentionAlternatives(s, r, c, offers)
    // too much product → skip next box (price stays)
    expect(alt('too_much_product')).toEqual([{ alternative_id: 'skip_next', request: { type: 'skip_next', payload: {} } }])
    // too expensive → drop to 1 pouch, at the real 1-pouch renewal price; nothing to offer on a 1-pouch subscription
    expect(alt('too_expensive')).toEqual([{ alternative_id: 'one_pouch', request: { type: 'change_quantity', payload: { quantity: 1 } }, renewal_price_minor: 3799 }])
    expect(alt('too_expensive', sub({ items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 5 }] }))[0].request).toEqual({ type: 'change_quantity', payload: { quantity: 1 } })
    expect(alt('too_expensive', sub({ items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }] }))).toEqual([])
    // travelling → pause 30 / 60 / 90 days
    expect(alt('travelling')).toEqual([{ alternative_id: 'pause', request: { type: 'pause', payload: { days: 30 } }, options_days: [30, 60, 90] }])
    // haven't noticed anything → one cycle at 50 %, guarantee unchanged
    expect(alt('not_noticed')).toEqual([{ alternative_id: 'discount', request: { type: 'retention_discount', payload: { discount_percent: 50, cycles: 1 } }, discount_percent: 50, cycles: 1, guarantee_unchanged: true }])
    // want to try the other one → swap protocol, same quantity, real renewal price
    expect(alt('try_other')[0]).toMatchObject({ alternative_id: 'swap_product', request: { type: 'swap_product', payload: { product: 'metabolism' } }, renewal_price_minor: 6999 })
    // moving → change the address (portal / support), nothing submitted from the cancel screen
    expect(alt('moving')).toEqual([{ alternative_id: 'change_address', request: null, support_email: 'info@ritora.shop' }])
    // still cancel → pause instead, price held a year (the cancel request itself stays available: "Cancel anyway")
    expect(alt('still_cancel')).toEqual([{ alternative_id: 'pause_price_hold', request: { type: 'pause', payload: { days: 90 } }, options_days: [30, 60, 90], price_hold_days: 365 }])
    expect(alt('still_cancel', sub({ status: 'paused' }))).toEqual([])
  })

  it('original reason keys keep working, and the mapping stays configurable', () => {
    const ids = (r: any, s = sub(), c = cfg()) => retentionAlternatives(s, r, c, offers).map(a => a.alternative_id)
    const legacy = cfg(); legacy.reasons.too_expensive = ['smaller_pack', 'discount']; legacy.reasons.too_much_product = ['skip_next', 'delay_next']
    expect(ids('too_expensive', sub(), legacy)).toEqual(['smaller_pack', 'discount'])
    expect(retentionAlternatives(sub(), 'too_expensive', legacy, offers)[0]).toMatchObject({ request: { type: 'change_quantity', payload: { quantity: 1 } }, renewal_price_minor: 3799 })
    expect(ids('too_expensive', sub({ items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }] }), legacy)).toEqual(['discount']) // nothing smaller than 1
    const noDiscount = cfg(); noDiscount.discount.enabled = false
    expect(ids('not_noticed', sub(), noDiscount)).toEqual([])
    expect(ids('too_much_product', sub(), legacy)).toEqual(['skip_next', 'delay_next'])
    expect(retentionAlternatives(sub(), 'not_satisfied', cfg(), offers)[0]).toMatchObject({ alternative_id: 'swap_product', request: { type: 'swap_product', payload: { product: 'metabolism' } }, renewal_price_minor: 6999 })
    expect(ids('temporary')).toEqual(['pause'])
    expect(retentionAlternatives(sub(), 'delivery_issues', cfg(), offers)[0]).toMatchObject({ alternative_id: 'support', request: null, support_email: 'info@ritora.shop' })
    expect(ids('other')).toEqual(['comment'])
    const custom = cfg(); custom.reasons.temporary = ['pause', 'skip_next']
    expect(ids('temporary', sub(), custom)).toEqual(['pause', 'skip_next'])
  })

  it('validates requests: options from config, no-ops, state, and retention-only discount with server values', () => {
    const v = (input: any, s = sub()) => code(() => validateRequest(s, { subscription_id: 'drsub_1', ...input }, cfg()))
    expect(v({ type: 'skip_next' })).toBe('ok')
    expect(v({ type: 'delay_next', payload: { days: 14 } })).toBe('ok')
    expect(v({ type: 'delay_next', payload: { days: 200 } })).toBe('invalid_days')
    expect(v({ type: 'pause', payload: { days: 60 } })).toBe('ok')
    expect(v({ type: 'pause', payload: { days: 60 } }, sub({ status: 'paused' }))).toBe('invalid_state')
    expect(v({ type: 'change_frequency', payload: { cadence_days: 56 } })).toBe('ok')
    expect(v({ type: 'change_frequency', payload: { cadence_days: 28 } })).toBe('no_change')
    expect(v({ type: 'change_quantity', payload: { quantity: 5 } })).toBe('ok')
    expect(v({ type: 'change_quantity', payload: { quantity: 3 } })).toBe('no_change')
    expect(v({ type: 'change_quantity', payload: { quantity: 2 } })).toBe('invalid_quantity')
    expect(v({ type: 'swap_product', payload: { product: 'metabolism' } })).toBe('ok')
    expect(v({ type: 'swap_product', payload: { product: 'relax' } })).toBe('no_change')
    expect(v({ type: 'add_product', payload: { product: 'metabolism' } })).toBe('ok')
    expect(v({ type: 'remove_product', payload: { product: 'metabolism' } })).toBe('no_change')
    expect(v({ type: 'add_shipping_protection' })).toBe('ok')
    expect(v({ type: 'remove_shipping_protection' })).toBe('no_change')
    expect(v({ type: 'cancel' })).toBe('reason_required')
    expect(v({ type: 'cancel', reason: 'temporary' })).toBe('ok')
    expect(v({ type: 'cancel', reason: 'bored' })).toBe('invalid_reason')
    expect(v({ type: 'skip_next' }, sub({ status: 'cancelled' }))).toBe('subscription_ended')
    expect(v({ type: 'skip_next' }, sub({ status: CANCEL_REQUESTED }))).toBe('cancellation_pending')
    expect(v({ type: 'retention_discount', payload: { discount_percent: 90 } })).toBe('alternative_not_offered')
    const p = validateRequest(sub(), { subscription_id: 'drsub_1', type: 'retention_discount', reason: 'not_noticed', alternative: 'discount', payload: { discount_percent: 90, cycles: 9 } }, cfg())
    expect(p).toEqual({ discount_percent: 50, cycles: 1 }) // configured values, never the client's
    expect(v({ type: 'retention_discount', reason: 'too_expensive', alternative: 'discount' })).toBe('alternative_not_offered') // spec: too expensive → 1 pouch, not a discount
    expect(v({ type: 'change_quantity', payload: { quantity: 1 }, reason: 'too_expensive', alternative: 'one_pouch' })).toBe('ok')
    expect(v({ type: 'pause', payload: { days: 90 }, reason: 'still_cancel', alternative: 'pause_price_hold' })).toBe('ok')
    expect(v({ type: 'pause', payload: { days: 60 }, reason: 'travelling', alternative: 'pause' })).toBe('ok')
    for (const r of ['travelling', 'not_noticed', 'try_other', 'moving', 'still_cancel']) expect(v({ type: 'cancel', reason: r })).toBe('ok')
    expect(v({ type: 'pause', payload: { days: 30 }, reason: 'too_expensive', alternative: 'pause' })).toBe('alternative_not_offered')
    expect(v({ type: 'pause', payload: { days: 30 }, reason: 'temporary', alternative: 'pause' })).toBe('ok')
  })

  it('maps requests to the subscription commands that apply them', () => {
    const now = new Date('2026-12-06T10:00:00Z')
    const s = sub({ next_charge_at: '2026-12-20T10:00:00.000Z' })
    expect(commandFor({ type: 'delay_next', payload: { days: 14 } }, s, now)).toEqual({ type: 'reschedule', next_charge_at: '2027-01-03T10:00:00.000Z' })
    expect(commandFor({ type: 'pause', payload: { days: 30 } }, s, now)).toEqual({ type: 'pause', until: '2027-01-05T10:00:00.000Z' })
    expect(commandFor({ type: 'change_quantity', payload: { quantity: 5 } }, s, now)).toEqual({ type: 'swap', items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 5 }] })
    expect(commandFor({ type: 'swap_product', payload: { product: 'metabolism' } }, s, now)).toEqual({ type: 'swap', items: [{ sku: 'RIT-METAB-POUCH-30', qty: 3 }] })
    expect(commandFor({ type: 'cancel', payload: {}, reason: 'not_satisfied' }, s, now)).toMatchObject({ type: 'cancel', reason: 'no_results' })
    expect(commandFor({ type: 'cancel', payload: {}, reason: 'travelling' }, s, now)).toMatchObject({ reason: 'moving_or_travel' })
    expect(commandFor({ type: 'cancel', payload: {}, reason: 'not_noticed' }, s, now)).toMatchObject({ reason: 'no_results' })
    expect(commandFor({ type: 'cancel', payload: {}, reason: 'try_other' }, s, now)).toMatchObject({ reason: 'taste_or_format' })
    expect(commandFor({ type: 'cancel', payload: {}, reason: 'still_cancel' }, s, now)).toMatchObject({ reason: 'other' })
    expect(commandFor({ type: 'change_quantity', payload: { quantity: 1 } }, s, now)).toEqual({ type: 'swap', items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }] })
    expect(commandFor({ type: 'add_shipping_protection', payload: {} }, s, now)).toBeNull()
  })

  it('validates the admin-editable retention config', () => {
    expect(validateRetentionConfig(cfg())).toEqual([])
    const bad = cfg(); bad.discount.percent = 80; bad.pause_days_options = [200]; (bad.reasons as any).other = ['free_money']
    expect(validateRetentionConfig(bad)).toHaveLength(3)
    const bad2 = cfg(); bad2.price_hold_days = 0; bad2.reason_order = ['too_expensive', 'too_expensive']
    expect(validateRetentionConfig(bad2)).toHaveLength(2)
  })

  it('the customer DTO never exposes team notes or internal bookkeeping', () => {
    const d: any = storeDto({ id: 'r', subscription_id: 's', customer_id: 'c', email: 'e', type: 'pause', payload: {}, status: 'pending', notes: 'internal', previous_status: 'active', result: { x: 1 }, resolved_by: 'u', customer_note: 'shown' })
    expect(d.notes).toBeUndefined(); expect(d.previous_status).toBeUndefined(); expect(d.result).toBeUndefined(); expect(d.customer_id).toBeUndefined()
    expect(d.customer_note).toBe('shown')
  })
})

describe('renewal job never charges a cancel_requested subscription', () => {
  it('excludes cancel_requested from the charge + reminder query, even when overdue', async () => {
    const due = new Date(Date.now() - 86400000)
    const all = [{ id: 'drsub_x', status: CANCEL_REQUESTED, next_charge_at: due, renewal_index: 0, failed_attempts: 0, items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 3 }], renewal_price_minor: 6999, shipping_minor: 0 }]
    const queried: any[] = []
    const container = { resolve: (k: string) => {
      if (k !== 'dr_subscription') throw new Error(`unexpected resolve ${k} — a charge was attempted`)
      return { listDrSubscriptions: async (f: any) => { queried.push(f); return all.filter(s => f.status.includes(s.status)) }, updateDrSubscriptions: async () => { throw new Error('must not update') } }
    } }
    const rep = await runRenewals(container, new Date())
    expect(rep).toEqual({ charged: [], failed: [], cancelled: [], reminded: [], orders: [] })
    expect(queried[0].status).not.toContain(CANCEL_REQUESTED)
  })
})
