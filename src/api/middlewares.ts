import { defineMiddlewares } from '@medusajs/framework/http'
// /store/dr/* is mounted under the standard /store publishable-key middleware; body parsing is default JSON.
export default defineMiddlewares({ routes: [] })
