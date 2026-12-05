# Production launch: Ritora on Medusa (prepared, NOT switched on)

Nothing here has been executed against the VPS, Cloudflare, Stripe or Shopify. Steps marked **OWNER** are irreversible or need credentials. Success measure: orders (first real paid Ritora order on Medusa, then refund).

| | Staging | Production |
|---|---|---|
| Compose project / port | `dc-staging` / 127.0.0.1:9000 | `dc-production` / 127.0.0.1:9001 (own pg/redis/uploads volumes) |
| Env / secrets | `env/staging.env`, `secrets/staging.env` | `env/production.env`, `secrets/production.env`, overlays `secrets/<name>.production` |
| Host | medusa-staging.datops.dev | **commerce.datops.dev** (same tunnel `dat-commerce-staging`, UUID 87fa6f8b-1812-4950-bb1f-2569a1fb639e) |
| Manual test provider | `DR_ALLOW_MANUAL_TEST=true` | never (render-env.sh aborts) |
| Fulfilment | `FULFILMENT_TARGET` (supply\|none) | `FULFILMENT_TARGET=none` until the Supply adapter + outbox ship, then `supply`. No SHOPIFY_* anywhere |

Guardrails in `deploy/render-env.sh` (production): refuses DR_ALLOW_MANUAL_TEST, `sk_test_`/`rk_test_` keys, PayPal id without `PAYPAL_ENV=live`, Airwallex id without `AIRWALLEX_ENV=prod`, any `SHOPIFY_*` variable, `FULFILMENT_TARGET` other than supply|none. `deploy.sh production` needs `DC_PROD_CONFIRM=yes`. Production never reads unsuffixed `secrets/<name>` files, so staging keys cannot leak.

## 1. Credentials needed (live) - all via `/opt/dat-commerce/secrets/production.env` (0600, KEY=value) or `secrets/<name>.production`
- Stripe (the only one required to launch): `STRIPE_API_KEY` (sk_live/rk_live), `STRIPE_WEBHOOK_SECRET` (whsec, after step 4), `STRIPE_PUBLISHABLE_KEY`.
- Optional: PayPal `PAYPAL_CLIENT_ID/SECRET` (live app; no webhook needed, the provider captures synchronously); Airwallex `AIRWALLEX_CLIENT_ID/API_KEY/WEBHOOK_SECRET`.
- Optional: Klaviyo, Meta CAPI, Sentry. Fulfilment: `FULFILMENT_TARGET=supply` plus whatever the platform stream's Supply adapter documents. No Shopify credentials.
- Generated on the VPS (never typed): POSTGRES/REDIS passwords, JWT/COOKIE secrets, `DR_BFF_SECRET`, admin password (`secrets/admin_password.production`).

## 2. Stand up production Medusa (OWNER, on the VPS, as root; does not touch ritora.shop)
```
cd /opt/dat-commerce/app && git fetch && git checkout <SHA>
bash deploy/bootstrap-vps.sh                  # idempotent: creates env/production.env + generated secrets
# edit /opt/dat-commerce/env/production.env if needed; put Stripe live keys in secrets/production.env
DC_PROD_CONFIRM=yes bash deploy/deploy.sh production <SHA>   # build, migrate, health gate, seeds Ritora if DB empty
bash deploy/create-admin.sh production dtavares@dat.supply   # password: secrets/admin_password.production
systemctl enable --now dat-commerce-backup@production.timer  # nightly 02:40 UTC; weekly drill: dat-commerce-drill@production.timer
curl -s localhost:9001/health
docker compose -p dc-production exec postgres psql -U medusa -tAc "select token from api_key where type='publishable' and title='Ritora storefront'"   # publishable key (public value) for step 5
```
Check `ss -ltn | grep 9001` shows 127.0.0.1 only. Fulfilment flip (OWNER, when the Supply adapter is verified): set `FULFILMENT_TARGET=supply` in `secrets/production.env`, then redeploy.

