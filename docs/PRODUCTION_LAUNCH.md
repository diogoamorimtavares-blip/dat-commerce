# Ritora go-live runbook (2026-12-05): live, no separate staging

Decision: the existing VPS Medusa (compose `dc-staging`, 127.0.0.1:9000, DB seeded, tunnel `dat-commerce-staging`) is promoted to production. The production API hostname is permanently **https://medusa.datops.dev** (tunnel ingress + Cloudflare Access on `/app*` `/admin*`; customers never see it, the datsites BFF calls it server-side; `/store`, `/hooks`, `/reporting` are public by design). The old `medusa-staging` / `commerce` hostnames are not used in any prod-facing config or doc. Owner approved deploying to ritora.shop today. Success measure: first real paid Ritora order on Medusa. Shopify is removed from Ritora (TuttiBear untouched); the separate `dc-production` kit (`deploy/env/production.env.example`) is kept for a later split, not used today.

## A. VPS (root, `/opt/dat-commerce/app`; runs on the box, nothing here touches ritora.shop)
```
set -e; cd /opt/dat-commerce/app && git fetch -q && git checkout --detach <SHA-of-stream/prod-merge>
E=/opt/dat-commerce/env/staging.env; S=/opt/dat-commerce/secrets/staging.env
# 1 live mode: drop manual_test + Shopify, lock CORS, enable live guardrails, seller entities (pt|uk|hk, see Decisions)
sed -i -E '/^(DR_ALLOW_MANUAL_TEST|SHOPIFY_[A-Z_]*|STORE_CORS|AUTH_CORS|DC_LIVE|FULFILMENT_TARGET)=/d' $E
printf '%s\n' DC_LIVE=1 FULFILMENT_TARGET=none STORE_CORS=https://ritora.shop,https://www.ritora.shop \
  AUTH_CORS=https://medusa.datops.dev,https://ritora.shop,https://www.ritora.shop \
  DR_PAYMENT_ENTITY_STRIPE=pt DR_PAYMENT_ENTITY_AIRWALLEX=hk DR_CHECKOUT_SUCCESS_URL=https://ritora.shop/checkout/success >> $E
# 2 live Stripe (owner pastes keys on the box; do not echo): append to $S :  STRIPE_API_KEY=sk_live_...  STRIPE_PUBLISHABLE_KEY=pk_live_...
#    (Medusa returns the publishable key to the checkout, so the Worker needs no Stripe var.)
grep -q '^STRIPE_API_KEY=sk_live_' $S || { echo "put live STRIPE_API_KEY in $S first"; exit 1; }
# 3 Stripe webhook via API; whsec stored, never printed
bash deploy/stripe-webhook.sh staging https://medusa.datops.dev
# 4 deploy (re-renders env, migrates, health gate, auto rollback)
bash deploy/deploy.sh staging <SHA>
# 5 purge TEST data: dry run first (prints counts, KEEP/AFTER summary), then commit. cutoff = now; aborts if any row is newer.
CUT="'$(date -u +%FT%TZ)'"; PSQL="docker compose -p dc-staging exec -T postgres psql -U medusa -d medusa"
$PSQL -v cutoff="$CUT" < scripts/ops/purge-test-data.sql        # review, then:
$PSQL -v cutoff="$CUT" -v commit=1 < scripts/ops/purge-test-data.sql
# 6 rotate the admin password (exposed earlier); read it from secrets/admin_password on the box only
bash deploy/rotate-admin.sh staging dtavares@dat.supply
# 7 checks
curl -fsS localhost:9000/health; curl -sI https://medusa.datops.dev/app | head -1   # 302 to Access
docker compose -p dc-staging exec -T postgres psql -U medusa -tAc "select token from api_key where type='publishable' and title='Ritora storefront'"
systemctl enable --now dat-commerce-backup@staging.timer
```
Notes: `render-env.sh` with `DC_LIVE=1` refuses manual_test, test keys, any SHOPIFY_* and a bad FULFILMENT_TARGET. `DR_BFF_SECRET` is read from `secrets/dr_bff_secret` (or `staging.env`); copy that exact value to the Worker in B2. Stripe webhook: `https://medusa.datops.dev/hooks/payment/stripe_stripe` (verified: Medusa route `/hooks/payment/<provider>` maps to `pp_stripe_stripe`), events: the `payment_intent.*`, `charge.*`, `refund.*`, `charge.dispute.*` and `payout.paid` list in `deploy/stripe-webhook.sh`. PayPal `/hooks/payment/paypal_paypal` and Airwallex `/hooks/payment/airwallex_airwallex`: see `docs/PAYMENTS_GO_LIVE.md` for events and settings.

