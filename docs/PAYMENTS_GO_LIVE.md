# Payments go-live (Ritora, EUR, ES/FR)

What the owner must do per provider before real money moves. Everything else (code, migrations, webhook handlers,
ledger, reconciliation) ships with the payments PR. API host: `https://medusa.datops.dev`.

Put every value in **`/opt/dat-commerce/secrets/staging.env`** on the VPS, or as one-value files in
`/opt/dat-commerce/secrets/<name>` (names below; `deploy/render-env.sh` reads both). Never in git, never in chat.
Then redeploy: `bash deploy/deploy.sh staging <ref>` (runs `medusa db:migrate`, which creates `dr_payment_ledger`,
`dr_payment_webhook` and `dr_subscription.payment_action`).

Routing is unchanged: `DR_PAYMENT_PROVIDER_ORDER` (default `stripe,airwallex,paypal`) and
`DR_PAYMENT_ENTITY_STRIPE|_PAYPAL|_AIRWALLEX` (`pt` / `uk` / `hk`). A provider is offered only when its keys are set.

Seller entity per provider (owner, 2026-12-07): **Stripe = the Portuguese RITORA account → `DR_PAYMENT_ENTITY_STRIPE=pt`**;
**Airwallex = the Hong Kong account (DAT Global Services Limited) → `DR_PAYMENT_ENTITY_AIRWALLEX=hk`**; PayPal: set
`DR_PAYMENT_ENTITY_PAYPAL` to the company that owns the PayPal account. The entity is stamped on every order, subscription
and ledger row (`seller_entity`) for reconciliation; any other value is ignored (logged as unattributed).

## 1. Stripe (launch-critical)

| Env var | secrets file | Value |
|---|---|---|
| `STRIPE_API_KEY` | `stripe_secret_key` | `sk_live_…` or a restricted `rk_live_…` (write: PaymentIntents, SetupIntents, Customers, Refunds, PaymentMethods; read: Charges, Balance transactions, Payouts, Disputes) |
| `STRIPE_PUBLISHABLE_KEY` | `stripe_publishable_key` | `pk_live_…` (also set on the Worker, unchanged) |
| `STRIPE_WEBHOOK_SECRET` | `stripe_webhook_secret` | written by the script below |

1. Register / update the webhook (never prints the key or the secret; on an existing endpoint it updates the event list):
   `bash deploy/stripe-webhook.sh staging https://medusa.datops.dev`
   Endpoint: `https://medusa.datops.dev/hooks/payment/stripe_stripe`. Events: `payment_intent.succeeded`,
   `.amount_capturable_updated`, `.payment_failed`, `.partially_funded`, `.requires_action`, `.canceled`,
   `charge.succeeded`, `charge.updated`, `charge.refunded`, `charge.refund.updated`, `refund.created`, `refund.updated`,
   `charge.dispute.created`, `.updated`, `.closed`, `payout.paid`. Then redeploy.
   If the endpoint already existed before this PR, the script now adds the new events to it (check in
   Dashboard > Developers > Webhooks).
2. **Apple Pay / Google Pay**: Dashboard > Settings > Payment methods: enable Apple Pay and Google Pay (cards are on).
   Then Settings > Payment method domains > Add `ritora.shop` and `www.ritora.shop` (and `dr-lab.dat.supply` if it
   takes real payments). Stripe verifies Apple Pay by fetching
   `https://ritora.shop/.well-known/apple-developer-merchantid-domain-association`; the Worker already serves Stripe's
   file (committed in datsites `src/direct-response/payments/apple-pay-stripe-association.ts`). Only if Stripe ever
   gives a different file: `wrangler secret put APPLE_PAY_DOMAIN_ASSOCIATION --env dr-lab` with its exact content.
   Check: `curl -s https://ritora.shop/.well-known/apple-developer-merchantid-domain-association | head -c 20` shows `7B22`.
3. Radar / 3DS: keep Stripe's default ("Request 3DS when required"). The first payment is on-session with
   `setup_future_usage=off_session`, so SCA happens there and renewals / one-click upsells run off-session.

## 2. PayPal (Orders v2 + vault)

| Env var | secrets file | Value |
|---|---|---|
| `PAYPAL_CLIENT_ID` | `paypal_client_id` | Live app client id |
| `PAYPAL_CLIENT_SECRET` | `paypal_client_secret` | Live app secret |
| `PAYPAL_ENV` | (env) | `live` (anything else = sandbox; production render refuses a client id without `live`) |
| `PAYPAL_WEBHOOK_ID` | `paypal_webhook_id` | the webhook **ID** PayPal shows after step 2 (not a secret, but required: unverified events are ignored) |

