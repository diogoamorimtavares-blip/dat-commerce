#!/usr/bin/env bash
# Restore drill: latest backup -> decrypt -> restore into a throwaway, network-less postgres container -> row-count check.
# Never touches the live DB. Usage: restore-drill.sh <staging|production> [YYYY-MM-DD|latest]
# Needs an age identity: $AGE_IDENTITY_FILE (default /etc/dat-commerce/age-drill-identity.txt) or run it from a laptop.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
ENVN="${1:?env}"; DAY="${2:-latest}"
R2_BUCKET="${R2_BUCKET:-dat-backups}"; IDENT="${AGE_IDENTITY_FILE:-/etc/dat-commerce/age-drill-identity.txt}"
HB="${DRILL_HEARTBEAT_URL:-}"; TOL="${DRILL_TOLERANCE_PCT:-2}"
TMP="$(mktemp -d)"; CN="dc-drill-$$"; START=$(date +%s)
cleanup() { docker rm -f "$CN" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
fail() { warn "$1"; notify "🛑" "restore drill $ENVN FAILED: $1"; heartbeat "$HB" fail; exit 1; }
trap cleanup EXIT; trap 'fail "unexpected error line $LINENO"' ERR
[ -r "$IDENT" ] || fail "age identity missing ($IDENT)"
[ -n "${REMOTE_ROOT:-}" ] || { : "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ACCOUNT_ID:?}"; r2_env; }
if [ "$DAY" = latest ]; then
  base="$(remote_path "$ENVN" "" "")"; base="${base%/}"
  DAY="$(rclone lsf "${base%/}" --dirs-only | tr -d '/' | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' | sort | tail -1)"
  [ -n "$DAY" ] || fail "no backups found"
fi
log "drill for $ENVN $DAY"
for f in db.dump.age rowcounts.tsv manifest.json; do rclone copyto "$(remote_path "$ENVN" "$DAY" "$f")" "$TMP/$f"; done
want="$(sed -n 's/.*"sha256":"\([0-9a-f]*\)".*/\1/p' "$TMP/manifest.json")"
[ "$(sha256sum "$TMP/db.dump.age" | cut -d' ' -f1)" = "$want" ] || fail "ciphertext checksum mismatch"
docker run -d --name "$CN" --network none --tmpfs /var/lib/postgresql/data:rw,size=2g -e POSTGRES_PASSWORD=drill postgres:16-alpine >/dev/null
for _ in $(seq 1 60); do docker exec "$CN" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
docker exec "$CN" pg_isready -U postgres -q || fail "scratch postgres not ready"
docker exec "$CN" createdb -U postgres drill
set +e; trap - ERR
age -d -i "$IDENT" "$TMP/db.dump.age" | docker exec -i "$CN" pg_restore -U postgres -d drill --no-owner 2>"$TMP/restore.err"
RC=("${PIPESTATUS[@]}"); set -e; trap 'fail "unexpected error line $LINENO"' ERR
[ "${RC[0]}" -eq 0 ] || fail "decrypt failed"
ERRS="$(grep -c '^pg_restore: error' "$TMP/restore.err" || true)"; [ "$ERRS" -eq 0 ] || { head "$TMP/restore.err" >&2; fail "pg_restore reported $ERRS errors"; }
docker exec -i "$CN" psql -U postgres -d drill -qtAX <<<"$ROWCOUNT_SQL" > "$TMP/got.tsv"
python3 - "$TMP/rowcounts.tsv" "$TMP/got.tsv" "$TOL" "${CRITICAL_TABLES:-public.mikro_orm_migrations}" <<'PY' || fail "row-count verification failed"
import sys
def load(p):
    d={}
    for l in open(p):
        a=l.rstrip("\n").split("\t")
        if len(a)==3 and a[2].isdigit(): d[a[0]+"."+a[1]]=int(a[2])
    return d
exp,got,tol,crit=load(sys.argv[1]),load(sys.argv[2]),float(sys.argv[3]),sys.argv[4].split()
miss=[t for t in exp if t not in got]
drift=[(t,exp[t],got[t]) for t in exp if t in got and abs(got[t]-exp[t])>max(1,exp[t]*tol/100)]
bad=[t for t in crit if got.get(t,0)<1]
print(f"tables expected={len(exp)} restored={len(exp)-len(miss)} rows expected={sum(exp.values())} restored={sum(got.get(t,0) for t in exp)}")
for x in miss[:10]: print("MISSING",x)
for x in drift[:10]: print("DRIFT",x)
for x in bad: print("CRITICAL_EMPTY",x)
sys.exit(1 if miss or drift or bad else 0)
PY
log "✓ restore drill passed: $ENVN $DAY in $(( $(date +%s)-START ))s"
notify "✅" "restore drill passed: $ENVN $DAY ($(( $(date +%s)-START ))s)"
trap - ERR; heartbeat "$HB"
