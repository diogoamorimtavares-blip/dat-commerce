import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205223000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "dr_fulfilment_outbox" ("id" text not null, "external_id" text not null, "order_id" text not null, "brand" text not null, "target" text not null, "status" text check ("status" in ('pending', 'held', 'sent', 'dead')) not null default 'pending', "attempts" integer not null default 0, "next_attempt_at" timestamptz not null, "last_error" text null, "payload" jsonb not null, "response" jsonb null, "sent_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "dr_fulfilment_outbox_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_fulfilment_outbox_order_id" ON "dr_fulfilment_outbox" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_fulfilment_outbox_brand" ON "dr_fulfilment_outbox" ("brand") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_fulfilment_outbox_deleted_at" ON "dr_fulfilment_outbox" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_dr_fulfilment_outbox_external_id_unique" ON "dr_fulfilment_outbox" ("external_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_dr_fulfilment_outbox_status_next_attempt_at" ON "dr_fulfilment_outbox" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "dr_fulfilment_outbox" cascade;`);
  }

}
