import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { ChargeInput, ChargeResult } from './charger'

/** Airwallex Payment Acceptance client. Demo environment unless AIRWALLEX_ENV=prod. HTTP is injectable for tests. */
export const awxBase = () => (process.env.AIRWALLEX_ENV === 'prod' ? 'https://api.airwallex.com' : 'https://api-demo.airwallex.com')
let httpImpl: typeof fetch = (u, i) => fetch(u, i)
export const setAirwallexHttp = (f: typeof fetch | null) => { httpImpl = f ?? ((u, i) => fetch(u, i)); tokenCache = null }
let tokenCache: { token: string; exp: number } | null = null

async function token(): Promise<string> {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.token
  const r = await httpImpl(`${awxBase()}/api/v1/authentication/login`, { method: 'POST', headers: { 'x-client-id': process.env.AIRWALLEX_CLIENT_ID ?? '', 'x-api-key': process.env.AIRWALLEX_API_KEY ?? '', 'Content-Type': 'application/json' } })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok || !j.token) throw new Error(`airwallex_auth_${r.status}`)
  tokenCache = { token: j.token, exp: Date.now() + 25 * 60_000 }
  return j.token
}
export async function awx(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  const r = await httpImpl(`${awxBase()}/api/v1${path}`, { method, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(j?.message ?? `airwallex_${r.status}`), { status: r.status, code: j?.code, body: j })
  return j
}
const major = (minor: number) => Number((minor / 100).toFixed(2))

/** One Airwallex customer per buyer email (stable request_id => idempotent), needed to store a PaymentConsent. */
export async function awxCreateCustomer(email: string): Promise<string> {
  const mid = `ritora_${createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 24)}`
  const c = await awx('/pa/customers/create', { request_id: `cust:${mid}`, merchant_customer_id: mid, email })
  return c.id
}
/** PaymentIntent for card / Apple Pay / Google Pay. With customer_id the browser confirms with
 *  payment_consent {next_triggered_by:'merchant', merchant_trigger_reason:'scheduled'} to store a merchant-initiated consent. */
export async function awxCreateIntent(p: { amount_minor: number; currency: string; request_id: string; merchant_order_id: string; customer_id?: string; return_url?: string; session_id?: string; metadata?: Record<string, string> }) {
  const metadata = { ...(p.metadata ?? {}), ...(p.session_id ? { session_id: p.session_id } : {}) }
  return awx('/pa/payment_intents/create', {
    request_id: p.request_id, amount: major(p.amount_minor), currency: p.currency.toUpperCase(), merchant_order_id: p.merchant_order_id,
    ...(p.customer_id ? { customer_id: p.customer_id } : {}), ...(p.return_url ? { return_url: p.return_url } : {}),
    ...(Object.keys(metadata).length ? { metadata } : {}), descriptor: 'Ritora',
  })
}
/** Server-side PaymentConsent (merchant-initiated, scheduled), e.g. to re-verify a stored method. Returns the consent; verify client-side via its client_secret. */
export async function awxCreateConsent(p: { customer_id: string; request_id: string }) {
  return awx('/pa/payment_consents/create', { request_id: p.request_id, customer_id: p.customer_id, next_triggered_by: 'merchant', merchant_trigger_reason: 'scheduled', requires_cvc: false, payment_method: { type: 'card' } })
}

/** Webhook: x-signature = hex HMAC-SHA256(secret, x-timestamp + rawBody). Rejects stale timestamps (> 5 min). */
export function verifyAirwallexWebhook(rawBody: string, headers: Record<string, string | undefined>, secret = process.env.AIRWALLEX_WEBHOOK_SECRET, now = Date.now()): boolean {
  const ts = headers['x-timestamp'], sig = headers['x-signature']
  if (!secret || !ts || !sig) return false
  if (Math.abs(now - Number(ts)) > 5 * 60_000) return false
  const exp = createHmac('sha256', secret).update(ts + rawBody).digest('hex')
  return exp.length === sig.length && timingSafeEqual(Buffer.from(exp), Buffer.from(sig))
}

/** Merchant-initiated renewal on a stored PaymentConsent. ref = "awx:<customer_id>|<consent_id>". */
export async function awxChargeConsent(i: ChargeInput): Promise<ChargeResult> {
  try {
    const [customer, consent] = i.payment_method_ref.replace(/^awx:/, '').split('|')
    const intent = await awxCreateIntent({ amount_minor: i.amount_minor, currency: i.currency, request_id: `${i.idempotency_key}:intent`, merchant_order_id: i.idempotency_key, customer_id: customer, metadata: i.metadata })
    const c = await awx(`/pa/payment_intents/${intent.id}/confirm`, { request_id: `${i.idempotency_key}:confirm`, customer_id: customer, payment_consent_reference: { id: consent }, payment_method_options: { card: { auto_capture: true } } })
    return c.status === 'SUCCEEDED'
      ? { ok: true, reference: c.id, charge_id: c.latest_payment_attempt?.id ?? null, fee_minor: null } // Airwallex fees arrive with settlement (financial transactions): reconciled later
      : { ok: false, error_code: `airwallex_${String(c.status ?? 'error').toLowerCase()}`, requires_action: c.status === 'REQUIRES_CUSTOMER_ACTION', intent_id: intent.id }
  } catch (e: any) { return { ok: false, error_code: e?.code ?? e.message } }
}
