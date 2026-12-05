/**
 * Unit-cost model for contribution margin. Versioned per brand in dr_cost_config (admin-editable, never edited in place).
 * No real per-SKU cost exists yet for Ritora in PIM / Supply / Finance (checked 2026-12-05, see docs/REPORTING_API.md), so v1
 * is seeded with PLACEHOLDER values (the same assumptions analytics/000_schema.sql uses). Every cost row says which
 * version priced it and whether that version is still a placeholder.
 */
export interface FeeModel { pct: number; fixed_minor: number }
export interface CostConfigData {
  currency: 'EUR'
  /** Landed COGS per sellable unit (one pouch), EUR minor units. */
  sku_cogs_minor: Record<string, number>
  /** Used for a SKU missing from sku_cogs_minor; null → the row reports cogs_complete=false. */
  default_cogs_minor: number | null
  /** Packaging (mailer, insert) per order; key = market or "default". */
  packaging_minor_per_order: Record<string, number>
  /** Pick & pack / 3PL handling per order; key = market or "default". */
  fulfilment_minor_per_order: Record<string, number>
  /** Carrier cost by units in the parcel: { market|"default": { "<min units>": minor } } — the largest step <= units applies. */
  shipping_cost_minor: Record<string, Record<string, number>>
  /** Payment fees per provider (pct of the charged gross + fixed); key "default" for unknown providers. Fees are not returned on refund. */
  payment_fees: Record<string, FeeModel>
}

export interface CostConfigRecord {
  id?: string; brand: string; version: number; status: string; effective_from: Date | string; placeholder: boolean; source: string; notes?: string | null; data: CostConfigData
}

export const PLACEHOLDER_SOURCE = 'PLACEHOLDER — seeded by dat-commerce reporting 2026-12-06 from analytics/000_schema.sql assumptions + public PSP list prices; replace with actuals'

/** PLACEHOLDER values. The owner must replace them (admin POST /admin/reporting/costs). */
export const PLACEHOLDER_COSTS: CostConfigData = {
  currency: 'EUR',
  sku_cogs_minor: { 'RIT-RELAX-POUCH-30': 200, 'RIT-METAB-POUCH-30': 200 },
  default_cogs_minor: 200,
  packaging_minor_per_order: { default: 60 },
  fulfilment_minor_per_order: { default: 180 },
  shipping_cost_minor: { default: { '1': 360, '2': 370, '3': 380, '4': 390, '5': 400, '6': 400, '10': 440 } },
  payment_fees: {
    stripe: { pct: 0.015, fixed_minor: 25 },
    paypal: { pct: 0.0349, fixed_minor: 35 },
    airwallex: { pct: 0.0225, fixed_minor: 27 },
    manual_test: { pct: 0, fixed_minor: 0 },
    default: { pct: 0.0225, fixed_minor: 27 },
  },
}

export function validateCostConfig(d: any): string[] {
  const e: string[] = []
  const isMinor = (v: any) => Number.isInteger(v) && v >= 0
  if (!d || typeof d !== 'object') return ['data must be an object']
  if (d.currency !== 'EUR') e.push('currency must be EUR')
  for (const [k, v] of Object.entries(d.sku_cogs_minor ?? {})) if (!isMinor(v)) e.push(`sku_cogs_minor.${k} must be a non-negative integer (minor units)`)
  if (d.default_cogs_minor !== null && d.default_cogs_minor !== undefined && !isMinor(d.default_cogs_minor)) e.push('default_cogs_minor must be minor units or null')
  for (const f of ['packaging_minor_per_order', 'fulfilment_minor_per_order']) {
    if (!d[f] || typeof d[f] !== 'object') { e.push(`${f} required`); continue }
    for (const [k, v] of Object.entries(d[f])) if (!isMinor(v)) e.push(`${f}.${k} must be minor units`)
  }
  if (!d.shipping_cost_minor || typeof d.shipping_cost_minor !== 'object') e.push('shipping_cost_minor required')
  else for (const [m, steps] of Object.entries<any>(d.shipping_cost_minor)) for (const [u, v] of Object.entries(steps ?? {})) {
    if (!/^\d+$/.test(u) || Number(u) < 1) e.push(`shipping_cost_minor.${m}: step "${u}" must be a unit count >= 1`)
    if (!isMinor(v)) e.push(`shipping_cost_minor.${m}.${u} must be minor units`)
  }
  if (!d.payment_fees || typeof d.payment_fees !== 'object') e.push('payment_fees required')
  else for (const [p, f] of Object.entries<any>(d.payment_fees)) {
    if (!(typeof f?.pct === 'number' && f.pct >= 0 && f.pct < 0.2)) e.push(`payment_fees.${p}.pct must be a fraction 0..0.2`)
    if (!isMinor(f?.fixed_minor)) e.push(`payment_fees.${p}.fixed_minor must be minor units`)
  }
  return e
}

const byMarket = <T>(m: Record<string, T> | undefined, market: string | null | undefined): T | undefined => (m ? (market && m[market] !== undefined ? m[market] : m.default) : undefined)

export function shippingCostFor(cfg: CostConfigData, market: string | null | undefined, units: number): number {
  const steps = byMarket(cfg.shipping_cost_minor, market) ?? {}
  const keys = Object.keys(steps).map(Number).filter(n => n <= Math.max(units, 1)).sort((a, b) => b - a)
  if (keys.length) return steps[String(keys[0])]
  const all = Object.keys(steps).map(Number).sort((a, b) => a - b)
  return all.length ? steps[String(all[0])] : 0
}

