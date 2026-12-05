import { Modules } from '@medusajs/framework/utils'
import { PROMO_LABEL, PROMO_RENEWALS_FLAG, PROMO_RENEWAL_CYCLES } from './promotions'

/**
 * One shared, language-neutral discount code (same code in ES / FR / any locale; matched case-insensitively).
 * Values are the CONFIG — edit them in scripts/seed-promotions.ts, never here.
 */
export interface PromoSeed {
  code: string
  type: 'percentage' | 'fixed'
  /** percentage: 10 = 10 %; fixed: EUR major units, VAT-inclusive (5 = €5) */
  value: number
  /** 'order' = off the whole order (items + shipping prorated by Medusa); 'items' = products only; 'shipping_methods' = shipping */
  target?: 'order' | 'items' | 'shipping_methods'
  /** global usage limit (all customers); null = unlimited */
  limit?: number | null
  /** uses per customer email (Medusa campaign budget "use by attribute" on customer_email); null = no per-customer limit */
  per_customer_limit?: number | null
  /** false (default) = first order only; true = also every renewal; a number = the first N renewals */
  renewals?: boolean | number
  /** Medusa automatic promotion (applies with no code) — keep false for codes */
  automatic?: boolean
  label?: string
  status?: 'active' | 'inactive' | 'draft'
}

export interface SeedResult { code: string; action: 'created' | 'exists'; id: string }

/** Idempotent: creates each missing code (case-insensitive match) on the Ritora sales channel, EUR. Existing codes are
 *  left exactly as they are (an operator may have edited them in the admin). */
export async function seedPromotions(container: any, defs: PromoSeed[], salesChannelName = 'Ritora'): Promise<SeedResult[]> {
  const promo: any = container.resolve(Modules.PROMOTION)
  const [sc] = await container.resolve(Modules.SALES_CHANNEL).listSalesChannels({ name: salesChannelName })
  if (!sc) throw new Error(`sales channel ${salesChannelName} not found (run the Ritora seed first)`)
  const out: SeedResult[] = []
  for (const d of defs) {
    const code = d.code.trim()
    if (!/^[A-Za-z0-9_\-.]{2,64}$/.test(code)) throw new Error(`bad code ${d.code}`)
    if (!(d.value > 0) || (d.type === 'percentage' && d.value > 100)) throw new Error(`bad value for ${code}`)
    const existing = (await promo.listPromotions({ code: [code, code.toUpperCase(), code.toLowerCase()] }))[0]
    if (existing) { out.push({ code, action: 'exists', id: existing.id }); continue }
    const renewals = d.renewals ?? false
    const metadata: Record<string, unknown> = {
      [PROMO_RENEWALS_FLAG]: renewals !== false,
      ...(typeof renewals === 'number' ? { [PROMO_RENEWAL_CYCLES]: renewals } : {}),
      ...(d.label ? { [PROMO_LABEL]: d.label } : {}),
      seeded_by: 'scripts/seed-promotions.ts',
    }
    const perCustomer = d.per_customer_limit ?? null
    const [created] = await promo.createPromotions([{
      code, type: 'standard', status: d.status ?? 'active', is_automatic: !!d.automatic, is_tax_inclusive: true,
      limit: d.limit ?? null,
      application_method: {
        type: d.type, target_type: d.target ?? 'order', allocation: 'across', value: d.value, currency_code: 'eur',
      },
      rules: [{ attribute: 'sales_channel_id', operator: 'eq', values: [sc.id] }],
      ...(perCustomer ? {
        campaign: {
          name: `${code} (per customer)`, campaign_identifier: `ritora-${code.toLowerCase()}`,
          budget: { type: 'use_by_attribute', attribute: 'customer_email', limit: perCustomer },
        },
      } : {}),
      metadata,
    }])
    out.push({ code, action: 'created', id: created.id })
  }
  return out
}
