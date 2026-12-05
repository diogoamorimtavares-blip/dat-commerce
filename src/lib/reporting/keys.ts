import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Reporting API keys (per consumer, e.g. one for Reportslayer). Format: `dcr_<prefix12>_<secret43>`.
 *  - prefix: 12 hex chars, public, unique, used to find the row and shown in lists / audit logs.
 *  - secret: 32 random bytes base64url. The full key is shown ONCE at creation; only sha256(full key) is stored.
 * Scopes: 'read' (every key) and optional 'pii' (may request ?pii=1 → plain email). brands: null = all brands.
 */
export type ReportingScope = 'read' | 'pii'
export const SCOPES: ReportingScope[] = ['read', 'pii']
const KEY_RE = /^dcr_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/

export const hashKey = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex')

export function generateKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString('hex')
  const key = `dcr_${prefix}_${randomBytes(32).toString('base64url')}`
  return { key, prefix, hash: hashKey(key) }
}

export const parseKey = (key: string): { prefix: string } | null => {
  const m = KEY_RE.exec(key.trim())
  return m ? { prefix: m[1] } : null
}

export function hashMatches(key: string, storedHash: string): boolean {
  const a = Buffer.from(hashKey(key), 'hex'), b = Buffer.from(String(storedHash), 'hex')
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

/**
 * Extract a presented key. Accepted, in order: `Authorization: Bearer <key>`, `X-API-Key: <key>`,
 * `Authorization: Basic base64(<anything>:<key>)` (or `<key>:`). `?api_key=` only when REPORTING_ALLOW_QUERY_KEY=true
 * (for Google Sheets IMPORTDATA, which cannot send headers; query strings end up in proxy logs, so it is off by default).
 */
export function presentedKey(headers: Record<string, any>, query: Record<string, any> = {}, env: NodeJS.ProcessEnv = process.env): string | null {
  const auth = String(headers['authorization'] ?? '').trim()
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim() || null
  const x = headers['x-api-key']
  if (x) return String(Array.isArray(x) ? x[0] : x).trim() || null
  if (/^basic\s+/i.test(auth)) {
    const raw = Buffer.from(auth.replace(/^basic\s+/i, ''), 'base64').toString('utf8')
    const i = raw.indexOf(':')
    const user = i < 0 ? raw : raw.slice(0, i), pass = i < 0 ? '' : raw.slice(i + 1)
    return (parseKey(pass) ? pass : parseKey(user) ? user : null)
  }
  if (env.REPORTING_ALLOW_QUERY_KEY === 'true' && query.api_key) return String(query.api_key).trim() || null
  return null
}

export function normaliseScopes(input: unknown): ReportingScope[] {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : []
  const out = new Set<ReportingScope>(['read'])
  for (const s of list.map(x => String(x).trim()).filter(Boolean)) {
    if (!SCOPES.includes(s as ReportingScope)) throw new Error(`unknown scope "${s}" (allowed: ${SCOPES.join(', ')})`)
    out.add(s as ReportingScope)
  }
  return [...out]
}

/** Key-management operations shared by the admin route and the CLI script. Never returns the hash. */
const svc = (c: any): any => c.resolve('dr_reporting')
export const publicKey = (k: any) => ({
  id: k.id, name: k.name, key_prefix: k.key_prefix, scopes: k.scopes, brands: k.brands ?? null, rate_limit_per_minute: k.rate_limit_per_minute,
  created_by: k.created_by ?? null, created_at: k.created_at, last_used_at: k.last_used_at ?? null, revoked_at: k.revoked_at ?? null, active: !k.revoked_at,
})

export async function createReportingKey(container: any, input: { name: string; scopes?: unknown; brands?: string[] | null; rate_limit_per_minute?: number; created_by?: string }) {
  const name = String(input?.name ?? '').trim()
  if (!name) throw new Error('name required')
  const rate = input.rate_limit_per_minute === undefined ? 60 : Number(input.rate_limit_per_minute)
  if (!Number.isInteger(rate) || rate < 1 || rate > 6000) throw new Error('rate_limit_per_minute must be 1..6000')
  const brands = input.brands?.length ? input.brands.map(b => String(b).trim().toLowerCase()).filter(Boolean) : null
  const g = generateKey()
  const row = await svc(container).createDrReportingKeys({
    name, key_prefix: g.prefix, key_hash: g.hash, scopes: normaliseScopes(input.scopes), brands, rate_limit_per_minute: rate, created_by: input.created_by ?? null,
  })
  return { key: g.key, ...publicKey(row) }
}

export async function listReportingKeys(container: any) {
  const rows = await svc(container).listDrReportingKeys({}, { order: { created_at: 'DESC' } })
  return rows.map(publicKey)
}

/** Revoke by id or key_prefix. Idempotent. */
export async function revokeReportingKey(container: any, idOrPrefix: string) {
  const s = svc(container)
  let [k] = await s.listDrReportingKeys({ id: idOrPrefix })
  if (!k) [k] = await s.listDrReportingKeys({ key_prefix: idOrPrefix })
  if (!k) throw new Error(`reporting key ${idOrPrefix} not found`)
  if (!k.revoked_at) k = await s.updateDrReportingKeys({ id: k.id, revoked_at: new Date() })
  return publicKey(k)
}
