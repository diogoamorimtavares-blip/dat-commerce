import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/** Payments stream: reconciliation ledger + provider webhook receipts (idempotency). */
export class Migration20261206090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "dr_payment_ledger" ("id" text not null, "ref_key" text not null, "kind" text not null, "provider" text not null, "order_id" text null, "subscription_id" text null, "seller_entity" text null, "currency" text not null default 'EUR', "amount_minor" integer not null, "fee_minor" integer null, "net_minor" integer null, "provider_payment_id" text null, "provider_charge_id" text null, "provider_refund_id" text null, "provider_dispute_id" text null, "medusa_refund_id" text null, "balance_transaction_id" text null, "payout_id" text null, "status" text null, "reason" text null, "test" boolean not null default false, "controlled_test" boolean not null default false, "occurred_at" timestamptz not null, "details" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_payment_ledger_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_ref_key_unique" ON "dr_payment_ledger" ("ref_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_kind" ON "dr_payment_ledger" ("kind") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_order_id" ON "dr_payment_ledger" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_provider_payment_id" ON "dr_payment_ledger" ("provider_payment_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_provider_charge_id" ON "dr_payment_ledger" ("provider_charge_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_balance_transaction_id" ON "dr_payment_ledger" ("balance_transaction_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_payout_id" ON "dr_payment_ledger" ("payout_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_ledger_deleted_at" ON "dr_payment_ledger" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "dr_payment_webhook" ("id" text not null, "provider" text not null, "event_id" text not null, "type" text not null, "outcome" text null, "received_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_payment_webhook_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_payment_webhook_provider_event_id_unique" ON "dr_payment_webhook" ("provider", "event_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_payment_webhook_deleted_at" ON "dr_payment_webhook" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "dr_payment_ledger" cascade;`);
    this.addSql(`drop table if exists "dr_payment_webhook" cascade;`);
  }

}