## B. Owner steps in dashboards
1. Stripe: create a restricted/secret live key (Developers > API keys) and the publishable key; paste both into `secrets/staging.env` on the VPS (A.2). The webhook is created by the script; check Developers > Webhooks shows the endpoint enabled.
2. Cloudflare Workers > datsites-dr > Settings > Variables and Secrets > Add **secret** `MEDUSA_BFF_SECRET` = VPS `DR_BFF_SECRET` value (the Worker reads this name; Medusa reads `DR_BFF_SECRET`). Type: Secret. Deploy not required for a secret, but it applies on next deploy. **Required before this backend serves one-click post-purchase:** `POST /store/dr/post-purchase/:order_id/accept` fails closed (401) without a matching `x-dr-bff-secret`, and also needs the buyer's checkout session token (the Worker's HttpOnly `dr_pp` cookie) or a BFF-verified matching customer (403 otherwise).
3. Cloudflare Access app for medusa.datops.dev: Zero Trust > Access > Applications > Self-hosted, hostnames with paths `/app*` and `/admin*` > policy Allow, email dtavares@dat.supply (plus tunnel ingress + DNS for the hostname). `/reporting*` stays outside Access.

## C. The merge (datsites)
Apply `/home/user/ritora-ref/datsites-golive.patch` (3 files) on PR #2365, then merge to `main`; Workers Builds runs `npm run build:drlab` + `npx wrangler deploy --env dr-lab`.
- `wrangler.toml [env.dr-lab.vars]`: `MEDUSA_BACKEND_URL=https://medusa.datops.dev`, `MEDUSA_PUBLISHABLE_KEY_RITORA` and `MEDUSA_PUBLISHABLE_KEY` = the pk_ce508e03... token, `DR_PORTAL_BACKEND=medusa`. (Both key names are read: api/client use `_RITORA`, portal and post-purchase use the plain name.)
- **`PUBLIC_DR_CHECKOUT_TARGET` is read via `import.meta.env`, i.e. at BUILD time; a wrangler var does not reach it.** The patch bakes it into the `build:drlab` script (no dashboard step).
- **Code fix required:** `checkout-target.ts` hard-returned `shopify` on ritora.shop / www.ritora.shop. The patch makes production hosts use only the build-time default (still refusing `?checkout=` and session overrides there).
- `DR_PREVIEW="1"` stays in env.dr-lab (mock payments only where Medusa is unconfigured; the Medusa route 501s the mock on production hosts). Consider removing it later.

## D. Live smoke (owner card, low value)
Cart on ritora.shop for the cheapest offer, ES then FR: one real order on each checkout path (one-time and subscription if both are exposed): payment succeeds in Stripe, order appears in `https://medusa.datops.dev/app`, confirmation page loads, subscription consent is recorded. Refund each from Medusa admin (or Stripe dashboard) and confirm Stripe shows the refund. Do not purge after real orders; refunded smoke orders stay as records.

## E. Rollback
Revert the PR on `main` (Workers Builds redeploys the previous code) or immediately use Cloudflare dashboard > Workers > datsites-dr > Deployments > previous version > Rollback (seconds). The old Shopify checkout works only while the Shopify store still exists (before section F). Backend problems: fix forward or hold traffic; image rollback `IMAGE_TAG=<old> docker compose -p dc-staging ... up -d server worker` (migrations forward-only, dumps in `state/predeploy/`).

## F. Shopify deactivation (final phase, Ritora store only; TuttiBear untouched; OWNER)
Only after Medusa has taken orders reliably. Detailed checklist: `docs/PLATFORM_SHOPIFY_INDEPENDENCE.md` (platform stream). Outline: verify no active subscriptions (Appstle) or open obligations; export and archive the data; disconnect the Meta and Google sales channels and repoint them to ritora.shop; remove `PUBLIC_SHOPIFY_*` vars, the Storefront token and `checkout.ritora.shop`; close the store. Point of no return for the E fallback.

