import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/** Coupons: renewal-flagged checkout promotions snapshotted on the subscription (default null = first order only). */
export class Migration20261207100000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" add column if not exists "renewal_promotions" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" drop column if exists "renewal_promotions";`);
  }

}
