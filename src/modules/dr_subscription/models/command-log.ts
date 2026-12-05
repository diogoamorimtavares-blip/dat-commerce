import { model } from '@medusajs/framework/utils'
/** Idempotency log for portal commands and renewals (key unique). */
const DrSubscriptionCommandLog = model
  .define('dr_subscription_command_log', {
    id: model.id({ prefix: 'drcmd' }).primaryKey(),
    subscription_id: model.text().index(),
    idempotency_key: model.text(),
    command: model.json(),
    result: model.json().nullable(),
  })
  .indexes([{ on: ['subscription_id', 'idempotency_key'], unique: true }])
export default DrSubscriptionCommandLog
