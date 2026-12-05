import { timingSafeEqual } from 'node:crypto'

/** Constant-time string compare (false on any length mismatch or an empty expected value). */
export function safeEqual(got: string, expected: string): boolean {
  if (!expected) return false
  const a = Buffer.from(String(got)), b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
