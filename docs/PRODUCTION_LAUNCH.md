# Ritora go-live runbook (2026-12-05): live, no separate staging

Decision: the existing VPS Medusa (compose `dc-staging`, 127.0.0.1:9000, DB seeded, tunnel `dat-commerce-staging`) is promoted to production. Host stays **medusa-staging.datops.dev** (tunnel + Access on `/app*` `/admin*` already exist; customers never see it, the datsites BFF calls it server-side; `/store`, `/hooks` are public by design). Rename to commerce.datops.dev later. Owner approved deploying to ritora.shop today. Success measure: first real paid Ritora order on Medusa. Shopify is removed from Ritora (TuttiBear untouched); the separate `dc-production` kit (`deploy/env/production.env.example`) is kept for a later split, not used today.

## A. VPS (root, `/opt/dat-commerce/app`; runs on the box, nothing here touches ritora.shop)
```
set -e; cd /opt/dat-commerce/app && git fetch -q && git checkout --detach <SHA-of-stream/prod-merge>
E=/opt/dat-commerce/env/staging.env; S=/opt/dat-commerce/secrets/staging.env
# 1 live mode: drop manual_test + Shopify, lock CORS, enable live guardrails, seller entities (uk|hk, see Decisions)
sed -i -E '/^(DR_ALLOW_MANUAL_TEST|SHOPIFY_[A-Z_]*|STORE_CORS|AUTH_CORS|DC_LIVE|FULFILMENT_TARGET)=/d' $E
printf '%s\n' DC_LIVE=1 FULFILMENT_TARGET=none STORE_CORS=https://ritora.shop,https://www.ritora.shop \
  AUTH_CORS=https://medusa-staging.datops.dev,https://ritora.shop,https://www.ritora.shop \
  DR_PAYMENT_ENTITY_STRIPE=uk DR_CHECKOUT_SUCCESS_URL=https://ritora.shop/checkout/success >> $E
# 2 live Stripe (owner pastes keys on the box; do not echo): append to $S :  STRIPE_API_KEY=sk_live_...  STRIPE_PUBLISHABLE_KEY=pk_live_...
#    (Medusa returns the publishable key to the checkout, so the Worker needs no Stripe var.)
grep -q '^STRIPE_API_KEY=sk_live_' $S || { echo "put live STRIPE_API_KEY in $S first"; exit 1; }
# 3 Stripe webhook via API; whsec stored, never printed
bash deploy/stripe-webhook.sh staging https://medusa-staging.datops.dev
# 4 deploy (re-renders env, migrates, health gate, auto rollback)
bash deploy/deploy.sh staging <SHA>
# 5 purge TEST data: dry run first (prints counts, KEEP/AFTER summary), then commit. cutoff = now; aborts if any row is newer.
CUT="'$(date -u +%FT%TZ)'"; PSQL="docker compose -p dc-staging exec -T postgres psql -U medusa -d medusa"
$PSQL -v cutoff="$CUT" < scripts/ops/purge-test-data.sql        # review, then:
$PSQL -v cutoff="$CUT" -v commit=1 < scripts/ops/purge-test-data.sql
# 6 rotate the admin password (exposed earlier); read it from secrets/admin_password on the box only
bash deploy/rotate-admin.sh staging dtavares@dat.supply
# 7 checks
curl -fsS localhost:9000/health; curl -sI https://medusa-staging.datops.dev/app | head -1   # 302 to Access
docker compose -p dc-staging exec -T postgres psql -U medusa -tAc "select token from api_key where type='publishable' and title='Ritora storefront'"
systemctl enable --now dat-commerce-backup@staging.timer
```
Notes: `render-env.sh` with `DC_LIVE=1` refuses manual_test, test keys, any SHOPIFY_* and a bad FULFILMENT_TARGET. `DR_BFF_SECRET` is read from `secrets/dr_bff_secret` (or `staging.env`); copy that exact value to the Worker in B2. Stripe webhook: `https://medusa-staging.datops.dev/hooks/payment/stripe_stripe` (verified: Medusa route `/hooks/payment/<provider>` maps to `pp_stripe_stripe`), events `payment_intent.succeeded`, `.amount_capturable_updated`, `.payment_failed`, `.partially_funded`, `.requires_action`. PayPal has no webhook; Airwallex (if enabled) `/hooks/payment/airwallex_airwallex`, events `payment_intent.succeeded`, `payment_intent.cancelled`.

