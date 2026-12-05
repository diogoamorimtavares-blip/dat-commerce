import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205151127 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_event_log" drop constraint if exists "dr_event_log_event_id_name_unique";`);
    this.addSql(`create table if not exists "dr_event_log" ("id" text not null, "event_id" text not null, "name" text not null, "brand" text not null default 'ritora', "market" text null, "order_id" text null, "subscription_id" text null, "attribution_id" text null, "value_minor" integer null, "occurred_at" timestamptz not null, "payload" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_event_log_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_event_log_name" ON "dr_event_log" ("name") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_event_log_order_id" ON "dr_event_log" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_event_log_subscription_id" ON "dr_event_log" ("subscription_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_event_log_attribution_id" ON "dr_event_log" ("attribution_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_event_log_deleted_at" ON "dr_event_log" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_event_log_event_id_name_unique" ON "dr_event_log" ("event_id", "name") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "dr_event_log" cascade;`);
  }

}
