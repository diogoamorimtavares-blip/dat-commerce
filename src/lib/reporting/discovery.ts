/** Permanent production hostname of the reporting API (Reportslayer's base URL is `${PRODUCTION_BASE_URL}/reporting/v1`). */
export const PRODUCTION_BASE_URL = 'https://medusa.datops.dev'
export const REPORTING_ENDPOINTS = ['orders', 'subscriptions', 'renewals', 'dunning', 'customers', 'refunds', 'upsells', 'costs', 'costs/config', 'daily_summary', 'funnel_daily'] as const

/** The unauthenticated discovery document served at GET /reporting/v1 (no data). */
export function discoveryDoc() {
  const base = `${PRODUCTION_BASE_URL}/reporting/v1`
  return {
    name: 'DAT Commerce reporting API', version: 'v1', base_url: base, docs: 'docs/REPORTING_API.md, docs/REPORTSLAYER.md',
    auth: 'Authorization: Bearer <key> (or X-API-Key: <key>, or HTTP Basic with the key as password)',
    params: {
      start_date: 'YYYY-MM-DD (inclusive, UTC)', end_date: 'YYYY-MM-DD (inclusive, UTC)',
      date_field: 'created_at|updated_at (orders, costs, subscriptions: incremental sync on updated_at)', brand: 'csv', market: 'csv',
      include_test: '1 to include test/controlled_test', pii: '1 (key with pii scope) adds plain email', limit: '1..10000 (default 1000)',
      cursor: 'from pagination.next_cursor', page: '1-based alternative to cursor', format: 'json|csv', envelope: '0 → bare JSON array (pagination in Link / X-Next-Cursor headers)',
    },
    endpoints: REPORTING_ENDPOINTS.map(e => `/reporting/v1/${e}`),
    endpoint_urls: REPORTING_ENDPOINTS.map(e => `${base}/${e}`),
  }
}
