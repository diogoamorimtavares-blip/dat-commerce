import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205151126 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription_command_log" drop constraint if exists "dr_subscription_command_log_subscription_id_idempotency_key_unique";`);
    this.addSql(`create table if not exists "dr_subscription" ("id" text not null, "brand" text not null default 'ritora', "customer_id" text not null, "email" text not null, "status" text not null default 'active', "offer_id" text not null, "offer_version" integer not null, "tier_id" text not null, "market" text not null default 'es', "locale" text not null default 'es-ES', "items" jsonb not null, "renewal_price_minor" integer not null, "shipping_minor" integer not null default 0, "currency" text not null default 'EUR', "cadence_days" integer not null, "next_charge_at" timestamptz null, "paused_until" timestamptz null, "payment_provider" text not null, "payment_method_ref" text not null, "provider_customer_ref" text null, "shipping_address" jsonb not null, "origin_order_id" text not null, "attribution_id" text null, "attribution" jsonb null, "experiment" jsonb null, "marketing_consent" boolean not null default false, "consent" jsonb null, "renewal_index" integer not null default 0, "failed_attempts" integer not null default 0, "next_discount_percent" integer null, "skipped_next" boolean not null default false, "cancelled_at" timestamptz null, "cancel_reason" text null, "last_reminder_for" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_subscription_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_customer_id" ON "dr_subscription" ("customer_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_origin_order_id" ON "dr_subscription" ("origin_order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_deleted_at" ON "dr_subscription" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "dr_subscription_command_log" ("id" text not null, "subscription_id" text not null, "idempotency_key" text not null, "command" jsonb not null, "result" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_subscription_command_log_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_command_log_subscription_id" ON "dr_subscription_command_log" ("subscription_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_command_log_deleted_at" ON "dr_subscription_command_log" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_subscription_command_log_subscription_id_idempotency_key_unique" ON "dr_subscription_command_log" ("subscription_id", "idempotency_key") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "dr_subscription" cascade;`);

    this.addSql(`drop table if exists "dr_subscription_command_log" cascade;`);
  }

}
