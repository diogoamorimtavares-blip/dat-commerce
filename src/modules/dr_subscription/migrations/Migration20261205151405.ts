import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205151405 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" add column if not exists "multi_user" boolean not null default false, add column if not exists "first_failed_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" drop column if exists "multi_user", drop column if exists "first_failed_at";`);
  }

}
