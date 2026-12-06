import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/** Ritora sprint 2026-12-06: recurring add-ons. `lines` = every recurring line (pack + add-ons). Nullable, no backfill:
 *  existing subscriptions keep charging items × renewal_price_minor exactly as before (never silently changed). */
export class Migration20261208100000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" add column if not exists "lines" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" drop column if exists "lines";`);
  }

}
