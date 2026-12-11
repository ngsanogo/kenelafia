#!/usr/bin/env bash
# Attachment half on its own schedule; heartbeat gated on DB recoverability (fail-closed).
#
# Usage: backup-files.sh [/path/to/backups]    (DRY_RUN=1 logs plan only)
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/lib/actions.sh"

BACKUP_DIR="${1:-/backups}"
STANZA="${PGBACKREST_STANZA:-kenelafia}"
LEDGER_DIR="${ERASURE_LEDGER_DIR:-/var/lib/kenelafia/erasure-ledger}"

write_heartbeat() {
  heartbeat="$1"
  mkdir -p "$(dirname "${heartbeat}")"
  printf '{"schema":1,"completedAt":"%s","epochSeconds":%s}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(date -u +%s)" >"${heartbeat}.part"
  mv "${heartbeat}.part" "${heartbeat}"
}

if [[ -z "${DRY_RUN:-}" && ! -d "${LEDGER_DIR}" ]]; then
  echo "[backup-files] ⛔ the erasure ledger is not mounted at ${LEDGER_DIR} — refusing a cycle" >&2
  echo "[backup-files]   whose backups could not re-apply Art. 17 erasures after a restore." >&2
  exit 1
fi

echo "[backup-files] === attachments mirror ==="
run_action /usr/local/bin/attachments-backup.sh "${BACKUP_DIR}"

echo "[backup-files] === erasure ledger snapshot -> ${BACKUP_DIR}/erasure-ledger ==="
run_action mkdir -p "${BACKUP_DIR}/erasure-ledger"
run_action cp -R "${LEDGER_DIR}/." "${BACKUP_DIR}/erasure-ledger/"

if [[ -n "${BACKUP_STATUS_DIR:-}" ]]; then
  if pgbackrest --stanza="${STANZA}" check >/dev/null 2>&1 &&
    pgbackrest --stanza="${STANZA}" info 2>/dev/null | grep -q 'backup:'; then
    echo "[backup-files] === recording completion heartbeat -> ${BACKUP_STATUS_DIR}/last-backup.json ==="
    run_action write_heartbeat "${BACKUP_STATUS_DIR}/last-backup.json"
  else
    action_note "database not recoverable — heartbeat NOT refreshed (fail-closed)"
    echo "[backup-files] ⚠ database backup/archiving is not healthy — leaving last-backup.json stale" >&2
    echo "[backup-files]   on purpose, so the status alarm fires instead of a false green." >&2
  fi
fi

echo "[backup-files] complete — attachments"
