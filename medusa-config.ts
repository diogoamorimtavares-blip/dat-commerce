import { loadEnv, defineConfig, Modules } from '@medusajs/framework/utils'

loadEnv(process.env.NODE_ENV || 'development', process.cwd())

// NODE_ENV=test is hermetic: never the shared dev Redis (loadEnv re-reads .env and would otherwise couple the suite's event bus to `medusa develop` and other streams).
const redisUrl = process.env.NODE_ENV === 'test' ? undefined : process.env.REDIS_URL
// pp_system_default (built-in manual provider) is always available as the test provider.
const paymentProviders: any[] = []
if (process.env.STRIPE_API_KEY) {
  paymentProviders.push({
    // stock @medusajs/payment-stripe card provider + DR refund bookkeeping / off_session default (src/modules/payment-stripe-dr)
    resolve: './src/modules/payment-stripe-dr',
    id: 'stripe',
    options: {
      apiKey: process.env.STRIPE_API_KEY,
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
      capture: true,
      automaticPaymentMethods: true, // cards, Apple Pay, Google Pay, Link
      paymentDescription: 'Ritora',
    },
  })
}
if (process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET) {
  paymentProviders.push({
    resolve: './src/modules/payment-paypal',
    id: 'paypal',
    options: {
      clientId: process.env.PAYPAL_CLIENT_ID,
      clientSecret: process.env.PAYPAL_CLIENT_SECRET,
      env: process.env.PAYPAL_ENV || 'sandbox', // 'live' switches to api-m.paypal.com
    },
  })
}

if (process.env.AIRWALLEX_CLIENT_ID && process.env.AIRWALLEX_API_KEY) {
  paymentProviders.push({ resolve: './src/modules/payment-airwallex', id: 'airwallex', options: {} })
}

const redisModules = redisUrl
  ? [
      { key: Modules.EVENT_BUS, resolve: '@medusajs/medusa/event-bus-redis', options: { redisUrl } },
      { key: Modules.CACHE, resolve: '@medusajs/medusa/cache-redis', options: { redisUrl } },
      { key: Modules.LOCKING, resolve: '@medusajs/medusa/locking', options: {
          providers: [{ resolve: '@medusajs/medusa/locking-redis', id: 'locking-redis', is_default: true, options: { redisUrl } }],
      } },
      { key: Modules.WORKFLOW_ENGINE, resolve: '@medusajs/medusa/workflow-engine-redis', options: { redis: { redisUrl } } },
    ]
  : []

export default defineConfig({
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    redisUrl,
    workerMode: (process.env.MEDUSA_WORKER_MODE as 'shared' | 'worker' | 'server') || 'shared',
    http: {
      storeCors: process.env.STORE_CORS || '',
      adminCors: process.env.ADMIN_CORS || '',
      authCors: process.env.AUTH_CORS || '',
      jwtSecret: process.env.JWT_SECRET || 'supersecret',
      cookieSecret: process.env.COOKIE_SECRET || 'supersecret',
    },
  },
  admin: {
    disable: process.env.DISABLE_MEDUSA_ADMIN === 'true',
    backendUrl: process.env.MEDUSA_BACKEND_URL,
  },
  modules: [
    ...redisModules,
    { resolve: '@medusajs/medusa/payment', options: { providers: paymentProviders } },
    { resolve: './src/modules/dr_offer', key: 'dr_offer' },
    { resolve: './src/modules/dr_subscription', key: 'dr_subscription' },
    { resolve: './src/modules/dr_subscription_request', key: 'dr_subscription_request' },
    { resolve: './src/modules/dr_event', key: 'dr_event' },
    { resolve: './src/modules/dr_fulfilment', key: 'dr_fulfilment' },
    { resolve: './src/modules/dr_reporting', key: 'dr_reporting' },
  ],
})
