# DAT Commerce VPS runbook (staging, as built)

Box: Hetzner CPX32, Ubuntu 26.04, root. Layout: `/opt/dat-commerce/{app,env,secrets,state}`. Repo = `$DC_REPO_DIR` (default `/opt/dat-commerce/app`, read-only deploy key). Everything runs as root.

Ingress: the HOST systemd service `cloudflared` (tunnel dat-commerce-staging, medusa-staging.datops.dev -> http://127.0.0.1:9000). Cloudflare Access protects `/app*` and `/admin*`. No tunnel container. `env/staging.env` has `DC_INGRESS=host-tunnel`, which adds `docker-compose.host-tunnel.yml` (server published on 127.0.0.1:9000 only). Nothing else is published.

Secrets: `/opt/dat-commerce/secrets/staging.env` (KEY=value, 0600; the primary file) plus optional per-file overlay `secrets/<name>` (stripe_secret_key, stripe_webhook_secret, paypal_client_id, ...). `deploy/gen-secrets.sh` appends missing POSTGRES_PASSWORD/REDIS_PASSWORD/JWT_SECRET/COOKIE_SECRET (never overwrites) and creates `secrets/admin_password`. `deploy/render-env.sh` merges env/staging.env + secrets into `state/staging/runtime.env` each deploy. With no Stripe/PayPal keys the app uses manual_test payments; with FULFILMENT_TARGET=none paid orders are held in `dr_fulfilment_outbox` (nothing is sent to Supply).

## Deploy
`bash deploy/deploy.sh staging <ref>`: fetch, build image, migrate (one-off), swap server+worker, health gate, auto rollback, seed ONLY if the DB has 0 regions (`DC_SEED=0` disables). Admin: `bash deploy/create-admin.sh staging dtavares@dat.supply` (password from `secrets/admin_password`, never printed).

## Backups
`systemctl enable --now dat-commerce-backup@staging.timer` (02:40 UTC): local pg_dump in `/var/backups/dat-commerce/staging/<day>/`, 7-day retention. If `/etc/dat-commerce/age-recipients.txt` has an age1 key the dump is encrypted; if R2_* are set in `/etc/dat-commerce/ops.env` (requires age) it is also uploaded. Telegram/heartbeats optional.

## Rollback
Automatic on failed health gate. Manual: `IMAGE_TAG=<old-sha> docker compose -p dc-staging --env-file state/staging/runtime.env -f app/docker-compose.prod.yml -f app/docker-compose.host-tunnel.yml up -d server worker`. Migrations are forward-only. Pre-deploy dumps: `state/predeploy/`.

## Restore
`pg_restore -U medusa -d medusa --clean --if-exists --no-owner` into the postgres container from a dump (decrypt with `age -d` first when encrypted), then redeploy.

## Production (dc-production)
Same kit, `production` as the env argument: `DC_PROD_CONFIRM=yes bash deploy/deploy.sh production <ref>`; server on 127.0.0.1:9001 (`DC_HOST_PORT`), own volumes, `env/production.env` + `secrets/production.env`, overlay files `secrets/<name>.production`, admin password `secrets/admin_password.production`. render-env.sh enforces production guardrails (no manual_test, no test keys, no SHOPIFY_*). Full plan: `docs/PRODUCTION_LAUNCH.md`.
