import { model } from '@medusajs/framework/utils'

/**
 * A member-portal management request (contracts/subscription-requests.ts). Submitted by the customer, reviewed and applied
 * or rejected by the team — never auto-applied (a `cancel` request only stops automatic charges at once).
 */
const DrSubscriptionRequest = model
  .define('dr_subscription_request', {
    id: model.id({ prefix: 'drsreq' }).primaryKey(),
    brand: model.text().default('ritora'),
    subscription_id: model.text().index(),
    customer_id: model.text().index(),
    email: model.text().index(),
    type: model.text(),                         // SubscriptionRequestType
    payload: model.json(),                      // SubscriptionRequestPayload
    reason: model.text().nullable(),            // CancellationReason
    alternative: model.text().nullable(),       // retention alternative picked instead of cancelling
    comment: model.text().nullable(),           // customer free text
    status: model.text().default('pending'),    // pending | completed | rejected
    notes: model.text().nullable(),             // team notes (admin only)
    customer_note: model.text().nullable(),     // note shown to the customer
    previous_status: model.text().nullable(),   // subscription status before a cancel request
    result: model.json().nullable(),            // what apply changed
    idempotency_key: model.text(),
    resolved_at: model.dateTime().nullable(),
    resolved_by: model.text().nullable(),
  })
  .indexes([{ on: ['subscription_id', 'idempotency_key'], unique: true }])
export default DrSubscriptionRequest
