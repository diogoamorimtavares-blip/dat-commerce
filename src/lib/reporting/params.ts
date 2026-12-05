/** Query-parameter contract shared by every /reporting/v1/* endpoint. */
export class ReportingError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message) }
}

export interface ReportingParams {
  start: Date                // inclusive, 00:00:00Z of start_date
  end: Date                  // exclusive, 00:00:00Z of the day after end_date
  start_date: string
  end_date: string
  brands: string[] | null
  markets: string[] | null
  include_test: boolean
  pii: boolean
  limit: number
  cursor: Cursor | null
  page: number | null
  format: 'json' | 'csv'
  envelope: boolean
  date_field: 'created_at' | 'updated_at'
  outcomes: string[] | null
}
export type Cursor = { t: string; id: string } | { o: number }

export const DEFAULT_LIMIT = 1000
export const MAX_LIMIT = 10000
export const DEFAULT_DAYS = 30
export const MAX_RANGE_DAYS = 1100

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const one = (v: any): string | undefined => (v === undefined || v === null ? undefined : String(Array.isArray(v) ? v[0] : v))
const truthy = (v: any) => ['1', 'true', 'yes'].includes(String(one(v) ?? '').toLowerCase())
const list = (v: any): string[] | null => {
  const s = one(v)
  if (!s) return null
  const out = s.split(',').map(x => x.trim().toLowerCase()).filter(Boolean)
  for (const x of out) if (!/^[a-z0-9_-]{1,40}$/.test(x)) throw new ReportingError('invalid_filter', `invalid filter value "${x}"`)
  return out.length ? out : null
}
function parseDate(s: string, name: string): Date {
  if (!DATE_RE.test(s)) throw new ReportingError('invalid_date', `${name} must be YYYY-MM-DD`)
  const d = new Date(`${s}T00:00:00Z`)
  if (isNaN(+d) || d.toISOString().slice(0, 10) !== s) throw new ReportingError('invalid_date', `${name} is not a valid date`)
  return d
}

export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url')
export function decodeCursor(s: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'))
    if (c && typeof c.o === 'number' && Number.isInteger(c.o) && c.o >= 0) return { o: c.o }
    if (c && typeof c.t === 'string' && typeof c.id === 'string' && !isNaN(+new Date(c.t))) return { t: c.t, id: c.id }
  } catch { /* fallthrough */ }
  throw new ReportingError('invalid_cursor', 'cursor is invalid or expired')
}

/**
 * start_date / end_date: YYYY-MM-DD, both INCLUSIVE, UTC days (aliases: date_from / date_to, since / until).
 * Default: the last 30 days ending today (UTC). Pagination: ?limit (≤10000) + ?cursor (opaque, from the previous page) or ?page (1-based).
 */
export function parseParams(q: Record<string, any>, now = new Date()): ReportingParams {
  const today = now.toISOString().slice(0, 10)
  const endStr = one(q.end_date) ?? one(q.date_to) ?? one(q.until) ?? today
  const endDay = parseDate(endStr, 'end_date')
  const startStr = one(q.start_date) ?? one(q.date_from) ?? one(q.since) ?? new Date(+endDay - (DEFAULT_DAYS - 1) * 86400_000).toISOString().slice(0, 10)
  const start = parseDate(startStr, 'start_date')
  if (start > endDay) throw new ReportingError('invalid_date_range', 'start_date must be on or before end_date')
  if ((+endDay - +start) / 86400_000 + 1 > MAX_RANGE_DAYS) throw new ReportingError('date_range_too_large', `date range is limited to ${MAX_RANGE_DAYS} days; page through history in windows`)
  const limitRaw = one(q.limit) ?? one(q.per_page) ?? one(q.page_size)
  const limit = limitRaw === undefined ? DEFAULT_LIMIT : Number(limitRaw)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new ReportingError('invalid_limit', `limit must be 1..${MAX_LIMIT}`)
  const pageRaw = one(q.page)
  const page = pageRaw === undefined ? null : Number(pageRaw)
  if (page !== null && (!Number.isInteger(page) || page < 1)) throw new ReportingError('invalid_page', 'page must be an integer >= 1')
  const cursorRaw = one(q.cursor)
  if (cursorRaw && page !== null) throw new ReportingError('invalid_pagination', 'use either cursor or page, not both')
  const format = (one(q.format) ?? 'json').toLowerCase()
  if (format !== 'json' && format !== 'csv') throw new ReportingError('invalid_format', 'format must be json or csv')
  const df = (one(q.date_field) ?? 'created_at').toLowerCase()
  if (df !== 'created_at' && df !== 'updated_at') throw new ReportingError('invalid_date_field', 'date_field must be created_at or updated_at')
  const env = one(q.envelope)
  return {
    start, end: new Date(+endDay + 86400_000), start_date: startStr, end_date: endStr,
    brands: list(q.brand), markets: list(q.market),
    include_test: truthy(q.include_test), pii: truthy(q.pii),
    limit, cursor: cursorRaw ? decodeCursor(cursorRaw) : null, page,
    format: format as 'json' | 'csv', envelope: env === undefined ? true : truthy(env), date_field: df as 'created_at' | 'updated_at', outcomes: list(q.outcome),
  }
}

/** Offset for in-memory (aggregated) endpoints. */
export function offsetOf(p: ReportingParams): number {
  if (p.page) return (p.page - 1) * p.limit
  if (p.cursor && 'o' in p.cursor) return p.cursor.o
  if (p.cursor) throw new ReportingError('invalid_cursor', 'cursor does not belong to this endpoint')
  return 0
}

/** Page an in-memory row list (aggregated endpoints). */
export function pageRows<T>(rows: T[], p: ReportingParams): { rows: T[]; next: Cursor | null; total: number } {
  const off = offsetOf(p)
  const slice = rows.slice(off, off + p.limit)
  return { rows: slice, next: off + p.limit < rows.length ? { o: off + p.limit } : null, total: rows.length }
}

/** The query echoed in meta / audit log, without secrets. */
export function safeQuery(q: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(q ?? {})) if (!/key|token|secret|password/i.test(k)) out[k] = String(one(v)).slice(0, 200)
  return out
}
