import { model } from '@medusajs/framework/utils'

/** Admin-editable retention configuration — one row per brand; `data` is the full RetentionConfig. */
const DrRetentionConfig = model.define('dr_retention_config', {
  id: model.id({ prefix: 'drret' }).primaryKey(),
  brand: model.text().unique(),
  version: model.number().default(1),
  data: model.json(),
  updated_by: model.text().nullable(),
})
export default DrRetentionConfig
