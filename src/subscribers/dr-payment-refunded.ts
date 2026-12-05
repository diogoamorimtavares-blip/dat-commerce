import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import { recordMedusaPaymentRefunds } from '../lib/payments/refunds'

/** Refunds created from the Medusa admin (order → Refund) → ledger + one 'Refund Issued' (dedups with the provider webhook). */
export default async function drPaymentRefundedHandler({ event, container }: SubscriberArgs<{ id: string }>) {
  await recordMedusaPaymentRefunds(container, event.data.id, 'medusa_admin').catch((e: any) => console.error('[payments] payment.refunded', e?.message))
}
export const config: SubscriberConfig = { event: 'payment.refunded', context: { subscriberId: 'dr-payment-refunded' } }
