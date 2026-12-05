#!/usr/bin/env bash
# rotate-admin.sh <env> <email>: new random admin password (secrets/admin_password[.<env>]), removes the old Medusa user + auth identity, recreates it. Never prints the password.
set -euo pipefail
ENVN="${1:?env}"; EMAIL="${2:?email}"; HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; . "$HERE/scripts/ops/lib.sh"
SD="${DC_SECRETS_DIR:-$DC_ROOT/secrets}"; AP="$SD/admin_password"; [ "$ENVN" = staging ] || AP="$AP.$ENVN"
umask 077; openssl rand -hex 16 > "$AP"
[[ "$EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || { echo "bad email" >&2; exit 1; }
dcx "$ENVN" exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -q" <<SQL
delete from auth_identity where id in (select auth_identity_id from provider_identity where entity_id='$EMAIL');
delete from "user" where email='$EMAIL';
SQL
bash "$HERE/deploy/create-admin.sh" "$ENVN" "$EMAIL"
