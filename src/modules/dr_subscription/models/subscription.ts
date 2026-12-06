import { model } from '@medusajs/framework/utils'

/** Mirrors contracts/subscription.ts `Subscription` plus offer snapshot + discount bookkeeping. */
const DrSubscription = model.define('dr_subscription', {
  id: model.id({ prefix: 'drsub' }).primaryKey(),
  brand: model.text().default('ritora'),
  customer_id: model.text().index(),
  email: model.text(),
  status: model.text().default('active'), // active|paused|past_due|cancelled|expired
  offer_id: model.text(),
  offer_version: model.number(),
  tier_id: model.text(),
  market: model.text().default('es'),
  locale: model.text().default('es-ES'),
  items: model.json(),                     // {sku, qty}[] — the PACK
  /** Every recurring line (SubscriptionLine[]: pack + add-ons), since 2026-12-06. null on older records = the pack only
   *  (items × renewal_price_minor) — those records are never rewritten. */
  lines: model.json().nullable(),
  renewal_price_minor: model.number(),
  shipping_minor: model.number().default(0),
  currency: model.text().default('EUR'),
  cadence_days: model.number(),
  next_charge_at: model.dateTime().nullable(),
  paused_until: model.dateTime().nullable(),
  payment_provider: model.text(),
  payment_method_ref: model.text(),        // stripe: "cus_..|pm_.." ; paypal: vault id; manual_test: token
  provider_customer_ref: model.text().nullable(),
  shipping_address: model.json(),          // snapshot (Address)
  origin_order_id: model.text().index(),
  attribution_id: model.text().nullable(),
  attribution: model.json().nullable(),
  experiment: model.json().nullable(),
  marketing_consent: model.boolean().default(false),
  consent: model.json().nullable(),        // subscription consent evidence
  seller_entity: model.text().nullable(),
  test: model.boolean().default(false),            // isolated test-order mode (manual_test); renewals stay test
  controlled_test: model.boolean().default(false), // real payment under DR_TEST_TOKEN; excluded from fulfilment/analytics
  multi_user: model.boolean().default(false),
  first_failed_at: model.dateTime().nullable(),
  renewal_index: model.number().default(0), // renewals completed
  failed_attempts: model.number().default(0),
  next_discount_percent: model.number().nullable(), // save offer
  skipped_next: model.boolean().default(false),
  cancelled_at: model.dateTime().nullable(),
  cancel_reason: model.text().nullable(),
  last_reminder_for: model.dateTime().nullable(),
  payment_action: model.json().nullable(),
  /** Checkout promotions flagged `ritora_apply_to_renewals` (snapshot, RenewalPromotion[]). null = renewals at full price (default). */
  renewal_promotions: model.json().nullable(), // renewal needing customer authentication: {provider, intent_id, amount_minor, renewal_index, goods_minor, created_at}
})
export default DrSubscription
