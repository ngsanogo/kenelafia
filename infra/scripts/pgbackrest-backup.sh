#!/usr/bin/env bash
# pgBackRest base backup + expire (backup before expire). Runs as postgres (repo owner).
#
# Usage: pgbackrest-backup.sh [full|diff|incr]
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/lib/actions.sh"

STANZA="${PGBACKREST_STANZA:-kenelafia}"
TYPE="${1:-full}"
case "${TYPE}" in
  full | diff | incr) ;;
  *)
    echo "[pgbackrest-backup] invalid backup type '${TYPE}' (expected full|diff|incr)" >&2
    exit 1
    ;;
esac

: "${PGBACKREST_REPO1_CIPHER_PASS:?PGBACKREST_REPO1_CIPHER_PASS required — refusing to run an unencrypted repository}"

write_db_heartbeat() {
  heartbeat="$1"
  mkdir -p "$(dirname "${heartbeat}")"
  printf '{"schema":1,"kind":"pgbackrest","type":"%s","completedAt":"%s","epochSeconds":%s}\n' \
    "${TYPE}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(date -u +%s)" >"${heartbeat}.part"
  mv "${heartbeat}.part" "${heartbeat}"
}

echo "[pgbackrest-backup] === ${TYPE} base backup of stanza '${STANZA}' ==="
run_action pgbackrest --stanza="${STANZA}" --type="${TYPE}" backup

echo "[pgbackrest-backup] === applying tiered retention (expire) ==="
run_action pgbackrest --stanza="${STANZA}" expire

if [[ -n "${BACKUP_STATUS_DIR:-}" ]]; then
  echo "[pgbackrest-backup] === recording DB heartbeat -> ${BACKUP_STATUS_DIR}/last-db-backup.json ==="
  run_action write_db_heartbeat "${BACKUP_STATUS_DIR}/last-db-backup.json"
fi

echo "[pgbackrest-backup] done — ${TYPE} backup + expire"
