# DAT Commerce VPS runbook (1 page)

Box: Hetzner CPX32, 4 vCPU / 8 GB, Ubuntu 24.04. Layout: `/opt/dat-commerce/{repo,env,state}`, secrets in `env/*.env` (0640 root:datcommerce) and `/etc/dat-commerce/ops.env`. No ports are published; ingress is Cloudflare Tunnel (outbound only). ufw denies all inbound except SSH.

## First deploy (staging)
1. `git clone <repo-url> /opt/dat-commerce/repo && cd /opt/dat-commerce/repo && git checkout <sha>`
2. `sudo bash deploy/bootstrap-vps.sh` (idempotent: docker, ufw, fail2ban, swap, user, env files with generated secrets, systemd health timer). After confirming key login works: `HARDEN_SSH=1 sudo -E bash deploy/bootstrap-vps.sh`.
3. Cloudflare Zero Trust, Networks, Tunnels: create tunnel `commerce-staging`; copy token to `TUNNEL_TOKEN` in `env/staging.env`. Public hostnames (service `http://server:9000`): `commerce-stg.<domain>` (API: /store, /hooks) and `commerce-stg-admin.<domain>` (admin). DNS CNAMEs are created automatically.
4. Access: self-hosted application on `commerce-stg-admin.<domain>`, policy = owner emails. On the API host add a WAF rule blocking paths starting `/app` and `/admin`.
5. Edit `env/staging.env`: `MEDUSA_BACKEND_URL` (the admin host), CORS values, Stripe TEST key + webhook secret, PayPal sandbox, Shopify (leave `SHOPIFY_BRIDGE_MODE=dry_run`), Klaviyo, Meta, optional `SENTRY_DSN`.
6. Deploy: `sudo -u datcommerce /opt/dat-commerce/repo/deploy/deploy.sh staging <sha>` (build, pre-dump, migrate one-off, swap, health gate, auto rollback). Then seed: `sudo -u datcommerce docker compose -p dc-staging --env-file env/staging.env -f repo/docker-compose.prod.yml --profile tools run --rm migrate npx medusa exec ./seed/ritora.js`; create admin user: `... run --rm migrate npx medusa user -e <email> -p <pw>`.
7. Check: `curl https://commerce-stg.<domain>/health` returns OK.

## Secrets to collect
Stripe test secret key + webhook secret + publishable key; PayPal sandbox client id/secret; Shopify store domain + Admin token (only when bridge goes live); Klaviyo private key; Meta pixel id + CAPI token; Cloudflare tunnel token; R2 access key/secret + account id + bucket (`dat-backups`, prefix `commerce/`); age public key(s); Telegram bot token + chat id; healthchecks.io ping URLs (backup, drill, uptime).

## Backups
Fill `/etc/dat-commerce/ops.env` and put the age PUBLIC key in `/etc/dat-commerce/age-recipients.txt` (private key stays offline). Then `systemctl enable --now dat-commerce-backup@staging.timer` (02:40 UTC) and `dat-commerce-drill@staging.timer` (Sun 04:20; needs an age identity at `/etc/dat-commerce/age-drill-identity.txt`, preferably a separate drill-only key listed as a second recipient). Test now: `sudo -u datcommerce systemctl start dat-commerce-backup@staging` and the same for drill; the drill restores into a throwaway network-less container and compares row counts. Health + disk (85%) check runs every 5 min (Telegram on failure).

## Rollback
Automatic if the health gate fails. Manual: `echo <old-sha> > state/staging/current_tag` then `IMAGE_TAG=<old-sha> docker compose -p dc-staging --env-file env/staging.env -f repo/docker-compose.prod.yml up -d server worker` (image `dat-commerce:<sha>` stays on the box). Migrations are forward-only: write them expand/contract. Pre-deploy dumps are in `state/predeploy/` (last 5).

## Restore (disaster)
`rclone copy :s3:dat-backups/commerce/staging/<day>/db.dump.age .` (R2 env vars), `age -d -i identity.txt db.dump.age | docker compose ... exec -T postgres pg_restore -U medusa -d medusa --clean --if-exists --no-owner`, then redeploy.

## CI
`ci.yml` (tsc, unit tests, docker build, shellcheck, compose config). `deploy-staging.yml` is manual dispatch over SSH using a forced-command key (`deploy/ssh-forced.sh`, only runs deploy.sh staging <ref>); VPS also needs a read-only GitHub deploy key to fetch.

## Domains
Use a neutral multi-brand host per environment (`commerce-stg.<group-domain>`, `commerce.<group-domain>`), not `commerce-api.ritora.shop`. Ritora storefront calls it server-side via its BFF, so browser CORS is only `STORE_CORS=https://ritora.shop` (add each future brand origin plus its own publishable key bound to its sales channel). Brand-neutral host avoids re-platforming webhooks/Stripe endpoints when brand 2 arrives.