export interface OrderCost {
  cogs_minor: number; cogs_complete: boolean; missing_cogs_skus: string[]
  packaging_minor: number; fulfilment_minor: number; shipping_cost_minor: number; payment_fee_minor: number; total_cost_minor: number
  cost_version: number; cost_placeholder: boolean
}

/** Cost of one order. gross_minor = what the provider charged (the fee base). Test/zero orders still compute (callers filter). */
export function computeOrderCost(cfg: CostConfigRecord, o: { market?: string | null; provider?: string | null; gross_minor: number; items: { sku: string; qty: number }[] }): OrderCost {
  const d = cfg.data
  let cogs = 0; const missing: string[] = []
  for (const it of o.items) {
    const unit = d.sku_cogs_minor[it.sku] ?? d.default_cogs_minor
    if (unit === null || unit === undefined) { missing.push(it.sku); continue }
    if (d.sku_cogs_minor[it.sku] === undefined) missing.push(it.sku)
    cogs += unit * it.qty
  }
  const units = o.items.reduce((n, i) => n + i.qty, 0)
  const packaging = byMarket(d.packaging_minor_per_order, o.market) ?? 0
  const fulfilment = byMarket(d.fulfilment_minor_per_order, o.market) ?? 0
  const shipping = units > 0 ? shippingCostFor(d, o.market, units) : 0
  const fee = d.payment_fees[o.provider ?? ''] ?? d.payment_fees.default ?? { pct: 0, fixed_minor: 0 }
  const paymentFee = o.gross_minor > 0 ? Math.round(o.gross_minor * fee.pct) + fee.fixed_minor : 0
  return {
    cogs_minor: cogs, cogs_complete: missing.length === 0, missing_cogs_skus: [...new Set(missing)],
    packaging_minor: packaging, fulfilment_minor: fulfilment, shipping_cost_minor: shipping, payment_fee_minor: paymentFee,
    total_cost_minor: cogs + packaging + fulfilment + shipping + paymentFee, cost_version: cfg.version, cost_placeholder: !!cfg.placeholder,
  }
}

/** The config that priced an order placed at `at`: highest version with effective_from <= at among non-retired; else the earliest. */
export function pickCostConfig(configs: CostConfigRecord[], brand: string, at: Date): CostConfigRecord | null {
  const mine = configs.filter(c => c.brand === brand && c.status !== 'retired')
  if (!mine.length) return null
  const eligible = mine.filter(c => new Date(c.effective_from) <= at).sort((a, b) => b.version - a.version)
  return eligible[0] ?? [...mine].sort((a, b) => +new Date(a.effective_from) - +new Date(b.effective_from) || a.version - b.version)[0]
}

// ---------- persistence ----------
const svc = (c: any): any => c.resolve('dr_reporting')

export async function listCostConfigs(container: any, brand?: string): Promise<CostConfigRecord[]> {
  return svc(container).listDrCostConfigs(brand ? { brand } : {}, { order: { brand: 'ASC', version: 'DESC' } })
}

/** Seeds v1 PLACEHOLDER for a brand that has no cost config. Idempotent (unique brand+version). */
export async function ensureCostConfig(container: any, brand: string): Promise<CostConfigRecord[]> {
  let rows = await listCostConfigs(container, brand)
  if (rows.length) return rows
  try {
    await svc(container).createDrCostConfigs({
      brand, version: 1, status: 'active', effective_from: new Date('2026-01-01T00:00:00Z'), placeholder: true, source: PLACEHOLDER_SOURCE,
      notes: 'Every value is a PLACEHOLDER. Owner: replace sku_cogs_minor (landed COGS per pouch), packaging, pick&pack, carrier steps and PSP fees with actuals.',
      created_by: 'system:seed', data: PLACEHOLDER_COSTS,
    })
  } catch (e: any) { if (!/unique|duplicate/i.test(e.message)) throw e }
  rows = await listCostConfigs(container, brand)
  return rows
}

/** Admin: store the NEXT version (never edits in place). placeholder defaults to false (an owner edit = real values) unless stated. */
export async function saveCostConfig(container: any, input: { brand: string; data: CostConfigData; effective_from?: string; placeholder?: boolean; source?: string; notes?: string; created_by?: string }) {
  const brand = String(input?.brand ?? '').trim().toLowerCase()
  if (!brand) throw new Error('brand required')
  const errs = validateCostConfig(input.data)
  if (errs.length) throw Object.assign(new Error(errs.join('; ')), { code: 'invalid_cost_config' })
  if (!input.source?.trim()) throw Object.assign(new Error('source required (where these numbers come from, e.g. "Finance landed cost 2026-12 + Stripe invoice")'), { code: 'invalid_cost_config' })
  const prior = await listCostConfigs(container, brand)
  const version = (prior[0]?.version ?? 0) + 1
  const effective_from = input.effective_from ? new Date(input.effective_from) : new Date()
  if (isNaN(+effective_from)) throw Object.assign(new Error('effective_from must be an ISO date'), { code: 'invalid_cost_config' })
  return svc(container).createDrCostConfigs({
    brand, version, status: 'active', effective_from, placeholder: input.placeholder ?? false, source: input.source.trim(), notes: input.notes ?? null, created_by: input.created_by ?? null, data: input.data,
  })
}
