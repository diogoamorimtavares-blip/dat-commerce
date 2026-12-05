import { createHmac, timingSafeEqual } from 'node:crypto'

/** Signature scheme shared with Supply (both directions): HMAC-SHA256(secret, `${timestamp}.${rawBody}`), hex, header `sha256=<hex>`. */
export function sign(secret: string, timestamp: number, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`
}

/** Constant-time verify with a replay window (default 5 min). */
export function verify(secret: string | undefined, timestamp: string | null | undefined, rawBody: string, header: string | null | undefined, now = Date.now(), toleranceS = 300): boolean {
  if (!secret || !timestamp || !header) return false
  const ts = Number(timestamp)
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > toleranceS) return false
  const want = Buffer.from(sign(secret, ts, rawBody)), got = Buffer.from(header)
  return want.length === got.length && timingSafeEqual(want, got)
}
