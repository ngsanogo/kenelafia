#!/usr/bin/env bash
# Restore drill: backup, destroy DB volume, restore per infra/scripts/README.md, assert rows and
# attachments, and that a workstation sends back what the restore lost.
# Usage: bash scripts/restore-drill.sh, after `pnpm install`: the workstation is the product's code.
#
# Every single-quoted command below runs inside a container, and its $VARIABLES are that container's.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PROJECT=kenelafia-restore
# Its own networks, image tag and edge port, so it never touches `pnpm demo`; backups never fire on
# a schedule.
export EDGE_NETWORK=kenelafia_restore_edge INTERNAL_NETWORK=kenelafia_restore_internal IMAGE_TAG=restore
export LOCAL_EDGE_PORT=8790
WORKSTATION_PORT=8791
export BACKUP_DB_FULL_CRON='0 0 1 1 *'
export BACKUP_DB_DIFF_CRON='0 0 1 1 *'
export BACKUP_FILES_CRON='0 0 1 1 *'
COMPOSE=(docker compose -p "$PROJECT" --env-file .env.demo)
PGDATA_VOLUME="${PROJECT}_pgdata"

step() { echo "▶ restore-drill : $*"; }
fail() {
  echo "✗ restore-drill : $*" >&2
  exit 1
}

