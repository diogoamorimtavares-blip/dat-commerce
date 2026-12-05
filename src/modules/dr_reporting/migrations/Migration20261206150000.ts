import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261206150000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "dr_reporting_key" ("id" text not null, "name" text not null, "key_prefix" text not null, "key_hash" text not null, "scopes" jsonb not null, "brands" jsonb null, "rate_limit_per_minute" integer not null default 60, "created_by" text null, "last_used_at" timestamptz null, "revoked_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_reporting_key_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_reporting_key_key_prefix_unique" ON "dr_reporting_key" ("key_prefix") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_reporting_key_deleted_at" ON "dr_reporting_key" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "dr_reporting_access_log" ("id" text not null, "key_id" text null, "key_prefix" text null, "endpoint" text not null, "query" jsonb null, "status" integer not null, "rows" integer null, "pii" boolean not null default false, "ip" text null, "user_agent" text null, "duration_ms" integer null, "error_code" text null, "occurred_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_reporting_access_log_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_reporting_access_log_key_id" ON "dr_reporting_access_log" ("key_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_reporting_access_log_occurred_at" ON "dr_reporting_access_log" ("occurred_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_reporting_access_log_deleted_at" ON "dr_reporting_access_log" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "dr_cost_config" ("id" text not null, "brand" text not null, "version" integer not null, "status" text not null default 'active', "effective_from" timestamptz not null, "placeholder" boolean not null default true, "source" text not null, "notes" text null, "created_by" text null, "data" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_cost_config_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_cost_config_brand" ON "dr_cost_config" ("brand") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_cost_config_brand_version_unique" ON "dr_cost_config" ("brand", "version") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_cost_config_deleted_at" ON "dr_cost_config" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "dr_reporting_key" cascade;`);
    this.addSql(`drop table if exists "dr_reporting_access_log" cascade;`);
    this.addSql(`drop table if exists "dr_cost_config" cascade;`);
  }

}
