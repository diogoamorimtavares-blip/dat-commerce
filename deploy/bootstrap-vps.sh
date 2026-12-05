#!/usr/bin/env bash
# Idempotent bootstrap (Ubuntu 24.04/26.04). Run as root from the repo checkout (default /opt/dat-commerce/app):
#   bash /opt/dat-commerce/app/deploy/bootstrap-vps.sh
# Does NOT change SSH config unless HARDEN_SSH=1 (do that only after confirming key login works).
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
DC=/opt/dat-commerce; DC_REPO_DIR="${DC_REPO_DIR:-$DC/app}"; REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export DEBIAN_FRONTEND=noninteractive
say() { echo "== $*"; }

say "packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg ufw fail2ban unattended-upgrades git jq age rclone python3 chrony util-linux openssl

say "docker"
if ! command -v docker >/dev/null; then
 if ! { install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release; echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin; }; then
    echo "docker.com repo failed for this release; falling back to Ubuntu packages"; rm -f /etc/apt/sources.list.d/docker.list
    apt-get update -qq; apt-get install -y -qq docker.io docker-compose-v2 docker-buildx || apt-get install -y -qq docker.io docker-compose-v2
 fi
fi
mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<'JSON'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "5" }, "live-restore": true }
JSON
systemctl enable --now docker
systemctl reload docker 2>/dev/null || systemctl restart docker

say "layout (everything runs as root; secrets in $DC/secrets)"
install -d -m 0755 "$DC" "$DC/state" "$DC/state/staging" "$DC/state/production" "$DC/env" /etc/dat-commerce /var/backups/dat-commerce /var/lib/dat-commerce
for E in staging production; do
bash "$REPO/deploy/gen-secrets.sh" "$E"
f="$DC/env/$E.env"
if [ ! -e "$f" ]; then
  # non-secret config only; secrets come from $DC/secrets at deploy time (deploy/render-env.sh)
  grep -Ev '^(POSTGRES_PASSWORD|REDIS_PASSWORD|DATABASE_URL|REDIS_URL|JWT_SECRET|COOKIE_SECRET|TUNNEL_TOKEN)=' "$REPO/deploy/env/$E.env.example" > "$f"
  chmod 0600 "$f"; echo "created $f"
fi
done
[ -e /etc/dat-commerce/ops.env ] || { cat > /etc/dat-commerce/ops.env <<'ENV'
# Optional: R2 / Telegram / heartbeats. Leave empty to skip. Local pg_dump backups work without any of it.
R2_ACCOUNT_ID=
R2_BUCKET=dat-backups
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
BACKUP_HEARTBEAT_URL=
DRILL_HEARTBEAT_URL=
UPTIME_HEARTBEAT_URL=
ENV
  chmod 0600 /etc/dat-commerce/ops.env; }

say "swap + sysctl"
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
cat > /etc/sysctl.d/90-dat-commerce.conf <<'S'
vm.swappiness=10
vm.overcommit_memory=1
S
sysctl --system >/dev/null

say "firewall (deny inbound except SSH; docker publishes no ports; ingress is the outbound tunnel)"
if ufw status | grep -q inactive; then
  ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
  ufw limit 22/tcp >/dev/null; ufw --force enable >/dev/null
else echo "ufw already active: left unchanged"; fi

say "fail2ban + unattended-upgrades"
cat > /etc/fail2ban/jail.d/dat.local <<'J'
[sshd]
enabled = true
maxretry = 5
bantime = 1h
J
systemctl enable --now fail2ban >/dev/null; systemctl restart fail2ban
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null

if [ "${HARDEN_SSH:-0}" = 1 ]; then
  say "ssh hardening"
  printf 'PasswordAuthentication no\nPermitRootLogin prohibit-password\n' > /etc/ssh/sshd_config.d/90-dat.conf
  sshd -t && systemctl reload ssh
fi

say "systemd units"
for u in "$REPO"/deploy/systemd/*; do sed -e "s#/opt/dat-commerce/repo#$REPO#g" -e 's/^User=datcommerce/User=root/' "$u" > "/etc/systemd/system/$(basename "$u")"; done
systemctl daemon-reload
systemctl enable --now dat-commerce-health.timer
echo "Backup timers (local dump works without R2/age):"
echo "  systemctl enable --now dat-commerce-backup@staging.timer"
echo "  systemctl enable --now dat-commerce-backup@production.timer"
say "done. Next: $REPO/deploy/deploy.sh staging <sha>"
