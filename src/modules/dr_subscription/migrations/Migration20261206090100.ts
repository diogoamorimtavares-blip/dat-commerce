import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/** Payments stream: off-session renewal that needs customer authentication (SCA) — the pending intent the customer must confirm. */
export class Migration20261206090100 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" add column if not exists "payment_action" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "dr_subscription" drop column if exists "payment_action";`);
  }

}
