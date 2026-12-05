#!/usr/bin/env bash
# Usage: deploy/deploy.sh <staging|production> <git-sha|ref>
# fetch -> build image dat-commerce:<sha> -> pre-deploy dump -> migrate (one-off) -> swap -> health gate -> rollback on failure.
# Runs on the VPS (as root). Repo checkout: $DC_REPO_DIR (default /opt/dat-commerce/app).
# Secrets: $DC_ROOT/secrets/* (one value per file) are rendered into state/<env>/runtime.env on every run.
set -euo pipefail
ENVN="${1:?env: staging|production}"; REF="${2:?git sha or ref}"
case "$ENVN" in staging|production) ;; *) echo "bad env" >&2; exit 1;; esac
DC_ROOT="${DC_ROOT:-/opt/dat-commerce}"
[ "$ENVN" != production ] || [ "${DC_PROD_CONFIRM:-}" = yes ] || { echo "production deploy needs DC_PROD_CONFIRM=yes (owner-approved)" >&2; exit 1; }
ENV_FILE="$DC_ROOT/env/$ENVN.env"
STATE="$DC_ROOT/state/$ENVN"; mkdir -p "$STATE"
SRC="${DC_SRC:-${DC_REPO_DIR:-$DC_ROOT/app}}"          # override for local proof
COMPOSE_EXTRA="${COMPOSE_EXTRA:-}"      # e.g. "-f docker-compose.local.yml" for local proof
PROJECT="dc-$ENVN"
[ -r "$ENV_FILE" ] || { echo "missing $ENV_FILE" >&2; exit 1; }
DC_ROOT="$DC_ROOT" bash "$(dirname "${BASH_SOURCE[0]}")/gen-secrets.sh" "$ENVN" >/dev/null
DC_ROOT="$DC_ROOT" bash "$(dirname "${BASH_SOURCE[0]}")/render-env.sh" "$ENVN"
RUNTIME_ENV="$STATE/runtime.env"
log() { echo "[$(date -u +%FT%TZ)] $*"; }
alert() { [ -x "$SRC/scripts/ops/notify.sh" ] && "$SRC/scripts/ops/notify.sh" "🛑" "$*" || true; }

exec 9>"$STATE/deploy.lock"; flock -n 9 || { echo "deploy already running" >&2; exit 1; }

cd "$SRC"
if [ -z "${DC_SKIP_GIT:-}" ]; then
  git fetch --prune origin
  git checkout --detach "$REF"
fi
SHA="$(git rev-parse --short=12 HEAD)"
PREV="$(cat "$STATE/current_tag" 2>/dev/null || true)"
log "deploying $ENVN: $SHA (previous: ${PREV:-none})"

COMPOSE_FILES=(-f "$SRC/docker-compose.prod.yml")
dc() { IMAGE_TAG="$TAG" DC_ENV_FILE="$RUNTIME_ENV" docker compose -p "$PROJECT" --env-file "$RUNTIME_ENV" \
         "${COMPOSE_FILES[@]}" $COMPOSE_EXTRA --profile tools $PROFILES "$@"; }
PROFILES=""; SVCS="server worker"
if grep -Eq '^DC_INGRESS=host-tunnel' "$ENV_FILE"; then
  COMPOSE_FILES+=(-f "$SRC/docker-compose.host-tunnel.yml")   # server on 127.0.0.1:9000; host cloudflared service is the ingress
elif grep -Eq '^TUNNEL_TOKEN=.+' "$ENV_FILE"; then PROFILES="--profile tunnel"; SVCS="server worker cloudflared"; fi

TAG="$SHA"
# shellcheck disable=SC2086
docker build ${DOCKER_BUILD_ARGS:-} --build-arg GIT_SHA="$SHA" -t "dat-commerce:$SHA" "$SRC"

log "ensuring postgres + redis are up"
dc up -d --wait postgres redis

if [ -n "$PREV" ] && [ -z "${DC_SKIP_PREDUMP:-}" ]; then
  mkdir -p "$DC_ROOT/state/predeploy"
  log "pre-deploy dump"
  dc exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$DC_ROOT/state/predeploy/$ENVN-$(date -u +%Y%m%dT%H%M%S)-pre-$SHA.dump" || log "WARN predump failed"
  ls -1t "$DC_ROOT"/state/predeploy/"$ENVN"-* 2>/dev/null | tail -n +6 | xargs -r rm -f
fi

log "running migrations (one-off, new image)"
if ! dc run --rm migrate; then
  alert "$ENVN deploy $SHA: MIGRATION FAILED; running version untouched ($PREV)"; exit 1
fi

log "swapping server + worker"
dc up -d $SVCS

healthy() {
  for _ in $(seq 1 40); do
    s="$(docker inspect -f '{{.State.Health.Status}}' "$(dc ps -q server)" 2>/dev/null || echo none)"
    [ "$s" = healthy ] && return 0; sleep 3
  done; return 1
}
if healthy && [ "$(docker inspect -f '{{.State.Running}}' "$(dc ps -q worker)")" = true ]; then
  echo "$SHA" > "$STATE/current_tag"; [ -n "$PREV" ] && echo "$PREV" > "$STATE/previous_tag"
  log "OK: $ENVN now at $SHA"
  if [ "${DC_SEED:-1}" = 1 ]; then
    n="$(dc exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qtAX -c "select count(*) from region where deleted_at is null"' 2>/dev/null | tr -d '[:space:]')"
    if [ "${n:-x}" = 0 ]; then log "DB empty (0 regions): seeding"; dc run --rm migrate npx medusa exec ./seed/ritora.js || log "WARN seed failed"
    else log "seed skipped (regions=${n:-unknown})"; fi
  fi
  exit 0
fi

log "HEALTH GATE FAILED"; dc logs --tail 40 server worker || true
if [ -n "$PREV" ]; then
  log "rolling back to $PREV (DB migrations are not reverted; see RUNBOOK)"
  TAG="$PREV"; dc up -d server worker
  alert "$ENVN deploy $SHA FAILED health gate; rolled back to $PREV"
else
  alert "$ENVN deploy $SHA FAILED health gate; no previous version"
fi
exit 1
