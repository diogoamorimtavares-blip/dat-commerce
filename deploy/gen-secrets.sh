#!/usr/bin/env bash
# Idempotent. Appends missing generated secrets to $DC_ROOT/secrets/<env>.env (never overwrites an existing key) and
# creates secrets/admin_password if absent. Never prints values. Files 0600, dir 0700.
set -euo pipefail
ENVN="${1:-staging}"; DC_ROOT="${DC_ROOT:-/opt/dat-commerce}"; SD="${DC_SECRETS_DIR:-$DC_ROOT/secrets}"
F="$SD/$ENVN.env"; install -d -m 700 "$SD"; umask 077; touch "$F"
for k in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET COOKIE_SECRET DR_BFF_SECRET; do
  l="$(grep -E "^(export )?$k=" "$F" | tail -1 || true)"
  v="${l#*=}"; v="${v//[\"\' ]/}"
  # also honour a per-file secret
  f="$SD/$(echo "$k" | tr 'A-Z' 'a-z')"; [ "$ENVN" = staging ] || f="$f.$ENVN"
  if [ -z "$v" ] && [ ! -s "$f" ]; then
    [ -n "$(tail -c1 "$F")" ] && echo >> "$F"
    echo "$k=$(openssl rand -hex 24)" >> "$F"; echo "generated $k"
  fi
done
# Admin password is per environment: staging keeps the historical name, every other env gets admin_password.<env> (fresh, never shared).
AP="$SD/admin_password"; [ "$ENVN" = staging ] || AP="$SD/admin_password.$ENVN"
[ -s "$AP" ] || { openssl rand -hex 16 > "$AP"; echo "generated $(basename "$AP")"; }
chmod 600 "$F" "$AP"
