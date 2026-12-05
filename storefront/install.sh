#!/usr/bin/env bash
# One-shot, idempotent installer for the Ritora storefront STAGING on the DAT Commerce VPS (root).
# Run after the bundle is unpacked at /opt/dat-commerce/storefront. Never prints secrets.
set -euo pipefail
DC_ROOT="${DC_ROOT:-/opt/dat-commerce}"
SF="$DC_ROOT/storefront"
HOST="ritora-staging.datops.dev"
mkdir -p "$DC_ROOT/secrets"; chmod 700 "$DC_ROOT/secrets"

# 1. wrangler + node
nodemajor() { node -v 2>/dev/null | sed 's/^v//;s/\..*//' || echo 0; }
if [ "$(nodemajor)" -lt 20 ] 2>/dev/null || ! command -v node >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1 && apt-get install -y nodejs >/dev/null
fi
command -v wrangler >/dev/null || npm i -g wrangler@4.87.0 >/dev/null 2>&1
chmod +x "$SF/run.sh"

# 2. systemd unit for the worker (127.0.0.1:8788)
install -m 644 "$SF/deploy/ritora-storefront-staging.service" /etc/systemd/system/ritora-storefront-staging.service

# 3. basic-auth password (generated once, never printed) + Caddy (docker, host network) on 127.0.0.1:8789 -> 8788
PWF="$DC_ROOT/secrets/storefront_basic_auth"
[ -s "$PWF" ] || { head -c 18 /dev/urandom | base64 | tr -d '/+=\n' > "$PWF"; chmod 600 "$PWF"; }
mkdir -p "$DC_ROOT/storefront-caddy"; chmod 700 "$DC_ROOT/storefront-caddy"
docker pull -q caddy:2 >/dev/null
HASH="$(docker run --rm caddy:2 caddy hash-password --plaintext "$(cat "$PWF")")"
cat > "$DC_ROOT/storefront-caddy/Caddyfile" <<C
{
	admin off
	auto_https off
}
:8789 {
	bind 127.0.0.1
	basic_auth {
		ritora $HASH
	}
	reverse_proxy 127.0.0.1:8788
}
C
chmod 600 "$DC_ROOT/storefront-caddy/Caddyfile"
docker rm -f ritora-storefront-auth >/dev/null 2>&1 || true
docker run -d --name ritora-storefront-auth --restart always --network host \
  -v "$DC_ROOT/storefront-caddy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 >/dev/null

# 4. start the worker
systemctl daemon-reload
systemctl enable --now ritora-storefront-staging.service
systemctl restart ritora-storefront-staging.service

# 5. tunnel ingress: ritora-staging.datops.dev -> 127.0.0.1:8789, BEFORE the catch-all 404 rule
CF=/etc/cloudflared/config.yml
if ! grep -q "$HOST" "$CF"; then
  cp "$CF" "$CF.bak.$(date +%s)"
  python3 - "$CF" "$HOST" <<'P'
import re,sys
p,host=sys.argv[1:3]
L=open(p).read().split('\n')
for i,l in enumerate(L):
    if re.match(r'^\s*-\s*service:\s*http_status:404\s*$',l):
        ind=re.match(r'^(\s*)',l).group(1)
        L[i:i]=[f'{ind}- hostname: {host}',f'{ind}  service: http://127.0.0.1:8789']
        break
else:
    sys.exit('no http_status:404 catch-all found in '+p)
open(p,'w').write('\n'.join(L))
P
fi
cloudflared tunnel ingress validate --config "$CF" >/dev/null 2>&1 || cloudflared --config "$CF" tunnel ingress validate
cloudflared tunnel route dns dat-commerce-staging "$HOST" || true
systemctl restart cloudflared
echo "installed. password file: $PWF (user: ritora)"