## 3. Hostname + Access (OWNER)
1. VPS `/etc/cloudflared/config.yml`: add above the catch-all `http_status:404` line:
   ```
     - hostname: commerce.datops.dev
       service: http://127.0.0.1:9001
   ```
   then `cloudflared tunnel route dns 87fa6f8b-1812-4950-bb1f-2569a1fb639e commerce.datops.dev && systemctl restart cloudflared`. (Dashboard alternative: DNS > datops.dev > CNAME `commerce` -> `87fa6f8b-1812-4950-bb1f-2569a1fb639e.cfargotunnel.com`, proxied.)
2. Cloudflare Zero Trust > Access > Applications > Add an application > Self-hosted. Name `Commerce production admin`. Session 24h. Add public hostnames: `commerce.datops.dev` path `/app*`, and again path `/admin*`. Policies > Add > name `owner`, action Allow, Include > Emails > `dtavares@dat.supply`. Save.
3. Verify: `curl -sI https://commerce.datops.dev/app` -> 302 to `cloudflareaccess.com`; `/health` -> 200; `/store/...` and `/hooks/...` must NOT be behind Access (Stripe and the storefront must reach them).

## 4. Webhooks (after the host is live)
- **Stripe** (Developers > Webhooks > Add endpoint, live mode): URL `https://commerce.datops.dev/hooks/payment/stripe_stripe`; events `payment_intent.amount_capturable_updated`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.partially_funded`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`, then `DC_PROD_CONFIRM=yes bash deploy/deploy.sh production <SHA>` (re-renders env; no code change).
- **Airwallex** (if enabled): URL `https://commerce.datops.dev/hooks/payment/airwallex_airwallex`; events `payment_intent.succeeded`, `payment_intent.cancelled` (the only two the provider acts on). Secret -> `AIRWALLEX_WEBHOOK_SECRET`.
- **PayPal**: no webhook (provider returns `not_supported`; capture is synchronous). Subscribe none.
- Route shape `/hooks/payment/<identifier>_<id>` is Medusa v2's; confirm with a Stripe "Send test webhook" returning 200 before launch.

## 5. ritora.shop cutover (datsites worker `datsites-dr`, `--env dr-lab`) - executed by owner/main
How it deploys today: `npm run deploy:drlab` (scripts/deploy-drlab.sh -> `wrangler deploy --env dr-lab`) or Cloudflare Workers Builds (project datsites-dr, build `npm run build:drlab`, deploy `npx wrangler deploy --env dr-lab`), both from `main`. Needs a Cloudflare token (not available to agents). Roll back a deploy: `npx wrangler rollback --env dr-lab`.

