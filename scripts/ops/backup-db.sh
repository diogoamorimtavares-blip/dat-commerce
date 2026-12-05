#!/usr/bin/env bash
# Nightly pg_dump. Usage: backup-db.sh <staging|production>
# Always: local dump in $STAGE_DIR/<env>/<day>/ (7-day retention). Optional: age encryption (if /etc/dat-commerce/age-recipients.txt has an age1 key)
# and R2 upload (if R2_* set). Telegram/heartbeat via /etc/dat-commerce/ops.env, skipped when unset.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
ENVN="${1:?env}"
R2_BUCKET="${R2_BUCKET:-dat-backups}"
AGE_RECIPIENTS_FILE="${AGE_RECIPIENTS_FILE:-/etc/dat-commerce/age-recipients.txt}"
STAGE_DIR="${STAGE_DIR:-/var/backups/dat-commerce}"; KEEP_DAYS="${LOCAL_KEEP_DAYS:-7}"
HB="${BACKUP_HEARTBEAT_URL:-}"
DAY="$(date -u +%F)"; WORK="$STAGE_DIR/$ENVN/$DAY"
trap 'rc=$?; notify "🛑" "backup $ENVN FAILED rc=$rc"; heartbeat "$HB" fail; exit $rc' ERR
command -v docker >/dev/null || die "docker missing"
USE_AGE=0; if command -v age >/dev/null && grep -qs '^age1' "$AGE_RECIPIENTS_FILE"; then USE_AGE=1; fi
USE_R2=0; if [ -n "${REMOTE_ROOT:-}" ] || { [ -n "${R2_ACCESS_KEY_ID:-}" ] && [ -n "${R2_SECRET_ACCESS_KEY:-}" ] && [ -n "${R2_ACCOUNT_ID:-}" ] && command -v rclone >/dev/null; }; then USE_R2=1; fi
[ "$USE_R2" = 1 ] && [ "$USE_AGE" = 0 ] && die "R2 upload requires an age recipient (never upload plaintext)"
[ -n "${REMOTE_ROOT:-}" ] || { [ "$USE_R2" = 0 ] || r2_env; }
umask 077; mkdir -p "$WORK"
log "pg_dump $ENVN (age=$USE_AGE r2=$USE_R2)"
if [ "$USE_AGE" = 1 ]; then OUT=db.dump.age; dcx "$ENVN" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc --no-owner "$POSTGRES_DB"' | age -R "$AGE_RECIPIENTS_FILE" -o "$WORK/$OUT"
else OUT=db.dump; dcx "$ENVN" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc --no-owner "$POSTGRES_DB"' > "$WORK/$OUT"; fi
[ -s "$WORK/$OUT" ] || die "empty dump"
dcx "$ENVN" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qtAX' <<<"$ROWCOUNT_SQL" > "$WORK/rowcounts.tsv"
[ -s "$WORK/rowcounts.tsv" ] || die "empty rowcount manifest"
SHA="$(sha256sum "$WORK/$OUT" | cut -d' ' -f1)"
printf '{"env":"%s","created_utc":"%s","bytes":%s,"sha256":"%s","tables":%s,"encrypted":%s}\n' "$ENVN" "$(date -u +%FT%TZ)" \
  "$(stat -c %s "$WORK/$OUT")" "$SHA" "$(wc -l < "$WORK/rowcounts.tsv")" "$([ "$USE_AGE" = 1 ] && echo true || echo false)" > "$WORK/manifest.json"
if [ "$USE_R2" = 1 ]; then
  for f in "$OUT" rowcounts.tsv manifest.json; do rclone copyto "$WORK/$f" "$(remote_path "$ENVN" "$DAY" "$f")" --retries 5; done
  [ "$(rclone cat "$(remote_path "$ENVN" "$DAY" "$OUT")" | sha256sum | cut -d' ' -f1)" = "$SHA" ] || die "remote checksum mismatch"
fi
find "$STAGE_DIR/$ENVN" -mindepth 1 -maxdepth 1 -type d -mtime "+$KEEP_DAYS" -exec rm -rf {} + 2>/dev/null || true
log "✓ backup $ENVN $DAY ok ($(stat -c %s "$WORK/$OUT") bytes)"
trap - ERR; heartbeat "$HB"
