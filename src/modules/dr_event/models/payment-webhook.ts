import { model } from '@medusajs/framework/utils'
/** Provider webhook receipts: (provider, event_id) processed once. A replay of a delivered event is a no-op. */
const DrPaymentWebhook = model
  .define('dr_payment_webhook', {
    id: model.id({ prefix: 'drwh' }).primaryKey(),
    provider: model.text(),
    event_id: model.text(),
    type: model.text(),
    outcome: model.text().nullable(),
    received_at: model.dateTime(),
  })
  .indexes([{ on: ['provider', 'event_id'], unique: true }])
export default DrPaymentWebhook
