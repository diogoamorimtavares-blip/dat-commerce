#!/usr/bin/env bash
# Idempotent bootstrap for Ubuntu 24.04. Run as root FROM the repo checkout at /opt/dat-commerce/repo:
#   sudo bash /opt/dat-commerce/repo/deploy/bootstrap-vps.sh
# Does NOT change SSH config unless HARDEN_SSH=1 (do that only after confirming key login works).
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
DC=/opt/dat-commerce; REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export DEBIAN_FRONTEND=noninteractive
say() { echo "== $*"; }

say "packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg ufw fail2ban unattended-upgrades git jq age rclone python3 chrony util-linux

say "docker"
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release; echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
cat > /etc/docker/daemon.json <<'JSON'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "5" }, "live-restore": true }
JSON
systemctl enable --now docker
systemctl reload docker 2>/dev/null || systemctl restart docker

say "user + layout"
id datcommerce &>/dev/null || useradd --create-home --shell /bin/bash datcommerce
usermod -aG docker datcommerce
install -d -o datcommerce -g datcommerce -m 0755 "$DC" "$DC/state" "$DC/state/staging" "$DC/state/production"
install -d -o root -g datcommerce -m 0750 "$DC/env" /etc/dat-commerce
install -d -o datcommerce -g datcommerce -m 0700 /var/backups/dat-commerce /var/lib/dat-commerce
if [ ! -e "$DC/repo" ] && [ "$REPO" != "$DC/repo" ]; then ln -s "$REPO" "$DC/repo"; fi
chown -R datcommerce:datcommerce "$REPO" 2>/dev/null || true
[ -d /home/datcommerce/.ssh ] || install -d -o datcommerce -g datcommerce -m 0700 /home/datcommerce/.ssh

say "env files (secrets generated once, never overwritten)"
gen() { openssl rand -hex 24; }
for e in staging production; do
  f="$DC/env/$e.env"
  if [ ! -e "$f" ]; then
    pg="$(gen)"; rd="$(gen)"
    sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$pg/" -e "s/^REDIS_PASSWORD=.*/REDIS_PASSWORD=$rd/" \
        -e "s/__PGPASS__/$pg/" -e "s/__REDISPASS__/$rd/" \
        -e "s/^JWT_SECRET=.*/JWT_SECRET=$(gen)/" -e "s/^COOKIE_SECRET=.*/COOKIE_SECRET=$(gen)/" \
        "$REPO/deploy/env/$e.env.example" > "$f"
    chown root:datcommerce "$f"; chmod 0640 "$f"; echo "created $f"
  fi
done
[ -e /etc/dat-commerce/ops.env ] || { cat > /etc/dat-commerce/ops.env <<'ENV'
# Backup / alert settings (0640 root:datcommerce)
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
  chown root:datcommerce /etc/dat-commerce/ops.env; chmod 0640 /etc/dat-commerce/ops.env; }
[ -e /etc/dat-commerce/age-recipients.txt ] || echo "# paste age1... public key(s) here, one per line" > /etc/dat-commerce/age-recipients.txt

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
ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
ufw limit 22/tcp >/dev/null; ufw --force enable >/dev/null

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
cp "$REPO"/deploy/systemd/* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now dat-commerce-health.timer
echo "Backup/drill timers are enabled per env after R2 + age are configured:"
echo "  systemctl enable --now dat-commerce-backup@staging.timer dat-commerce-drill@staging.timer"
say "done. Next: edit $DC/env/staging.env (URLs, tunnel token, keys), then: sudo -u datcommerce $REPO/deploy/deploy.sh staging <sha>"
