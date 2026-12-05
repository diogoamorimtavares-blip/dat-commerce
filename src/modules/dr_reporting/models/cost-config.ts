import { model } from '@medusajs/framework/utils'
/**
 * Versioned unit-cost config per brand (never edited in place: every admin save is the next version).
 * data = CostConfigData (src/lib/reporting/costs.ts). The config whose effective_from <= order date (highest version wins)
 * prices an order, so history is reproducible. placeholder=true until the owner replaces the seeded values.
 */
const DrCostConfig = model
  .define('dr_cost_config', {
    id: model.id({ prefix: 'drcost' }).primaryKey(),
    brand: model.text().index(),
    version: model.number(),
    status: model.text().default('active'), // active | retired
    effective_from: model.dateTime(),
    placeholder: model.boolean().default(true),
    source: model.text(),
    notes: model.text().nullable(),
    created_by: model.text().nullable(),
    data: model.json(),
  })
  .indexes([{ on: ['brand', 'version'], unique: true }])
export default DrCostConfig
