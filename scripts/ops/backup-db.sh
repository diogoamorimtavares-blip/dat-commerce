#!/usr/bin/env bash
# Nightly encrypted pg_dump -> Cloudflare R2. Usage: backup-db.sh <staging|production>
# pg_dump streams straight into `age` (public key); only ciphertext touches disk. Private key is NOT on this host
# (except the optional drill key, see RUNBOOK). Config: /etc/dat-commerce/ops.env
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
ENVN="${1:?env}"
R2_BUCKET="${R2_BUCKET:-dat-backups}"
AGE_RECIPIENTS_FILE="${AGE_RECIPIENTS_FILE:-/etc/dat-commerce/age-recipients.txt}"
STAGE_DIR="${STAGE_DIR:-/var/backups/dat-commerce}"; KEEP_DAYS="${LOCAL_KEEP_DAYS:-2}"
HB="${BACKUP_HEARTBEAT_URL:-}"
DAY="$(date -u +%F)"; WORK="$STAGE_DIR/$ENVN/$DAY"
trap 'rc=$?; notify "🛑" "backup $ENVN FAILED rc=$rc"; heartbeat "$HB" fail; exit $rc' ERR
for b in age rclone sha256sum docker; do command -v "$b" >/dev/null || die "$b missing"; done
grep -q '^age1' "$AGE_RECIPIENTS_FILE" || die "no age1 recipient in $AGE_RECIPIENTS_FILE"
[ -n "${REMOTE_ROOT:-}" ] || { : "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ACCOUNT_ID:?}"; r2_env; }
umask 077; mkdir -p "$WORK"
log "pg_dump $ENVN"
dcx "$ENVN" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc --no-owner "$POSTGRES_DB"' | age -R "$AGE_RECIPIENTS_FILE" -o "$WORK/db.dump.age"
dcx "$ENVN" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qtAX' <<<"$ROWCOUNT_SQL" > "$WORK/rowcounts.tsv"
[ -s "$WORK/rowcounts.tsv" ] || die "empty rowcount manifest"
SHA="$(sha256sum "$WORK/db.dump.age" | cut -d' ' -f1)"
printf '{"env":"%s","created_utc":"%s","bytes":%s,"sha256":"%s","tables":%s}\n' "$ENVN" "$(date -u +%FT%TZ)" \
  "$(stat -c %s "$WORK/db.dump.age")" "$SHA" "$(wc -l < "$WORK/rowcounts.tsv")" > "$WORK/manifest.json"
for f in db.dump.age rowcounts.tsv manifest.json; do rclone copyto "$WORK/$f" "$(remote_path "$ENVN" "$DAY" "$f")" --retries 5; done
[ "$(rclone cat "$(remote_path "$ENVN" "$DAY" db.dump.age)" | sha256sum | cut -d' ' -f1)" = "$SHA" ] || die "remote checksum mismatch"
find "$STAGE_DIR/$ENVN" -mindepth 1 -maxdepth 1 -type d -mtime "+$KEEP_DAYS" -exec rm -rf {} + 2>/dev/null || true
log "✓ backup $ENVN $DAY ok ($(stat -c %s "$WORK/db.dump.age") bytes encrypted)"
trap - ERR; heartbeat "$HB"
