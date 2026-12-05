import { model } from '@medusajs/framework/utils'
/** Append-only audit of every reporting API request (authorised or not). Never stores the key or response data. */
const DrReportingAccessLog = model.define('dr_reporting_access_log', {
  id: model.id({ prefix: 'drral' }).primaryKey(),
  key_id: model.text().index().nullable(),
  key_prefix: model.text().nullable(),
  endpoint: model.text(),
  query: model.json().nullable(),
  status: model.number(),
  rows: model.number().nullable(),
  pii: model.boolean().default(false),
  ip: model.text().nullable(),
  user_agent: model.text().nullable(),
  duration_ms: model.number().nullable(),
  error_code: model.text().nullable(),
  occurred_at: model.dateTime().index(),
})
export default DrReportingAccessLog
