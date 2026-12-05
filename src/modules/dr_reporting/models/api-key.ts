import { model } from '@medusajs/framework/utils'
/**
 * Reporting API consumer key (e.g. Reportslayer). Only a sha256 of the full key is stored; `key_prefix` is the public,
 * non-secret lookup part shown in lists. scopes: 'read' (always) + optional 'pii'. brands: null = every brand.
 */
const DrReportingKey = model
  .define('dr_reporting_key', {
    id: model.id({ prefix: 'drrk' }).primaryKey(),
    name: model.text(),
    key_prefix: model.text(),
    key_hash: model.text(),
    scopes: model.json(),
    brands: model.json().nullable(),
    rate_limit_per_minute: model.number().default(60),
    created_by: model.text().nullable(),
    last_used_at: model.dateTime().nullable(),
    revoked_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ['key_prefix'], unique: true }])
export default DrReportingKey
