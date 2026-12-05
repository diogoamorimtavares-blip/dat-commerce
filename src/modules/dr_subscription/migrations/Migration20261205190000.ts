import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205190000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" add column if not exists "seller_entity" text null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" drop column if exists "seller_entity";`);
  }

}
