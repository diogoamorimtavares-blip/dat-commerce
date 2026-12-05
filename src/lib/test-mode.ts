import { timingSafeEqual } from 'node:crypto'
import { DrError } from './offers'

/**
 * Isolated test-order mode (production-safe). A request is in test mode only with a token equal to DR_TEST_TOKEN (constant-time).
 *  - kind 'test'       : manual_test payment even in production; order/subscription/events carry test=true.
 *  - kind 'controlled' : token + real=1 → REAL payment, controlled_test=true (held from fulfilment until released).
 * Both are excluded from fulfilment, Klaviyo, GA4/Measurement Protocol and Meta CAPI (test only: CAPI with META_TEST_EVENT_CODE).
 * Other streams: use isFulfilmentExcluded() / isTestRecord() — do not re-derive.
 */
export type TestKind = 'test' | 'controlled'
export interface TestFlags { test?: boolean; controlled_test?: boolean }

export function validTestToken(token: unknown): boolean {
  const secret = process.env.DR_TEST_TOKEN
  if (!secret || typeof token !== 'string' || !token) return false
  const a = Buffer.from(token), b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Resolve from (body flag | header | query). Wrong token => 403 (never silently downgraded to a live order). Absent => null. */
export function resolveTestMode(src: { flag?: { token?: string; real?: boolean }; headerToken?: unknown; real?: unknown }): TestKind | null {
  const token = src.flag?.token ?? (Array.isArray(src.headerToken) ? src.headerToken[0] : src.headerToken)
  if (token === undefined || token === '') return null
  if (!validTestToken(token)) throw new DrError('invalid_test_token', 'invalid test token', 403)
  const real = src.flag?.real === true || src.real === '1' || src.real === 'true' || src.real === true
  return real ? 'controlled' : 'test'
}
export const fromRequest = (req: any, flag?: { token?: string; real?: boolean }) =>
  resolveTestMode({ flag, headerToken: req.headers?.['x-dr-test-token'], real: req.query?.real ?? req.headers?.['x-dr-test-real'] })

export const flagsOf = (kind: TestKind | null | undefined): TestFlags => (kind === 'test' ? { test: true } : kind === 'controlled' ? { controlled_test: true } : {})
/** Reads flags from any carrier (cart dr meta, order dr snapshot, subscription row, lifecycle event). */
export const isTestRecord = (x: any): boolean => !!(x?.test || x?.controlled_test)
/** Never send to fulfilment: test always; controlled until explicitly released (metadata.fulfilment_release / dr.fulfilment_release) or refunded-and-released by an operator. */
export function isFulfilmentExcluded(order: any): boolean {
  const dr = order?.metadata?.dr ?? {}, m = order?.metadata ?? {}
  if (dr.test || m.test) return true
  if (dr.controlled_test || m.controlled_test) return !(m.fulfilment_release || dr.fulfilment_release)
  return false
}

/** manual_test is offered in production ONLY inside test mode. */
export function manualTestAllowed(kind: TestKind | null | undefined): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.DR_ALLOW_MANUAL_TEST === 'true' || kind === 'test'
}
