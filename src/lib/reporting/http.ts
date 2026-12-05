import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { hashMatches, parseKey, presentedKey } from './keys'
import { encodeCursor, parseParams, ReportingError, safeQuery, type Cursor, type ReportingParams } from './params'

/**
 * Every /reporting/v1/* request goes through reportingRoute(): API key → scope → brand restriction → rate limit →
 * handler → JSON envelope | bare JSON array | CSV, and ONE audit row (also for 401/403/429). Read-only: GET/HEAD only.
 */
export interface ReportingKeyRow { id: string; name: string; key_prefix: string; key_hash: string; scopes: string[]; brands: string[] | null; rate_limit_per_minute: number; revoked_at: Date | null; last_used_at?: Date | null }
export interface ReportingCtx { container: any; params: ReportingParams; key: ReportingKeyRow; now: Date }
export interface ReportingResult { rows: Record<string, any>[]; next?: Cursor | null; total?: number | null; meta?: Record<string, any> }

// ---------- rate limiting (fixed one-minute window per key, per process) ----------
const windows = new Map<string, { start: number; count: number }>()
export function rateCheck(keyId: string, limit: number, nowMs = Date.now()): { ok: boolean; remaining: number; resetSec: number } {
  const w = windows.get(keyId)
  const start = nowMs - (nowMs % 60_000)
  const cur = !w || w.start !== start ? { start, count: 0 } : w
  cur.count++
  windows.set(keyId, cur)
  return { ok: cur.count <= limit, remaining: Math.max(0, limit - cur.count), resetSec: Math.ceil((start + 60_000 - nowMs) / 1000) }
}
export const resetRateLimits = () => windows.clear()

// ---------- auth ----------
const lastTouched = new Map<string, number>()
export async function authenticate(container: any, headers: Record<string, any>, query: Record<string, any>): Promise<ReportingKeyRow> {
  const key = presentedKey(headers, query)
  if (!key) throw new ReportingError('unauthorized', 'API key required (Authorization: Bearer <key> or X-API-Key)', 401)
  const parsed = parseKey(key)
  if (!parsed) throw new ReportingError('unauthorized', 'invalid API key', 401)
  const svc: any = container.resolve('dr_reporting')
  const [row] = await svc.listDrReportingKeys({ key_prefix: parsed.prefix })
  if (!row || !hashMatches(key, row.key_hash)) throw Object.assign(new ReportingError('unauthorized', 'invalid API key', 401), { prefix: parsed.prefix })
  if (row.revoked_at) throw Object.assign(new ReportingError('key_revoked', 'API key revoked', 401), { keyRow: row })
  const t = lastTouched.get(row.id) ?? 0
  if (Date.now() - t > 60_000) { lastTouched.set(row.id, Date.now()); svc.updateDrReportingKeys({ id: row.id, last_used_at: new Date() }).catch(() => {}) }
  return row
}

/** A key restricted to brands can only read those brands; no ?brand means "my brands". */
export function applyKeyBrands(p: ReportingParams, key: ReportingKeyRow): ReportingParams {
  const allowed = Array.isArray(key.brands) && key.brands.length ? key.brands : null
  if (!allowed) return p
  if (!p.brands) return { ...p, brands: allowed }
  const bad = p.brands.filter(b => !allowed.includes(b))
  if (bad.length) throw new ReportingError('brand_forbidden', `this key cannot read brand(s): ${bad.join(', ')}`, 403)
  return p
}

