// Hermetic test env. medusa-config's loadEnv() re-reads .env AFTER this file, and dotenv never overrides an
// already-defined variable — so blank (not delete) anything that would couple the suite to shared dev services
// (Redis event bus shared with `medusa develop` and other streams) or to real payment accounts.
process.env.NODE_ENV = 'test'
process.env.DR_BFF_SECRET = 'test-bff'
process.env.FULFILMENT_TARGET = 'none' // paid orders are held in dr_fulfilment_outbox, never sent
for (const k of ['REDIS_URL', 'STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY', 'FULFILMENT_TARGET_RITORA', 'SUPPLY_INGEST_URL', 'SUPPLY_INGEST_SECRET', 'DR_BRAND_REGISTRY_JSON', 'DR_BRAND_REGISTRY_FILE', 'DR_PAYMENT_PROVIDER_ORDER', 'DR_PAYMENT_ENTITY_STRIPE', 'DR_PAYMENT_ENTITY_PAYPAL', 'DR_PAYMENT_ENTITY_AIRWALLEX', 'DR_CHECKOUT_SUCCESS_URL']) process.env[k] = ''
process.env.DB_HOST = process.env.DB_HOST || 'localhost'
process.env.DB_USERNAME = process.env.DB_USERNAME || 'medusa_dev'
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'medusa_dev'
// own database per process so parallel streams / reruns never collide
process.env.DB_TEMP_NAME = process.env.DB_TEMP_NAME || `dc_commerce_it_${process.pid}`
// The seed tracks inventory (manage_inventory, RITORA_INITIAL_STOCK default 0): stock the test warehouse so checkouts can
// reserve. Only NEW levels in the per-process test DB get this quantity.
if (process.env.TEST_TYPE === 'integration:http') process.env.RITORA_INITIAL_STOCK = process.env.RITORA_INITIAL_STOCK || '1000000'
