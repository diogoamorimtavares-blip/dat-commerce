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
  /**
   * Per-item provenance, keyed `<component>:<key>` exactly as /reporting/v1/costs/config names its rows
   * (cogs_per_unit:<sku> | cogs_per_unit:*default | packaging_per_order:<market> | fulfilment_per_order:<market> |
   * shipping_cost_by_units:<market> | payment_fee:<provider>); `<component>:*` covers every key of a component.
   * An item with no entry counts as an ESTIMATE.
   */
  provenance?: Record<string, CostProvenance>
}

export type CostStatus = 'confirmed' | 'estimate'
export type CostBasis = 'owner_stated' | 'invoice' | 'contract' | 'measured' | 'published_rate' | 'assumption' | 'system'
export interface CostProvenance { status: CostStatus; source: string; as_of: string; basis?: CostBasis; url?: string; note?: string }
export const COST_STATUSES: CostStatus[] = ['confirmed', 'estimate']
export const COST_BASES: CostBasis[] = ['owner_stated', 'invoice', 'contract', 'measured', 'published_rate', 'assumption', 'system']
const NO_PROVENANCE: CostProvenance = { status: 'estimate', source: 'no provenance recorded for this item', as_of: '', basis: 'assumption' }

/** Provenance of one cost item: exact `<component>:<key>`, else `<component>:*`, else an unsourced estimate. */
export function provenanceOf(d: Pick<CostConfigData, 'provenance'>, component: string, key: string): CostProvenance {
  return d.provenance?.[`${component}:${key}`] ?? d.provenance?.[`${component}:*`] ?? NO_PROVENANCE
}

export interface CostConfigRecord {
  id?: string; brand: string; version: number; status: string; effective_from: Date | string; placeholder: boolean; source: string; notes?: string | null; created_by?: string | null; data: CostConfigData
}

export const PLACEHOLDER_SOURCE = 'PLACEHOLDER — seeded by dat-commerce reporting 2026-12-06 from analytics/000_schema.sql assumptions + public PSP list prices; replace with actuals'

