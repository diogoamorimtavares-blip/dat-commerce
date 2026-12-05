import { defineMiddlewares } from '@medusajs/framework/http'
// /store/dr/* is mounted under the standard /store publishable-key middleware; body parsing is default JSON.
// /hooks/supply/* keeps the raw body for HMAC verification (Supply → Medusa shipment notices).
export default defineMiddlewares({
  routes: [{ matcher: '/hooks/supply/*', method: ['POST'], bodyParser: { preserveRawBody: true } }],
})
