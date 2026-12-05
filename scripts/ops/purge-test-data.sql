-- purge-test-data.sql: remove TEST orders/carts/customers/payments/subscriptions before going live.
-- Keeps products, offers, regions, sales channel, publishable keys, users, shipping/tax config, offer versions.
-- Usage (VPS):  docker compose -p dc-staging exec -T postgres psql -U medusa -d medusa -v cutoff="'2026-12-05T18:00:00Z'" [-v commit=1] -f - < scripts/ops/purge-test-data.sql
-- Prints counts first. Dry run by default (ROLLBACK). Aborts if ANY root row is newer than :cutoff (i.e. a real order may exist).
\set ON_ERROR_STOP on
\if :{?cutoff} \else \echo 'pass -v cutoff="'"'"'<ISO timestamp>'"'"'"'  \quit \endif
BEGIN;
CREATE TEMP TABLE _roots(t text);
INSERT INTO _roots SELECT unnest(ARRAY['order','cart','customer','payment_collection','dr_subscription','dr_event_log','dr_subscription_command_log']) ;
SELECT set_config('purge.cutoff', :cutoff, true);
DO $$
DECLARE r record; n bigint; newer bigint; cut timestamptz := current_setting('purge.cutoff')::timestamptz;
BEGIN
  FOR r IN SELECT t FROM _roots LOOP
    IF to_regclass(format('%I', r.t)) IS NULL THEN RAISE NOTICE 'skip (absent): %', r.t; CONTINUE; END IF;
    EXECUTE format('SELECT count(*) FROM %I', r.t) INTO n;
    EXECUTE format('SELECT count(*) FROM %I WHERE created_at >= $1', r.t) INTO newer USING cut;
    RAISE NOTICE '% : % rows (% created at/after cutoff)', r.t, n, newer;
    IF newer > 0 THEN RAISE EXCEPTION 'refusing: % has % rows at/after cutoff %, possible real data', r.t, newer, cut; END IF;
  END LOOP;
END $$;
-- Kept (for the record):
SELECT 'KEEP product' k, count(*) FROM product UNION ALL SELECT 'KEEP region', count(*) FROM region UNION ALL
SELECT 'KEEP sales_channel', count(*) FROM sales_channel UNION ALL SELECT 'KEEP api_key', count(*) FROM api_key UNION ALL
SELECT 'KEEP dr_offer_version', count(*) FROM dr_offer_version WHERE to_regclass('dr_offer_version') IS NOT NULL;
-- Delete. CASCADE only reaches tables that reference these roots (line items, payments, captures, refunds, addresses...).
TRUNCATE "order","cart","customer","payment_collection" CASCADE;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['dr_subscription','dr_event_log','dr_subscription_command_log','order_cart','cart_payment_collection','order_payment_collection','order_fulfillment','cart_promotion','order_promotion'] LOOP
    IF to_regclass(format('%I', t)) IS NOT NULL THEN EXECUTE format('TRUNCATE %I CASCADE', t); END IF;
  END LOOP; END $$;
SELECT 'AFTER order' k, count(*) FROM "order" UNION ALL SELECT 'AFTER customer', count(*) FROM customer UNION ALL SELECT 'AFTER product', count(*) FROM product UNION ALL SELECT 'AFTER region', count(*) FROM region;
\if :{?commit} \echo COMMIT; COMMIT; \else \echo 'DRY RUN: ROLLBACK (re-run with -v commit=1)'; ROLLBACK; \endif