/** PLACEHOLDER values. The owner must replace them (admin POST /admin/reporting/costs). */
export const PLACEHOLDER_COSTS: CostConfigData = {
  currency: 'EUR',
  sku_cogs_minor: { 'RIT-RELAX-POUCH-30': 200, 'RIT-METAB-POUCH-30': 200, 'RIT-RELAX-POUCH-30-F2': 200, 'RIT-METAB-POUCH-30-F2': 200 },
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

/**
 * Ritora cost table with the figures that could be SOURCED (research 2026-12-07, see docs/REPORTSLAYER.md §Costs).
 * Only COGS per pouch has an owner-stated figure; packaging, pick & pack and carrier costs are still assumptions (3PL /
 * carrier quotes pending); payment fees are the providers' PUBLISHED standard EEA rates — verify against your contract.
 * Applied as the next dr_cost_config version by `npm run reporting-costs -- --apply` (scripts/reporting-costs.ts).
 */
export const SOURCED_AS_OF = '2026-12-07'
const ASSUMED_OPS = 'ASSUMPTION — no 3PL / carrier quote in any repo (creativefactory docs/ritora-relaunch-2026-12/economics/inputs.json: "3PL/carrier quotes pending"; analytics/000_schema.sql "assumed")'
export const SOURCED_COSTS: CostConfigData = {
  currency: 'EUR',
  sku_cogs_minor: { 'RIT-RELAX-POUCH-30': 200, 'RIT-METAB-POUCH-30': 200, 'RIT-RELAX-POUCH-30-F2': 200, 'RIT-METAB-POUCH-30-F2': 200 },
  default_cogs_minor: 200,
  packaging_minor_per_order: { default: 60 },
  fulfilment_minor_per_order: { default: 180 },
  shipping_cost_minor: { default: { '1': 360, '2': 370, '3': 380, '4': 390, '5': 400, '6': 400, '10': 440 } },
  payment_fees: {
    stripe: { pct: 0.015, fixed_minor: 25 },
    paypal: { pct: 0.029, fixed_minor: 35 },
    airwallex: { pct: 0.036, fixed_minor: 26 },
    manual_test: { pct: 0, fixed_minor: 0 },
    default: { pct: 0.015, fixed_minor: 25 },
  },
  provenance: {
    'cogs_per_unit:RIT-RELAX-POUCH-30': { status: 'confirmed', basis: 'owner_stated', as_of: '2026-12-05', source: 'Owner-stated COGS €2.00 per pouch: creativefactory docs/ritora-relaunch-2026-12/economics/inputs.json costs.cogs_per_pouch (tag "owner") and docs/ritora-launch-2026-11-23/PRICING_MODEL_FINAL.csv ("COGS €2.00/pouch (owner)")', note: 'Owner figure; landed basis (inbound freight / duty to the PT warehouse) is not documented, and DS-OS PIM / Finance cost tables hold no RIT- rows. Replace with the Finance landed cost when it exists.' },
    'cogs_per_unit:RIT-METAB-POUCH-30': { status: 'confirmed', basis: 'owner_stated', as_of: '2026-12-05', source: 'Owner-stated COGS €2.00 per pouch (same sources as RIT-RELAX-POUCH-30)', note: 'Same owner figure for both Ritora pouches; landed basis not documented.' },
    'cogs_per_unit:RIT-RELAX-POUCH-30-F2': { status: 'estimate', basis: 'assumption', as_of: '2026-12-06', source: 'ASSUMPTION — Formula 2 pouch (spec §3.4) priced like the owner-stated Formula 1 pouch (€2.00) until Finance states the Formula 2 cost; the Formula 2 actives are higher-dose / branded, so the real figure is likely higher' },
    'cogs_per_unit:RIT-METAB-POUCH-30-F2': { status: 'estimate', basis: 'assumption', as_of: '2026-12-06', source: 'ASSUMPTION — Formula 2 pouch (spec §3.5) priced like the owner-stated Formula 1 pouch (€2.00) until Finance states the Formula 2 cost' },
    'cogs_per_unit:*default': { status: 'estimate', basis: 'assumption', as_of: SOURCED_AS_OF, source: 'ASSUMPTION — any SKU without its own row is priced like a Ritora pouch (€2.00); its SKU is listed in missing_cogs_skus' },
    'packaging_per_order:*': { status: 'estimate', basis: 'assumption', as_of: '2026-12-05', source: `${ASSUMED_OPS}. Mailer + insert €0.60 per order.` },
    'fulfilment_per_order:*': { status: 'estimate', basis: 'assumption', as_of: '2026-12-05', source: `${ASSUMED_OPS}. Pick & pack €1.80 per order.` },
    'shipping_cost_by_units:*': { status: 'estimate', basis: 'assumption', as_of: '2026-12-05', source: `${ASSUMED_OPS}. Carrier ladder €3.60 (1 pouch) … €4.40 (10+), ES and FR alike.` },
    'payment_fee:stripe': { status: 'estimate', basis: 'published_rate', as_of: SOURCED_AS_OF, url: 'https://stripe.com/ie/pricing', source: 'Stripe published standard rate, standard EEA cards: 1.5% + €0.25. Published standard rate, verify against your contract.', note: 'Same list: premium EEA cards 2.8% + €0.25; UK cards 2.5% + €0.25; international cards 3.15% + €0.25 (+2% if currency conversion). Apple Pay / Google Pay are priced as the underlying card. Stripe is the Portuguese RITORA account (entity pt, DR_PAYMENT_ENTITY_STRIPE=pt), so the EEA price list applies. Stripe Billing (0.7%) does not apply: renewals are off-session PaymentIntents, not Stripe subscriptions. The payments ledger replaces this model with the provider-reported fee per charge when present.' },
    'payment_fee:paypal': { status: 'estimate', basis: 'published_rate', as_of: SOURCED_AS_OF, url: 'https://www.paypal.com/pt/business/paypal-business-fees', source: 'PayPal published standard rate for commercial transactions (PT / ES merchant fee pages): 2.90% + €0.35; no cross-border fee for EEA payers. Published standard rate, verify against your contract.', note: 'Same rate on https://www.paypal.com/es/business/paypal-business-fees. Payers in the UK +1.29%, elsewhere +1.99%.' },
    'payment_fee:airwallex': { status: 'estimate', basis: 'published_rate', as_of: SOURCED_AS_OF, url: 'https://www.airwallex.com/hk/pricing', source: 'Airwallex is the Hong Kong account (DAT Global Services Limited, entity hk): published HK rate for international cards (EU Visa / Mastercard, wallets on them): 3.60% + HK$2.35 ≈ €0.26 (EUR/HKD ≈ 9.05). Published standard rate, verify against your contract.', note: 'HK domestic cards 3.30% + HK$2.35 on the same page. The fixed fee is HKD, converted at an approximate rate; any EUR→HKD settlement conversion fee is not modelled. For comparison an EU-domiciled Airwallex account publishes 1.30% + €0.25 for EEA consumer cards (https://www.airwallex.com/eu-nl/pricing).' },
    'payment_fee:manual_test': { status: 'confirmed', basis: 'system', as_of: SOURCED_AS_OF, source: 'manual_test is the internal test provider: no money moves, no fee' },
    'payment_fee:default': { status: 'estimate', basis: 'published_rate', as_of: SOURCED_AS_OF, url: 'https://stripe.com/ie/pricing', source: 'Unknown provider → Stripe standard EEA card rate 1.5% + €0.25. Published standard rate, verify against your contract.' },
  },
}
export const SOURCED_SOURCE = `Sourced ${SOURCED_AS_OF}: COGS owner-stated (€2.00/pouch); PSP fees = published standard EEA rates (verify against contracts); packaging, pick & pack and carrier still ASSUMPTIONS. Per-item status in data.provenance.`

/** Items of a config that are estimates (no provenance or status=estimate), as `<component>:<key>`. */
export function estimateItems(d: CostConfigData): string[] {
  const out: string[] = []
  for (const k of Object.keys(d.sku_cogs_minor ?? {})) if (provenanceOf(d, 'cogs_per_unit', k).status !== 'confirmed') out.push(`cogs_per_unit:${k}`)
  if (d.default_cogs_minor !== null && d.default_cogs_minor !== undefined && provenanceOf(d, 'cogs_per_unit', '*default').status !== 'confirmed') out.push('cogs_per_unit:*default')
  for (const k of Object.keys(d.packaging_minor_per_order ?? {})) if (provenanceOf(d, 'packaging_per_order', k).status !== 'confirmed') out.push(`packaging_per_order:${k}`)
  for (const k of Object.keys(d.fulfilment_minor_per_order ?? {})) if (provenanceOf(d, 'fulfilment_per_order', k).status !== 'confirmed') out.push(`fulfilment_per_order:${k}`)
  for (const k of Object.keys(d.shipping_cost_minor ?? {})) if (provenanceOf(d, 'shipping_cost_by_units', k).status !== 'confirmed') out.push(`shipping_cost_by_units:${k}`)
  for (const k of Object.keys(d.payment_fees ?? {})) if (provenanceOf(d, 'payment_fee', k).status !== 'confirmed') out.push(`payment_fee:${k}`)
  return out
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
  if (d.provenance !== undefined && d.provenance !== null) {
    if (typeof d.provenance !== 'object' || Array.isArray(d.provenance)) e.push('provenance must be an object')
    else for (const [k, v] of Object.entries<any>(d.provenance)) {
      if (!/^(cogs_per_unit|packaging_per_order|fulfilment_per_order|shipping_cost_by_units|payment_fee):.+$/.test(k)) e.push(`provenance key "${k}" must be <component>:<key>`)
      if (!COST_STATUSES.includes(v?.status)) e.push(`provenance.${k}.status must be confirmed|estimate`)
      if (!(typeof v?.source === 'string' && v.source.trim())) e.push(`provenance.${k}.source required`)
      if (!(typeof v?.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.as_of))) e.push(`provenance.${k}.as_of must be YYYY-MM-DD`)
      if (v?.basis !== undefined && !COST_BASES.includes(v.basis)) e.push(`provenance.${k}.basis must be one of ${COST_BASES.join('|')}`)
    }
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
  /** `<component>:<key>` items that priced this order and are estimates (empty = every item used is confirmed). */
  estimate_items: string[]
  cogs_minor: number; cogs_complete: boolean; missing_cogs_skus: string[]
  packaging_minor: number; fulfilment_minor: number; shipping_cost_minor: number; payment_fee_minor: number; total_cost_minor: number
  cost_version: number; cost_placeholder: boolean
}

/** Cost of one order. gross_minor = what the provider charged (the fee base). Test/zero orders still compute (callers filter). */
export function computeOrderCost(cfg: CostConfigRecord, o: { market?: string | null; provider?: string | null; gross_minor: number; items: { sku: string; qty: number }[] }): OrderCost {
  const d = cfg.data
  let cogs = 0; const missing: string[] = []; const used = new Set<string>()
  const mk = (m: Record<string, any> | undefined) => (o.market && m && m[o.market] !== undefined ? o.market : 'default')
  for (const it of o.items) {
    const unit = d.sku_cogs_minor[it.sku] ?? d.default_cogs_minor
    if (unit === null || unit === undefined) { missing.push(it.sku); continue }
    if (d.sku_cogs_minor[it.sku] === undefined) { missing.push(it.sku); used.add('cogs_per_unit:*default') } else used.add(`cogs_per_unit:${it.sku}`)
    cogs += unit * it.qty
  }
  const units = o.items.reduce((n, i) => n + i.qty, 0)
  const packaging = byMarket(d.packaging_minor_per_order, o.market) ?? 0
  const fulfilment = byMarket(d.fulfilment_minor_per_order, o.market) ?? 0
  const shipping = units > 0 ? shippingCostFor(d, o.market, units) : 0
  const fee = d.payment_fees[o.provider ?? ''] ?? d.payment_fees.default ?? { pct: 0, fixed_minor: 0 }
  const paymentFee = o.gross_minor > 0 ? Math.round(o.gross_minor * fee.pct) + fee.fixed_minor : 0
  used.add(`packaging_per_order:${mk(d.packaging_minor_per_order)}`); used.add(`fulfilment_per_order:${mk(d.fulfilment_minor_per_order)}`)
  if (units > 0) used.add(`shipping_cost_by_units:${mk(d.shipping_cost_minor)}`)
  if (paymentFee > 0 || o.gross_minor > 0) used.add(`payment_fee:${d.payment_fees[o.provider ?? ''] ? o.provider : 'default'}`)
  const estimate_items = [...used].filter(k => { const i = k.indexOf(':'); return provenanceOf(d, k.slice(0, i), k.slice(i + 1)).status !== 'confirmed' })
  return {
    estimate_items,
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
export const SOURCED_SEED_ACTOR = `system:seed:sourced-${SOURCED_AS_OF}`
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
      brand, version: 1, status: 'active', effective_from: new Date('2026-01-01T00:00:00Z'), placeholder: true,
      ...(brand === 'ritora'
        ? { source: SOURCED_SOURCE, notes: `Estimates remain: ${estimateItems(SOURCED_COSTS).join(', ')}. Owner: replace them with actuals (admin POST /admin/reporting/costs).`, created_by: SOURCED_SEED_ACTOR, data: SOURCED_COSTS }
        : { source: PLACEHOLDER_SOURCE, notes: 'Every value is a PLACEHOLDER. Owner: replace sku_cogs_minor (landed COGS per pouch), packaging, pick&pack, carrier steps and PSP fees with actuals.', created_by: 'system:seed', data: PLACEHOLDER_COSTS }),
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
  // placeholder (config level) = any item is still an estimate, when per-item provenance is given; else what the caller says (default false)
  const placeholder = input.placeholder ?? (input.data.provenance ? estimateItems(input.data).length > 0 : false)
  return svc(container).createDrCostConfigs({
    brand, version, status: 'active', effective_from, placeholder, source: input.source.trim(), notes: input.notes ?? null, created_by: input.created_by ?? null, data: input.data,
  })
}

/**
 * Whether the sourced Ritora table may be applied as the next version. It is effective from 2026-01-01 so it reprices all
 * history that the placeholder v1 priced — therefore it is NEVER applied over an owner-authored version (that one wins).
 */
export function planSourcedCosts(existing: Pick<CostConfigRecord, 'version' | 'created_by'>[], force = false): { apply: boolean; reason: string } {
  if (existing.some(c => c.created_by === SOURCED_SEED_ACTOR)) return { apply: false, reason: 'already applied' }
  const owner = existing.filter(c => !String(c.created_by ?? '').startsWith('system:'))
  if (owner.length && !force) return { apply: false, reason: `owner-authored version(s) ${owner.map(c => c.version).join(', ')} exist; the sourced seed would override them (use --force only if that is intended)` }
  return { apply: true, reason: existing.length ? `next version after v${Math.max(...existing.map(c => c.version))}` : 'first version' }
}

export async function applySourcedCosts(container: any, opts: { brand?: string; force?: boolean; dryRun?: boolean } = {}) {
  const brand = opts.brand ?? 'ritora'
  const existing = await listCostConfigs(container, brand)
  const plan = planSourcedCosts(existing, opts.force)
  if (!plan.apply || opts.dryRun) return { ...plan, applied: false, estimate_items: estimateItems(SOURCED_COSTS) }
  const saved = await saveCostConfig(container, {
    brand, data: SOURCED_COSTS, effective_from: '2026-01-01T00:00:00Z', source: SOURCED_SOURCE, created_by: SOURCED_SEED_ACTOR,
    notes: `Estimates remain: ${estimateItems(SOURCED_COSTS).join(', ')}. Owner: replace them with actuals (admin POST /admin/reporting/costs).`,
  })
  return { ...plan, applied: true, version: saved.version, estimate_items: estimateItems(SOURCED_COSTS) }
}
