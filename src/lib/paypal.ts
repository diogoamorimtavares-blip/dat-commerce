import { createHash } from 'node:crypto'
import type { ChargeInput, ChargeResult } from './charger'
/** Minimal PayPal REST client (v2 Orders, vaulted `payment_source.paypal.vault_id`). Ported from datsites payments/paypal-provider.ts.
 *  PAYPAL_ENV=live → api-m.paypal.com; anything else (default) → sandbox. */
export const paypalBase = () => (process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com')
const base = paypalBase

let cached: { token: string; exp: number } | null = null
export const resetPaypalTokenCache = () => { cached = null }
export async function paypalToken(): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token
  const id = process.env.PAYPAL_CLIENT_ID, secret = process.env.PAYPAL_CLIENT_SECRET
  if (!id || !secret) throw new Error('paypal_not_configured')
  const r = await fetch(`${base()}/v1/oauth2/token`, { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' })
  if (!r.ok) throw new Error(`paypal_auth_${r.status}`)
  const j: any = await r.json()
  cached = { token: j.access_token, exp: Date.now() + Math.max(60, Number(j.expires_in ?? 300)) * 1000 }
  return j.access_token
}

export async function paypalApi(path: string, init: { method?: string; body?: unknown; requestId?: string } = {}) {
  const token = await paypalToken()
  const r = await fetch(`${base()}${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.requestId ? { 'PayPal-Request-Id': init.requestId } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const json: any = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(json?.message ?? `paypal_${r.status}`), { status: r.status, body: json })
  return json
}

const fmt = (minor: number) => (minor / 100).toFixed(2)

export async function paypalChargeVault(i: ChargeInput): Promise<ChargeResult> {
  try {
    const vaultId = i.payment_method_ref.replace(/^vault:/, '')
    const o = await paypalApi('/v2/checkout/orders', {
      method: 'POST', requestId: i.idempotency_key,
      body: { intent: 'CAPTURE', purchase_units: [{ amount: { currency_code: i.currency, value: fmt(i.amount_minor) }, description: i.description }], payment_source: { paypal: { vault_id: vaultId, stored_credential: { payment_initiator: 'MERCHANT', usage: 'SUBSEQUENT', usage_pattern: 'SUBSCRIPTION_POSTPAID' } } } },
    })
    const cap = o.purchase_units?.[0]?.payments?.captures?.[0]
    if (o.status === 'COMPLETED' && cap?.status !== 'DECLINED' && cap) {
      const b = cap.seller_receivable_breakdown ?? {}
      const m = (v: any) => (v?.value != null ? Math.round(Number(v.value) * 100) : null)
      return { ok: true, reference: cap.id, charge_id: cap.id, fee_minor: m(b.paypal_fee), net_minor: m(b.net_amount) }
    }
    return { ok: false, error_code: `paypal_${cap?.status ?? o.status ?? 'error'}`.toLowerCase(), requires_action: o.status === 'PAYER_ACTION_REQUIRED' }
  } catch (e: any) { return { ok: false, error_code: e?.body?.details?.[0]?.issue ?? e.message } }
}

/**
 * Webhook signature check through PayPal's verify-webhook-signature API (PAYPAL_WEBHOOK_ID = the id PayPal shows for the
 * webhook registered on the app). Fails closed: no webhook id / any API error → false.
 */
export async function verifyPaypalWebhook(headers: Record<string, any>, event: any, webhookId = process.env.PAYPAL_WEBHOOK_ID): Promise<boolean> {
  if (!webhookId) return false
  const h = (k: string) => { const v = headers[k] ?? headers[k.toLowerCase()]; return Array.isArray(v) ? v[0] : v }
  try {
    const r = await paypalApi('/v1/notifications/verify-webhook-signature', { method: 'POST', body: {
      auth_algo: h('paypal-auth-algo'), cert_url: h('paypal-cert-url'), transmission_id: h('paypal-transmission-id'), transmission_sig: h('paypal-transmission-sig'),
      transmission_time: h('paypal-transmission-time'), webhook_id: webhookId, webhook_event: event,
    } })
    return r.verification_status === 'SUCCESS'
  } catch { return false }
}

/** A setup token approved in the PayPal sheet (portal "update payment method") → a vault payment token ("vault:<id>"). */
export async function paypalVaultFromSetupToken(setupToken: string): Promise<string> {
  const t = await paypalApi('/v3/vault/payment-tokens', { method: 'POST', requestId: `pt:${createHash('sha256').update(setupToken).digest('hex').slice(0, 32)}`, body: { payment_source: { token: { id: setupToken, type: 'SETUP_TOKEN' } } } })
  return `vault:${t.id}`
}
