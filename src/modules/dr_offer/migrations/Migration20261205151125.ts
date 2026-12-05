import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205151125 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_offer_version" drop constraint if exists "dr_offer_version_offer_id_version_unique";`);
    this.addSql(`create table if not exists "dr_offer_version" ("id" text not null, "offer_id" text not null, "version" integer not null, "status" text not null default 'provisional', "brand" text not null, "data" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_offer_version_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_offer_version_offer_id" ON "dr_offer_version" ("offer_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_offer_version_brand" ON "dr_offer_version" ("brand") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_offer_version_deleted_at" ON "dr_offer_version" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_offer_version_offer_id_version_unique" ON "dr_offer_version" ("offer_id", "version") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "dr_offer_version" cascade;`);
  }

}