WORKSTATION_PID=
cleanup() {
  [[ -n "$WORKSTATION_PID" ]] && kill "$WORKSTATION_PID" 2>/dev/null
  "${COMPOSE[@]}" down --remove-orphans -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

# psql inside the database container, as the cluster's own superuser.
sql() {
  "${COMPOSE[@]}" exec -T postgres sh -c 'psql -X -q -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<<"$1"
}

# A shell in a one-off backup container, with an rclone remote `SRC:` on the object store.
in_backup() {
  "${COMPOSE[@]}" run --rm --no-deps -T --entrypoint sh backup -c '
    export RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_PROVIDER=Other
    export RCLONE_CONFIG_SRC_ENDPOINT="$S3_ENDPOINT" RCLONE_CONFIG_SRC_REGION="$S3_REGION"
    export RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$S3_ACCESS_KEY" RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$S3_SECRET_KEY"
    export RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true
    '"$1"
}

# Stores stdin as an attachment. The API turns on the bucket's encryption, and RustFS then answers
# with an ETag that is not the content's MD5: rclone would call a good upload corrupted. The drill
# compares SHA-256 digests of the content itself.
put_object() {
  in_backup "rclone rcat --ignore-checksum \"SRC:\$S3_BUCKET/restore-drill/$1\""
}

object_digest() {
  in_backup "rclone cat \"SRC:\$S3_BUCKET/restore-drill/$1\" | sha256sum | cut -d' ' -f1"
}

# One step of the workstation (apps/web/scripts/restore-workstation.ts); prints its answer.
ws() {
  curl -fsS --max-time 120 "http://127.0.0.1:${WORKSTATION_PORT}/$1" || fail "the workstation failed at /$1"
}

demo_env() { sed -n "s/^$1=//p" .env.demo; }

wait_healthy() {
  local service="$1" id state
  for _ in $(seq 1 90); do
    id="$("${COMPOSE[@]}" ps -q "$service")"
    state="$([[ -n "$id" ]] && docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || echo starting)"
    [[ "$state" == "healthy" ]] && return 0
    sleep 2
  done
  "${COMPOSE[@]}" logs --tail 50 "$service" >&2 || true
  fail "$service never became healthy"
}

step "images, and the packages the workstation imports"
cleanup
"${COMPOSE[@]}" build postgres sync-api sync-api-migrate backup
pnpm exec turbo run build --filter='@kenelafia/web^...' --output-logs=errors-only
# Built once: every later `up` and `run` uses these images as they are, never a rebuild.
export COMPOSE_PULL_POLICY=missing
docker network inspect "$EDGE_NETWORK" >/dev/null 2>&1 || docker network create "$EDGE_NETWORK" >/dev/null

step "stack up (database, object store, server, backup sidecar, edge)"
"${COMPOSE[@]}" up -d postgres rustfs sync-api backup traefik
for service in postgres rustfs sync-api traefik; do wait_healthy "$service"; done

step "a workstation signs in to the demo facility, through the edge"
# The demo edge answers for PUBLIC_DOMAIN of .env.demo, on loopback and without TLS.
SYNC_API_URL="http://kenelafia.localhost:${LOCAL_EDGE_PORT}" \
  RESTORE_WORKSTATION_PORT="$WORKSTATION_PORT" \
  DEMO_FACILITY_ID="$(demo_env DEMO_FACILITY_ID)" \
  DEMO_FACILITY_ADMIN_USERNAME="$(demo_env DEMO_FACILITY_ADMIN_USERNAME)" \
  DEMO_FACILITY_ADMIN_PASSWORD="$(demo_env DEMO_FACILITY_ADMIN_PASSWORD)" \
  bash -c 'cd apps/web && exec node_modules/.bin/tsx --tsconfig tsconfig.app.json scripts/restore-workstation.ts' &
WORKSTATION_PID=$!
for _ in $(seq 1 60); do
  curl -fsS --max-time 2 "http://127.0.0.1:${WORKSTATION_PORT}/ready" >/dev/null 2>&1 && break
  kill -0 "$WORKSTATION_PID" 2>/dev/null || fail "the workstation could not sign in"
  sleep 2
done
ws ready >/dev/null

step "a record before the backup: one row, one attachment, a patient from the workstation"
sql "CREATE TABLE restore_drill (step text PRIMARY KEY); INSERT INTO restore_drill VALUES ('before-backup');"
PATIENT_ARCHIVED="$(ws 'record?family=AVANT-SAUVEGARDE')"
printf 'radiograph %s' "$RANDOM$RANDOM" | put_object before.bin
BEFORE_DIGEST="$(object_digest before.bin)"
MIGRATIONS="$(sql 'SELECT count(*) FROM schema_migrations')"

step "backup once: base backup, then the attachment mirror"
"${COMPOSE[@]}" run --rm --no-deps -T backup once

step "after the backup: a row only the WAL archive holds, an attachment the mirror lacks"
sql "INSERT INTO restore_drill VALUES ('after-backup');"
in_backup 'pgbackrest --stanza=kenelafia check'
printf 'scan %s' "$RANDOM$RANDOM" | put_object after.bin
AFTER_DIGEST="$(object_digest after.bin)"

step "a patient the archive never receives: written after the last archived WAL segment"
PATIENT_LOST="$(ws 'record?family=APRES-ARCHIVE')"
HELD="$(ws "holds?id=${PATIENT_LOST}")"
[[ "$HELD" == yes ]] || fail "the server did not take the second patient"

step "the host loses its database, its unarchived WAL, and the first attachment"
in_backup 'rclone deletefile "SRC:$S3_BUCKET/restore-drill/before.bin"'
# Killed, not stopped: a clean shutdown could still archive the segment that holds the second patient.
"${COMPOSE[@]}" kill postgres
"${COMPOSE[@]}" stop sync-api backup postgres
"${COMPOSE[@]}" rm -f sync-api backup postgres
docker volume rm "$PGDATA_VOLUME" >/dev/null

step "restore, by the documented procedure"
"${COMPOSE[@]}" run --rm --no-deps -T --user 70:70 -v "${PGDATA_VOLUME}:/var/lib/postgresql" \
  --entrypoint /usr/local/bin/pgbackrest-restore.sh postgres
"${COMPOSE[@]}" up -d postgres
wait_healthy postgres
"${COMPOSE[@]}" run --rm --no-deps -T --entrypoint /usr/local/bin/attachments-restore.sh backup
"${COMPOSE[@]}" run --rm --no-deps -T --entrypoint node sync-api dist/sites/erasureLedgerReapplyCli.js ||
  fail "the erasure ledger re-apply did not exit 0"
"${COMPOSE[@]}" up -d sync-api backup
wait_healthy sync-api

step "the record came back whole"
ROWS="$(sql 'SELECT string_agg(step, $$,$$ ORDER BY step) FROM restore_drill')"
MIGRATIONS_NOW="$(sql 'SELECT count(*) FROM schema_migrations')"
BEFORE_NOW="$(object_digest before.bin)"
AFTER_NOW="$(object_digest after.bin)"
[[ "$ROWS" == "after-backup,before-backup" ]] || fail "rows after restore: '${ROWS}', expected both"
[[ "$MIGRATIONS_NOW" == "$MIGRATIONS" ]] || fail "the migration ledger changed"
[[ "$BEFORE_NOW" == "$BEFORE_DIGEST" ]] || fail "the lost attachment did not come back intact"
[[ "$AFTER_NOW" == "$AFTER_DIGEST" ]] || fail "the restore deleted an attachment the mirror lacked"

step "the workstation sees what the restore lost, and sends it back"
HELD="$(ws "holds?id=${PATIENT_ARCHIVED}")"
[[ "$HELD" == yes ]] || fail "the archived patient did not come back"
HELD="$(ws "holds?id=${PATIENT_LOST}")"
[[ "$HELD" == no ]] || fail "the restore kept the unarchived patient: nothing was lost"
VERDICT="$(ws sync)"
[[ "$VERDICT" == rollback ]] || fail "the workstation's next cycle answered '${VERDICT}', not rollback"
RESENT="$(ws send-back)"
HELD="$(ws "holds?id=${PATIENT_LOST}")"
[[ "$HELD" == yes ]] || fail "the workstation sent ${RESENT} change(s) back, not the lost patient"
VERDICT="$(ws sync)"
[[ "$VERDICT" == ok ]] || fail "the cycle after the send-back answered '${VERDICT}'"

step "logical dump: restores into a new database, and refuses a dump that fails half-way"
"${COMPOSE[@]}" run --rm --no-deps -T --entrypoint /usr/local/bin/pg-backup.sh backup /backups
# The script below runs under its own `set -eu`; the `||` only names the failure.
# shellcheck disable=SC2310
in_backup '
  set -eu
  DUMP="$(ls /backups/kenelafia-*.sql.gz.gpg | tail -1)"
  /usr/local/bin/pg-restore.sh "$DUMP" drill_logical >/dev/null
  test "$(psql "${DATABASE_URL%/*}/drill_logical" -tAc "SELECT count(*) FROM restore_drill")" = 2
  export GNUPGHOME=/tmp/.gnupg && mkdir -p "$GNUPGHOME" && chmod 700 "$GNUPGHOME"
  gpg --batch --quiet --decrypt --pinentry-mode loopback --passphrase-fd 3 "$DUMP" 3<<EOF | gunzip > /tmp/dump.sql
$BACKUP_ENCRYPT_PASSPHRASE
EOF
  # A statement that fails in the middle of the dump, the way a dump from another schema does.
  LINES="$(wc -l < /tmp/dump.sql)"
  { head -n "$((LINES / 2))" /tmp/dump.sql; echo "SELECT 1 / 0;"; tail -n "+$((LINES / 2 + 1))" /tmp/dump.sql; } |
    gzip | gpg --batch --yes --quiet --symmetric --cipher-algo AES256 --pinentry-mode loopback \
      --passphrase-fd 3 -o /backups/kenelafia-20000101T000000Z.sql.gz.gpg 3<<EOF
$BACKUP_ENCRYPT_PASSPHRASE
EOF
  if /usr/local/bin/pg-restore.sh /backups/kenelafia-20000101T000000Z.sql.gz.gpg drill_broken >/dev/null 2>&1; then
    echo "a dump that fails half-way restored green" >&2
    exit 1
  fi
' || fail "the logical dump path"

echo "✓ restore-drill : GREEN — database, WAL, attachments, ledger, a workstation's lost change and logical dump all came back"
