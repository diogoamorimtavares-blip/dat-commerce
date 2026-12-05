import type { ChargeInput, ChargeResult } from './charger'
/** Minimal PayPal REST client (v2 Orders, vaulted `payment_source.paypal.vault_id`). Ported from datsites payments/paypal-provider.ts. */
const base = () => (process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com')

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
    return o.status === 'COMPLETED' && cap ? { ok: true, reference: cap.id } : { ok: false, error_code: `paypal_${o.status ?? 'error'}` }
  } catch (e: any) { return { ok: false, error_code: e?.body?.details?.[0]?.issue ?? e.message } }
}
