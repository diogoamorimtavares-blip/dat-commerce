# shellcheck shell=bash
export RCLONE_CONFIG="${RCLONE_CONFIG:-/dev/null}"
# Shared ops helpers. Config comes from /etc/dat-commerce/ops.env (0600) or the environment (tests).
[ -r "${OPS_ENV:-/etc/dat-commerce/ops.env}" ] && . "${OPS_ENV:-/etc/dat-commerce/ops.env}"
DC_ROOT="${DC_ROOT:-/opt/dat-commerce}"
HERE_OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
log()  { echo "→ $*"; }
warn() { echo "! $*" >&2; }
die()  { echo "✗ $*" >&2; exit 1; }
notify() { "$HERE_OPS/notify.sh" "$@" || true; }
# heartbeat <url> [fail]  (healthchecks.io style: <url> or <url>/fail). URL read via stdin so it is not in argv.
heartbeat() { [ -n "${1:-}" ] || return 0; local u="$1"; [ "${2:-}" = fail ] && u="${u%/}/fail"
  printf 'url = "%s"\n' "$u" | curl -K - -fsS --max-time 15 >/dev/null 2>&1 || warn "heartbeat failed"; }
r2_env() { export RCLONE_S3_PROVIDER=Cloudflare RCLONE_S3_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_S3_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" RCLONE_S3_REGION=auto RCLONE_S3_NO_CHECK_BUCKET=true \
  RCLONE_S3_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"; }
# remote_path <env> <day> <file>: REMOTE_ROOT (local dir) overrides R2 for tests
remote_path() { if [ -n "${REMOTE_ROOT:-}" ]; then echo "$REMOTE_ROOT/commerce/$1/$2/$3"; else echo ":s3:${R2_BUCKET}/commerce/$1/$2/$3"; fi; }
# dcx <env> <args…>: docker compose for an environment
DC_REPO_DIR="${DC_REPO_DIR:-$DC_ROOT/app}"
# compose_args <env>: sets CF (env file) and CA (-f args). Ingress mode comes from DC_INGRESS in env/<env>.env (host-tunnel|tunnel).
compose_args() { local e="$1" src="${DC_SRC:-$DC_REPO_DIR}"
  CF="$DC_ROOT/state/$e/runtime.env"; [ -r "$CF" ] || CF="$DC_ROOT/env/$e.env"
  CA=(-f "$src/docker-compose.prod.yml")
  grep -Eq '^DC_INGRESS=host-tunnel' "$DC_ROOT/env/$e.env" 2>/dev/null && CA+=(-f "$src/docker-compose.host-tunnel.yml")
  # shellcheck disable=SC2206
  CA+=(${COMPOSE_EXTRA:-}); }
dcx() { local e="$1"; shift; compose_args "$e"; DC_ENV_FILE="$CF" docker compose -p "dc-$e" --env-file "$CF" "${CA[@]}" "$@"; }
ROWCOUNT_SQL="select n.nspname || E'\t' || c.relname || E'\t' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','p') and not c.relispartition and n.nspname not in ('pg_catalog','information_schema','pg_toast') order by 1;"
