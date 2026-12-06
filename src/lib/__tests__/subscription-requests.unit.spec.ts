import offersJson from '../../../contracts/provisional-offers.json'
import { DEFAULT_RETENTION_CONFIG, type RetentionConfig } from '../../../contracts/subscription-requests'
import { runRenewals } from '../subscriptions'
import {
  CANCEL_REQUESTED, commandFor, packProduct, packQty, renewalPriceFor, retentionAlternatives, storeDto, validateRequest, validateRetentionConfig,
} from '../subscription-requests'

const offers = (offersJson as any).offers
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
    expect(renewalPriceFor(offers, 'RIT-RELAX-POUCH-30', 1)).toBe(3799)
    expect(renewalPriceFor(offers, 'RIT-METAB-POUCH-30', 5)).toBe(9999)
    expect(renewalPriceFor(offers, 'RIT-METAB-POUCH-30', 7)).toBeUndefined()
  })

  it('tailored retention alternatives per reason (configurable)', () => {
    const ids = (r: any, s = sub(), c = cfg()) => retentionAlternatives(s, r, c, offers).map(a => a.alternative_id)
    expect(ids('too_expensive')).toEqual(['smaller_pack', 'discount'])
    const smaller = retentionAlternatives(sub(), 'too_expensive', cfg(), offers)[0]
    expect(smaller).toMatchObject({ request: { type: 'change_quantity', payload: { quantity: 1 } }, renewal_price_minor: 3799 })
    expect(ids('too_expensive', sub({ items: [{ sku: 'RIT-RELAX-POUCH-30', qty: 1 }] }))).toEqual(['discount']) // nothing smaller than 1
    const noDiscount = cfg(); noDiscount.discount.enabled = false
    expect(ids('too_expensive', sub(), noDiscount)).toEqual(['smaller_pack'])
    expect(ids('too_much_product')).toEqual(['skip_next', 'delay_next'])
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
    const p = validateRequest(sub(), { subscription_id: 'drsub_1', type: 'retention_discount', reason: 'too_expensive', alternative: 'discount', payload: { discount_percent: 90, cycles: 9 } }, cfg())
    expect(p).toEqual({ discount_percent: 15, cycles: 1 }) // configured values, never the client's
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
    expect(commandFor({ type: 'add_shipping_protection', payload: {} }, s, now)).toBeNull()
  })

  it('validates the admin-editable retention config', () => {
    expect(validateRetentionConfig(cfg())).toEqual([])
    const bad = cfg(); bad.discount.percent = 80; bad.pause_days_options = [200]; (bad.reasons as any).other = ['free_money']
    expect(validateRetentionConfig(bad)).toHaveLength(3)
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
