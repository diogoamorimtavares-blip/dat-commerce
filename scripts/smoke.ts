/* End-to-end smoke against a running server: offer → session → payment → complete (subscription) → portal commands → forced renewal.
   Usage: npm run smoke   (env: BASE=http://localhost:9000 PK=<publishable key> DR_BFF_SECRET=...) */
import { randomUUID } from 'node:crypto'
import { execSync } from 'node:child_process'
const BASE = process.env.BASE ?? 'http://localhost:9000'
const SECRET = process.env.DR_BFF_SECRET ?? 'dev-bff-secret'
let PK = process.env.PK ?? ''
const ok = (c: boolean, m: string) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) process.exitCode = 1 }
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', 'x-publishable-api-key': PK, ...headers }, body: body ? JSON.stringify(body) : undefined })
  const j: any = await r.json().catch(() => ({})); return { status: r.status, j }
}
async function main() {
  if (!PK) PK = execSync(`PGPASSWORD=medusa_dev psql -h localhost -U medusa_dev medusa_dev -tAc "select token from api_key where type='publishable' and title='Ritora storefront'"`).toString().trim()
  const h = await fetch(BASE + '/health'); ok(h.ok, 'health')
  const offer = await call('GET', '/store/dr/offers/ritora-relax?market=es'); ok(offer.status === 200 && offer.j.offer.version >= 1, `offer ${offer.j.offer?.offer_id}@${offer.j.offer?.version}`)
  const tier = offer.j.offer.tiers.find((t: any) => t.is_default)
  const attribution = { attribution_id: randomUUID(), first_touch: { at: new Date().toISOString(), landing_path: '/' }, last_touch: { at: new Date().toISOString(), landing_path: '/' }, market: 'es', device: 'mobile' }
  const s = await call('POST', '/store/dr/checkout/sessions', { offer_id: 'ritora-relax', tier_id: tier.tier_id, purchase: 'subscription', market: 'es', locale: 'es-ES', attribution, experiment: { experiment_id: 'e1', arm: 'A_storefront_pdp__standard_checkout', page_version: 'x@1', checkout_version: 'standard@1' } })
  ok(s.status === 201, `create session ${s.j.session_id ?? JSON.stringify(s.j)}`)
  const q = s.j.quote
  ok(q.total_now_minor === tier.subscription.acquisition.price_minor + tier.subscription.acquisition.shipping_minor, `total_now ${q.total_now_minor}`)
  ok(!!q.next_payment && q.next_payment.amount_minor === tier.subscription.renewal.price_minor, `next_payment ${JSON.stringify(q.next_payment)}`)
  const email = `smoke+${Date.now()}@example.com`
  const addr = { first_name: 'Ana', last_name: 'Prueba', address_1: 'Calle Mayor 1', city: 'Madrid', postal_code: '28001', country_code: 'es' }
  const u = await call('PATCH', `/store/dr/checkout/sessions/${s.j.session_id}`, { email, marketing_consent: true, shipping_address: addr }); ok(u.status === 200, 'patch email+address')
  const noConsent = await call('POST', `/store/dr/checkout/sessions/${s.j.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'k1' }); ok(noConsent.status === 422, 'subscription payment refused without consent')
  const p = await call('POST', `/store/dr/checkout/sessions/${s.j.session_id}/payment`, { provider: 'manual_test', idempotency_key: 'k2', subscription_consent: { accepted: true, text_key: q.consent_text_key, shown_at: new Date().toISOString() } }); ok(p.status === 200, 'init payment')
  const c = await call('POST', `/store/dr/checkout/sessions/${s.j.session_id}/complete`, { idempotency_key: 'c1' }); ok(c.j.status === 'completed' && /^RIT-/.test(c.j.order_display_id), `complete → ${JSON.stringify(c.j)}`)
  const c2 = await call('POST', `/store/dr/checkout/sessions/${s.j.session_id}/complete`, { idempotency_key: 'c1' }); ok(c2.j.order_id === c.j.order_id, 'complete is idempotent')
  const who = { 'x-dr-bff-secret': SECRET, 'x-dr-customer-email': email }
  const subs = await call('GET', '/store/dr/subscriptions', undefined, who); ok(subs.j.subscriptions?.length === 1, `subscription listed ${subs.j.subscriptions?.[0]?.id}`)
  const sid = subs.j.subscriptions[0].id
  const skip = await call('POST', `/store/dr/subscriptions/${sid}/commands`, { type: 'skip_next' }, { ...who, 'idempotency-key': 'a' }); ok(skip.status === 200, 'command skip_next')
  console.log('order', c.j.order_display_id, 'subscription', sid, 'next_charge', skip.j.subscription?.next_charge_at)
  const renew = execSync(`./node_modules/.bin/medusa exec ./scripts/force-renewal.ts ${sid}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim().split('\n').filter((l: string) => l.startsWith('{')).pop()
  console.log('renewal:', renew)
}
main().catch(e => { console.error(e); process.exit(1) })