## B. Owner steps in dashboards
1. Stripe: create a restricted/secret live key (Developers > API keys) and the publishable key; paste both into `secrets/staging.env` on the VPS (A.2). The webhook is created by the script; check Developers > Webhooks shows the endpoint enabled.
2. Cloudflare Workers > datsites-dr > Settings > Variables and Secrets > Add **secret** `MEDUSA_BFF_SECRET` = VPS `DR_BFF_SECRET` value (the Worker reads this name; Medusa reads `DR_BFF_SECRET`). Type: Secret. Deploy not required for a secret, but it applies on next deploy.
3. Access app for medusa-staging.datops.dev already exists; nothing to add. (When renaming to commerce.datops.dev: Zero Trust > Access > Applications > Add > Self-hosted > hostnames with paths `/app*` and `/admin*` > policy Allow, email dtavares@dat.supply; plus tunnel ingress + DNS.)

## C. The merge (datsites)
Apply `/home/user/ritora-ref/datsites-golive.patch` (3 files) on PR #2365, then merge to `main`; Workers Builds runs `npm run build:drlab` + `npx wrangler deploy --env dr-lab`.
- `wrangler.toml [env.dr-lab.vars]`: `MEDUSA_BACKEND_URL=https://medusa-staging.datops.dev`, `MEDUSA_PUBLISHABLE_KEY_RITORA` and `MEDUSA_PUBLISHABLE_KEY` = the pk_ce508e03... token, `DR_PORTAL_BACKEND=medusa`. (Both key names are read: api/client use `_RITORA`, portal and post-purchase use the plain name.)
- **`PUBLIC_DR_CHECKOUT_TARGET` is read via `import.meta.env`, i.e. at BUILD time; a wrangler var does not reach it.** The patch bakes it into the `build:drlab` script (no dashboard step).
- **Code fix required:** `checkout-target.ts` hard-returned `shopify` on ritora.shop / www.ritora.shop. The patch makes production hosts use only the build-time default (still refusing `?checkout=` and session overrides there).
- `DR_PREVIEW="1"` stays in env.dr-lab (mock payments only where Medusa is unconfigured; the Medusa route 501s the mock on production hosts). Consider removing it later.

## D. Live smoke (owner card, low value)
Cart on ritora.shop for the cheapest offer, ES then FR: one real order on each checkout path (one-time and subscription if both are exposed): payment succeeds in Stripe, order appears in `https://medusa-staging.datops.dev/app`, confirmation page loads, subscription consent is recorded. Refund each from Medusa admin (or Stripe dashboard) and confirm Stripe shows the refund. Then run the purge again with `cutoff=<time just before the first smoke order>`? NO: do not purge after real orders; the refunded smoke orders stay as records.

## E. Rollback
Revert the PR on `main` (Workers Builds redeploys the previous code) or immediately use Cloudflare dashboard > Workers > datsites-dr > Deployments > previous version > Rollback (seconds). The old Shopify checkout works only while the Shopify store still exists (before section F). Backend problems: fix forward or hold traffic; image rollback `IMAGE_TAG=<old> docker compose -p dc-staging ... up -d server worker` (migrations forward-only, dumps in `state/predeploy/`).

## F. Shopify deactivation (final phase, Ritora store only; TuttiBear untouched; OWNER)
Only after Medusa has taken orders reliably. Detailed checklist: `docs/PLATFORM_SHOPIFY_INDEPENDENCE.md` (platform stream). Outline: verify no active subscriptions (Appstle) or open obligations; export and archive the data; disconnect the Meta and Google sales channels and repoint them to ritora.shop; remove `PUBLIC_SHOPIFY_*` vars, the Storefront token and `checkout.ritora.shop`; close the store. Point of no return for the E fallback.

## Owner decisions
1. **Seller entity**: payments run through the UK and HK companies; code keeps `uk|hk` per provider (`DR_PAYMENT_ENTITY_STRIPE`, `_PAYPAL`, `_AIRWALLEX`). Stripe is set to `uk` above as a placeholder: confirm which company owns the live Stripe account. This conflicts with the datgummyos doctrine (Sublime e Otimista, Portugal, is the default contracting seller; UK and HK never the default seller). Not a blocker today; the owner should decide and, if PT is intended, the ADR and `seller_entity` mapping must change.
2. Rename to commerce.datops.dev later (ingress + DNS + Access + `MEDUSA_BACKEND_URL` in wrangler.toml).
3. Fulfilment is `none` until the Supply adapter ships: someone must pick and ship orders from the Medusa admin meanwhile.

## Verification record
[ ] A done, SHA ____  [ ] purge counts reviewed  [ ] admin rotated  [ ] webhook enabled in Stripe  [ ] Worker secret set  [ ] PR merged, deploy ____  [ ] ES order refunded  [ ] FR order refunded
