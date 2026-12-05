#!/usr/bin/env bash
# create-admin.sh <env> <email>: creates a Medusa admin user with password from secrets/admin_password (never printed).
set -euo pipefail
ENVN="${1:?env}"; EMAIL="${2:?email}"; HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$HERE/scripts/ops/lib.sh"
export IMAGE_TAG="${IMAGE_TAG:-$(cat "$DC_ROOT/state/$ENVN/current_tag")}"
APF="${DC_SECRETS_DIR:-$DC_ROOT/secrets}/admin_password"; [ "$ENVN" = staging ] || APF="$APF.$ENVN"
export ADMIN_EMAIL="$EMAIL" ADMIN_PW="$(tr -d '\r\n' < "$APF")"
dcx "$ENVN" --profile tools run --rm -T -e ADMIN_EMAIL -e ADMIN_PW migrate sh -c 'npx medusa user -e "$ADMIN_EMAIL" -p "$ADMIN_PW"' 2>&1 | tail -3 | grep -viE "password|secret" || true
echo "admin $EMAIL: done (password in $APF)"
