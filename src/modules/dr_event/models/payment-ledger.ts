import { model } from '@medusajs/framework/utils'
/**
 * Money-movement ledger (reconciliation source): one row per provider charge, refund or dispute.
 * ref_key is the idempotency key: `<provider>:<kind>:<provider id>` — a webhook replay, an admin retry and the
 * Medusa `payment.refunded` subscriber all converge on the same row. Amounts are positive minor units (EUR cents).
 */
const DrPaymentLedger = model
  .define('dr_payment_ledger', {
    id: model.id({ prefix: 'drpay' }).primaryKey(),
    ref_key: model.text(),
    kind: model.text().index(),                 // charge | refund | dispute
    provider: model.text(),                     // stripe | paypal | airwallex | manual_test
    order_id: model.text().index().nullable(),
    subscription_id: model.text().nullable(),
    seller_entity: model.text().nullable(),
    currency: model.text().default('EUR'),
    amount_minor: model.number(),
    fee_minor: model.number().nullable(),
    net_minor: model.number().nullable(),
    provider_payment_id: model.text().index().nullable(), // Stripe pi_ · PayPal capture id · Airwallex intent id
    provider_charge_id: model.text().index().nullable(),  // Stripe ch_ · PayPal capture id · Airwallex payment attempt
    provider_refund_id: model.text().nullable(),
    provider_dispute_id: model.text().nullable(),
    medusa_refund_id: model.text().nullable(),
    balance_transaction_id: model.text().index().nullable(), // Stripe txn_ · Airwallex financial transaction
    payout_id: model.text().index().nullable(),               // Stripe po_ · Airwallex settlement batch
    status: model.text().nullable(),
    reason: model.text().nullable(),
    test: model.boolean().default(false),
    controlled_test: model.boolean().default(false),
    occurred_at: model.dateTime(),
    details: model.json().nullable(),
  })
  .indexes([{ on: ['ref_key'], unique: true }])
export default DrPaymentLedger
