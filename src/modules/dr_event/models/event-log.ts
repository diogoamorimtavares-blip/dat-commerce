import { model } from '@medusajs/framework/utils'
/** Warehouse source: every lifecycle event, once (event_id unique). */
const DrEventLog = model
  .define('dr_event_log', {
    id: model.id({ prefix: 'drevt' }).primaryKey(),
    event_id: model.text(),
    name: model.text().index(),
    brand: model.text().default('ritora'),
    market: model.text().nullable(),
    order_id: model.text().index().nullable(),
    subscription_id: model.text().index().nullable(),
    attribution_id: model.text().index().nullable(),
    value_minor: model.number().nullable(),
    occurred_at: model.dateTime(),
    payload: model.json(),
  })
  .indexes([{ on: ['event_id', 'name'], unique: true }])
export default DrEventLog
