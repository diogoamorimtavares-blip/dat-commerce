import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/** Member-portal management requests (reviewed by the team) + the admin-editable retention configuration. */
export class Migration20261208090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "dr_subscription_request" ("id" text not null, "brand" text not null default 'ritora', "subscription_id" text not null, "customer_id" text not null, "email" text not null, "type" text not null, "payload" jsonb not null, "reason" text null, "alternative" text null, "comment" text null, "status" text not null default 'pending', "notes" text null, "customer_note" text null, "previous_status" text null, "result" jsonb null, "idempotency_key" text not null, "resolved_at" timestamptz null, "resolved_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_subscription_request_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_request_subscription_id" ON "dr_subscription_request" ("subscription_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_request_customer_id" ON "dr_subscription_request" ("customer_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_request_email" ON "dr_subscription_request" ("email") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_subscription_request_deleted_at" ON "dr_subscription_request" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_subscription_request_subscription_id_idempotency_key_unique" ON "dr_subscription_request" ("subscription_id", "idempotency_key") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "dr_retention_config" ("id" text not null, "brand" text not null, "version" integer not null default 1, "data" jsonb not null, "updated_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_retention_config_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_retention_config_brand_unique" ON "dr_retention_config" ("brand") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_retention_config_deleted_at" ON "dr_retention_config" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "dr_subscription_request" cascade;`);
    this.addSql(`drop table if exists "dr_retention_config" cascade;`);
  }

}
