import { model } from '@medusajs/framework/utils'
/** Fulfilment outbox: one row per paid order (external_id unique) until DAT Supply has stored it. Never deleted. */
const DrFulfilmentOutbox = model
  .define('dr_fulfilment_outbox', {
    id: model.id({ prefix: 'drful' }).primaryKey(),
    external_id: model.text(),
    order_id: model.text().index(),
    brand: model.text().index(),
    target: model.text(),
    status: model.enum(['pending', 'held', 'sent', 'dead']).default('pending'),
    attempts: model.number().default(0),
    next_attempt_at: model.dateTime(),
    last_error: model.text().nullable(),
    payload: model.json(),
    response: model.json().nullable(),
    sent_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ['external_id'], unique: true }, { on: ['status', 'next_attempt_at'] }])
export default DrFulfilmentOutbox