## G. Discount codes (Medusa Promotions)
Codes are native Medusa promotions. The checkout sends the code as `promo_code` (contracts/store-api.ts); Medusa's
`updateCartPromotionsWorkflow` applies it to the session cart, the payment collection is the discounted cart total, the
order carries the adjustments, `dr.promo_code` / `dr.discount_minor` (reporting `orders.promo_code` / `discount_minor`), and
Klaviyo / Meta CAPI values are the amount actually charged. Codes are shared and language-neutral (same code in ES / FR),
matched case-insensitively after trimming ("10off", " Welcome " = 10OFF / WELCOME).

**Seed the standard codes** (idempotent: creates missing codes, never edits an existing one; values at the top of
`scripts/seed-promotions.ts`): `10OFF` 10 % off the order, `EXTRA20` 20 %, `WELCOME` 10 % once per customer email (values
owner-confirmed 2026-12-05; WELCOME is the Klaviyo welcome-flow code). All first-order only, Ritora sales channel, EUR.
```
cd /opt/dat-commerce/app && docker compose -p dc-staging exec server npx medusa exec ./scripts/seed-promotions.js
# local / dev: npm run seed:promotions
```

**Create a code in the admin** (`https://medusa.datops.dev/app` → Promotions → Create):
1. Type: *Amount off order* (or *Amount off products* / *shipping*). Method: *Promotion code*, code e.g. `SUMMER15` (shared,
   no spaces). *Automatic* instead = applies to every eligible cart with no code; it shows in the quote as a discount line.
2. Value: percentage, or a fixed amount in **EUR, tax-inclusive** ("Tax inclusive" on, prices are VAT-inclusive).
3. Conditions: add *Sales channel = Ritora* (and optionally currency EUR / a minimum). Without conditions the code applies
   to any cart.
4. Limits: *Usage limit* = total uses across all customers. Once per customer: attach a campaign with a budget of type
   *use by attribute*, attribute `customer_email`, limit 1 (the checkout then asks for the email before applying it).
   Campaign start / end dates make a code expire.
5. Save as **Active** (Draft and Inactive codes are rejected).

**Renewals (subscriptions).** Default: a code discounts the FIRST order only; renewals charge the normal renewal price
(also what the checkout discloses as the next payment). To also discount renewals add promotion **metadata**
(Promotions → the promotion → Metadata): `ritora_apply_to_renewals` = `true`, optionally `renewal_cycles` = `N` (only
the first N renewals; absent = every renewal), optionally `ritora_label` = customer-facing label. The terms are
snapshotted on the subscription at checkout (`dr_subscription.renewal_promotions`), so editing or deleting the promotion
later never changes an existing subscriber's renewals; the checkout discloses the discounted next payment.

**Errors** (HTTP 422 `{ code }` on PATCH; `promotion_error` on create; the storefront translates them):
`promo_code_invalid` (unknown, draft, automatic), `promo_code_expired` (outside campaign dates / inactive),
`promo_code_exhausted` (usage limit / budget used), `promo_code_already_used` (per-customer limit),
`promo_code_requires_email` (per-customer code before the email is known), `promo_code_not_applicable` (rules do not
match the order).

## Owner decisions
1. **Seller entity** (owner, 2026-12-07): Stripe is the Portuguese RITORA account → `DR_PAYMENT_ENTITY_STRIPE=pt`; Airwallex is the Hong Kong account (DAT Global Services Limited) → `DR_PAYMENT_ENTITY_AIRWALLEX=hk`. Code accepts `pt|uk|hk` per provider (`DR_PAYMENT_ENTITY_STRIPE`, `_PAYPAL`, `_AIRWALLEX`); PayPal's entity is still to be confirmed.
2. Hostname: production is https://medusa.datops.dev (ingress, DNS, Access and `MEDUSA_BACKEND_URL` in wrangler.toml all point there).
3. Fulfilment is `none` until the Supply adapter ships: someone must pick and ship orders from the Medusa admin meanwhile.

## Verification record
[ ] A done, SHA ____  [ ] purge counts reviewed  [ ] admin rotated  [ ] webhook enabled in Stripe  [ ] Worker secret set  [ ] PR merged, deploy ____  [ ] ES order refunded  [ ] FR order refunded