1. developer.paypal.com > Apps & Credentials > **Live** > your app: enable **Accept payments**, **Vault / Save payment
   methods** (needed for subscription renewals and one-click upsells; may need PayPal account approval for "reference
   transactions / vaulting"), and **Refunds** (on by default).
2. Same app > Webhooks > Add webhook: `https://medusa.datops.dev/hooks/payment/paypal_paypal`, events
   `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REFUNDED`,
   `PAYMENT.CAPTURE.REVERSED`, `CUSTOMER.DISPUTE.CREATED`, `CUSTOMER.DISPUTE.UPDATED`, `CUSTOMER.DISPUTE.RESOLVED`.
   Copy the Webhook ID into `PAYPAL_WEBHOOK_ID`; redeploy.

## 3. Airwallex (behind `AIRWALLEX_ENV=prod`)

| Env var | secrets file | Value |
|---|---|---|
| `AIRWALLEX_CLIENT_ID` | `airwallex_client_id` | Production client id |
| `AIRWALLEX_API_KEY` | `airwallex_api_key` | Production API key (scopes: Payment Acceptance, Refunds, Financial transactions read) |
| `AIRWALLEX_ENV` | (env) | `prod` (anything else = demo host) |
| `AIRWALLEX_WEBHOOK_SECRET` | `airwallex_webhook_secret` | the webhook's secret from step 1 |

1. Airwallex web app > Developer > Webhooks > Add: `https://medusa.datops.dev/hooks/payment/airwallex_airwallex`,
   events `payment_intent.succeeded`, `payment_intent.requires_customer_action`, `payment_intent.cancelled`,
   `refund.received`, `refund.accepted`, `refund.settled`, `refund.failed`, all `payment_dispute.*`. Copy the secret.
2. Enable card-on-file (merchant-initiated, scheduled) for the account so renewal consents work.

## 4. Once, for all providers

- `DR_PAYMENT_ACTION_URL` (optional): the link in the renewal-3DS email. Default
  `https://ritora.shop/{market}/account/?payment_action={subscription_id}` (the member portal opens the bank check).
- Klaviyo: build a flow on metric **"Ritora Payment Action Required"** (property `action_url`, sent ES/FR by
  `market`). Optional flows: "Ritora Refund Issued" (`refund_amount`), "Ritora Dispute Opened" (internal alert).
- Admin: refunds from the Medusa admin (order > Refund) or `POST /admin/dr/orders/:id/refunds`
  `{ amount_minor?, reason?, idempotency_key? }` (omit amount = full remaining). Reconciliation:
  `GET /admin/dr/reconciliation?from=YYYY-MM-DD&to=YYYY-MM-DD` (admin auth; test orders excluded). Fees that arrive
  later are filled by the hourly `reconcile-payments` job and by `charge.updated` / `payout.paid`.

## 5. Live check (one real order per market, then refund it)

1. ES and FR: buy the subscription offer with a card that triggers 3DS, and once with Apple Pay / Google Pay.
2. `GET /admin/dr/orders/<id>/payments` shows the charge with `fee_minor` and `net_minor` (within a minute).
3. Refund 1 € partially, then the rest; each shows once as 'Refund Issued' and in the reconciliation report.
4. PayPal and Airwallex: same, if enabled.

## 6. Provider parity for add-ons and renewals (Ritora sprint 2026-12-06)

Order lines come from the Medusa cart, never from the provider: Stripe, PayPal and Airwallex orders carry the SAME lines
(pack + opt-in add-ons; the digital guide is recorded on the order snapshot as a bonus), create the SAME subscription record
(`dr_subscription.lines` = pack + recurring add-ons, `cadence_days` 28) and renew through the SAME path
(`runRenewals` → `chargeOffSession` for `sum(lines) + shipping`, then one renewal order with every line). Pinned by
`integration-tests/http/sprint.spec.ts` ("payment parity") with mocked provider transports.

| Provider | Renewal charge | Customer authentication (SCA) on a renewal |
|---|---|---|
| Stripe | off-session PaymentIntent on the saved `cus|pm` | supported: `Payment Action Required` + portal confirm (`payment-action`) |
| PayPal | vaulted `payment_source.paypal.vault_id`, `SUBSCRIPTION_POSTPAID` | **gap**: `PAYER_ACTION_REQUIRED` has no recoverable intent here → normal dunning (retries, then the customer updates the method). Needs PayPal "reference transactions / vault" approval on the live app |
| Airwallex | merchant-initiated PaymentConsent (`awx:<customer>|<consent>`) | **gap**: `REQUIRES_CUSTOMER_ACTION` is stored as a payment action, but there is no Airwallex `retrieveIntent` in `lib/payments/gateway.ts`, so the portal cannot complete it (dunning continues). Needs card-on-file (merchant-initiated, scheduled) enabled on the account |

No live provider sandbox was exercised for this release (keys are blanked in the test env).
