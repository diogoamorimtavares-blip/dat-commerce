import { model } from '@medusajs/framework/utils'
/** One row per funnel_id@version; `data` is the full FunnelVersion (contracts/funnel.ts). */
const FunnelVersionRecord = model
  .define('dr_funnel_version', {
    id: model.id({ prefix: 'drfun' }).primaryKey(),
    funnel_id: model.text().index(),
    version: model.number(),
    status: model.text().default('provisional'),
    brand: model.text().index(),
    data: model.json(),
  })
  .indexes([{ on: ['funnel_id', 'version'], unique: true }])
export default FunnelVersionRecord