// ---------- output ----------
const csvCell = (v: any) => {
  if (v === null || v === undefined) return ''
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v)
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}` // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
export function toCsv(rows: Record<string, any>[], columns?: string[]): string {
  const cols = columns ?? [...new Set(rows.flatMap(r => Object.keys(r)))]
  return [cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\n') + '\n'
}

function nextUrl(req: MedusaRequest, next: Cursor | null, p: ReportingParams): string | null {
  if (!next) return null
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(req.query ?? {})) if (k !== 'cursor' && k !== 'page' && k !== 'api_key') q.set(k, String(Array.isArray(v) ? v[0] : v))
  if (p.page) q.set('page', String(p.page + 1))
  else q.set('cursor', encodeCursor(next))
  const base = (process.env.REPORTING_PUBLIC_URL || process.env.MEDUSA_BACKEND_URL || '').replace(/\/$/, '')
  return `${base}${(req as any).path ?? req.url?.split('?')[0]}?${q.toString()}`
}

const svcOf = (c: any): any => { try { return c.resolve('dr_reporting') } catch { return null } }
async function audit(container: any, a: Record<string, any>) {
  const s = svcOf(container)
  if (!s) return
  await s.createDrReportingAccessLogs({ ...a, occurred_at: new Date() }).catch((e: any) => console.error('[reporting] audit write failed', e?.message))
}

export function reportingRoute(endpoint: string, handler: (ctx: ReportingCtx) => Promise<ReportingResult>) {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    const started = Date.now()
    const container = req.scope
    const ip = String(req.headers['cf-connecting-ip'] ?? req.headers['x-forwarded-for'] ?? (req as any).ip ?? '').split(',')[0].trim() || null
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300) || null
    const query = safeQuery(req.query as any)
    let key: ReportingKeyRow | null = null
    let prefix: string | null = null
    let rows: number | null = null
    let pii = false
    let status = 200
    let errorCode: string | null = null
    let send: () => void = () => {}
    res.setHeader('Cache-Control', 'no-store')
    try {
      try { key = await authenticate(container, req.headers as any, req.query as any) } catch (e: any) { prefix = e.prefix ?? e.keyRow?.key_prefix ?? null; if (e.keyRow) key = e.keyRow; throw e }
      prefix = key.key_prefix
      const rl = rateCheck(key.id, key.rate_limit_per_minute || 60)
      res.setHeader('X-RateLimit-Limit', String(key.rate_limit_per_minute || 60))
      res.setHeader('X-RateLimit-Remaining', String(rl.remaining))
      res.setHeader('X-RateLimit-Reset', String(rl.resetSec))
      if (!rl.ok) { res.setHeader('Retry-After', String(rl.resetSec)); throw new ReportingError('rate_limited', 'rate limit exceeded', 429) }
      let params = applyKeyBrands(parseParams(req.query as any), key)
      if (params.pii) {
        if (!(key.scopes ?? []).includes('pii')) throw new ReportingError('pii_scope_required', 'this key does not have the pii scope', 403)
        pii = true
      }
      const now = new Date()
      const out = await handler({ container, params, key, now })
      rows = out.rows.length
      const next = out.next ?? null
      const url = nextUrl(req, next, params)
      if (url) res.setHeader('Link', `<${url}>; rel="next"`)
      res.setHeader('X-Has-More', next ? 'true' : 'false')
      if (next) res.setHeader('X-Next-Cursor', encodeCursor(next))
      if (out.total !== undefined && out.total !== null) res.setHeader('X-Total-Count', String(out.total))
      if (params.format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8')
        res.setHeader('Content-Disposition', `inline; filename="${endpoint}_${params.start_date}_${params.end_date}.csv"`)
        const body = toCsv(out.rows)
        send = () => res.status(200).send(body)
      } else if (!params.envelope) {
        send = () => res.status(200).json(out.rows as any)
      } else {
        const body = {
          data: out.rows,
          pagination: { limit: params.limit, page: params.page, has_more: !!next, next_cursor: next ? encodeCursor(next) : null, next_url: url, total: out.total ?? null },
          meta: {
            endpoint, start_date: params.start_date, end_date: params.end_date, timezone: 'UTC', currency: 'EUR', money: 'minor units (integer cents) + decimal twin',
            brands: params.brands, markets: params.markets, include_test: params.include_test, pii: params.pii, generated_at: now.toISOString(), row_count: out.rows.length, ...(out.meta ?? {}),
          },
        }
        send = () => res.status(200).json(body as any)
      }
    } catch (e: any) {
      status = e instanceof ReportingError ? e.status : 500
      errorCode = e instanceof ReportingError ? e.code : 'internal_error'
      if (status === 500) console.error('[reporting]', endpoint, e)
      if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="dat-commerce-reporting"')
      const body = { code: errorCode, message: status === 500 ? 'internal error' : e.message }
      send = () => res.status(status).json(body as any)
    }
    // audit BEFORE the response leaves, so a consumer can never read data that was not logged
    await audit(container, { key_id: key?.id ?? null, key_prefix: prefix, endpoint, query, status, rows, pii, ip, user_agent: ua, duration_ms: Date.now() - started, error_code: errorCode })
    send()
  }
}
