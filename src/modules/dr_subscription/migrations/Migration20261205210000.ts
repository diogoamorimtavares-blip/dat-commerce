import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205210000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" add column if not exists "test" boolean not null default false, add column if not exists "controlled_test" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" drop column if exists "test", drop column if exists "controlled_test";`);
  }

}
