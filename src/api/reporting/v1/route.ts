import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
/** GET /reporting/v1 — unauthenticated discovery document (no data). */
export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    name: 'DAT Commerce reporting API', version: 'v1', docs: 'docs/REPORTING_API.md',
    auth: 'Authorization: Bearer <key> (or X-API-Key: <key>, or HTTP Basic with the key as password)',
    params: { start_date: 'YYYY-MM-DD (inclusive, UTC)', end_date: 'YYYY-MM-DD (inclusive, UTC)', brand: 'csv', market: 'csv', include_test: '1 to include test/controlled_test', pii: '1 (key with pii scope) adds plain email', limit: '1..10000 (default 1000)', cursor: 'from pagination.next_cursor', page: '1-based alternative to cursor', format: 'json|csv', envelope: '0 → bare JSON array (pagination in Link / X-Next-Cursor headers)' },
    endpoints: ['orders', 'subscriptions', 'renewals', 'dunning', 'customers', 'refunds', 'upsells', 'costs', 'costs/config', 'daily_summary'].map(e => `/reporting/v1/${e}`),
  } as any)
}