Two facts that change the plan (verified in code on PR #2365):
- **`wrangler deploy` replaces plain vars with those in wrangler.toml.** Non-secret values (`MEDUSA_BACKEND_URL`, `MEDUSA_PUBLISHABLE_KEY_RITORA`, `MEDUSA_PUBLISHABLE_KEY`, `DR_PORTAL_BACKEND`) must be declared in `[env.dr-lab.vars]` (a datsites commit), not only the dashboard. Secrets survive deploys.
- **BLOCKER for "one env flip" rollback:** `drCheckoutTarget()` reads `PUBLIC_DR_CHECKOUT_TARGET` from `import.meta.env` (inlined at BUILD time) and hard-returns `shopify` on ritora.shop / www.ritora.shop. So today Medusa checkout cannot be enabled on ritora.shop at all, and flipping back needs a rebuild. Needed datsites change (for main): on production hosts take the target from a RUNTIME Worker var `DR_CHECKOUT_TARGET` (default shopify until cutover), exposed via `/_commerce/config.json` and read by the cart; keep query/session overrides refused there. Then cutover and rollback are both a one-var change + `wrangler deploy --env dr-lab` (or `wrangler deploy --env dr-lab --var DR_CHECKOUT_TARGET:shopify`), no rebuild.

Variables for datsites-dr (target state):
| Name | Kind | Value |
|---|---|---|
| MEDUSA_BACKEND_URL | var | https://commerce.datops.dev |
| MEDUSA_PUBLISHABLE_KEY_RITORA, MEDUSA_PUBLISHABLE_KEY | var | token from step 2 |
| MEDUSA_BFF_SECRET | secret | same value as Medusa `DR_BFF_SECRET` (`wrangler secret put MEDUSA_BFF_SECRET --env dr-lab`; copy from `secrets/production.env`, never paste in chat/logs) |
| DR_PORTAL_BACKEND | var | `medusa` |
| DR_CHECKOUT_TARGET (proposed) | var | `shopify` now; `medusa` at cutover |
Also confirm before flipping: `DR_PREVIEW="1"` is set on env.dr-lab today (mock payments only if no Medusa/Stripe, but remove or confirm harmless for the real run); `ALLOWED_ORIGINS` already includes ritora.shop; Medusa `STORE_CORS` includes ritora.shop (done in example env).

Subscriptions: Shopify is removed from Ritora. ritora.shop switches to Medusa as the ONLY checkout; existing Shopify/Appstle subscriptions must be resolved in the deactivation phase (section 7) before the store is closed. TuttiBear's Shopify is untouched.

**Pre-flight (all must pass):** `curl -s https://commerce.datops.dev/health`; `/app` is behind Access; Stripe test webhook 200; `curl -H "x-publishable-api-key: $PK" https://commerce.datops.dev/store/dr/offers/ritora-relax?market=es` returns an offer; `npm run test:dr-engine` green; `npm run build:drlab` green; `wrangler deploy --env dr-lab --dry-run` clean; backup ran once (`ls /var/backups/dat-commerce/production`); Stripe is live-mode and the account can take cards in the target markets; legal/refund copy reviewed by the owner.

**Smoke (one real low-value order):** flip `DR_CHECKOUT_TARGET=medusa`, deploy; buy the cheapest one-time SKU on ritora.shop with the owner's card (or a 100%-off-capable test product at EUR 1); confirm order in Medusa admin (`/app`), Stripe payment succeeded, confirmation email/events, Shopify bridge shows dry_run entry. Refund in Medusa admin (and confirm Stripe shows it). If anything is off: rollback.

**Rollback:** first days = fix forward on Medusa, or hold traffic (set `DR_CHECKOUT_TARGET` to a maintenance/hold state or pause ads). The Shopify fallback (`DR_CHECKOUT_TARGET=shopify`, redeploy or `npx wrangler rollback --env dr-lab`) exists ONLY while the Shopify store still exists, i.e. before section 7; after deactivation it is gone. Medusa keeps orders already taken. Backend code rollback: `IMAGE_TAG=<old> docker compose -p dc-production ... up -d server worker` (RUNBOOK; migrations forward-only, dumps in `state/predeploy/`).

## 6. Verification record (fill in)
[ ] bootstrap/deploy ok, SHA ____  [ ] /health 200 via commerce.datops.dev  [ ] Access on /app, /admin  [ ] Stripe test webhook 200  [ ] backup file exists  [ ] smoke order ____ refunded ____  [ ] datsites cutover SHA ____  [ ] Shopify deactivated ____

## 7. Shopify deactivation (final phase, Ritora store only; TuttiBear untouched; OWNER)
Only after Medusa has taken orders reliably for the agreed soak period. Detailed checklist: `docs/PLATFORM_SHOPIFY_INDEPENDENCE.md` (platform stream). Outline: (1) verify no active subscriptions (Appstle) or open obligations (unfulfilled orders, open refunds/disputes, payouts); (2) export and archive all data (orders, customers, subscriptions, products, discount codes) to durable storage; (3) disconnect the Meta and Google sales channels/feeds and repoint them to ritora.shop on Medusa; (4) remove Shopify DNS/checkout domain (`checkout.ritora.shop`) and the `PUBLIC_SHOPIFY_*` vars and Storefront token from datsites-dr; (5) close the store. This is the point of no return for the section 5 fallback.
