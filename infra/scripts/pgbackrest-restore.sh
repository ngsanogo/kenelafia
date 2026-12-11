#!/usr/bin/env bash
# Physical PITR restore — overwrites pgdata; run with postgres stopped (postgres service, rw pgdata).
# Optional PGBACKREST_PG1_PATH for scratch drill. FORCE=1 if postmaster.pid present.
#
# Usage:
#   pgbackrest-restore.sh                         # -> latest (replay all archived WAL)
#   pgbackrest-restore.sh "2026-07-29 14:30:00+00"  # -> PITR to that instant (UTC offset explicit)
set -euo pipefail

STANZA="${PGBACKREST_STANZA:-kenelafia}"
PG1_PATH="${PGBACKREST_PG1_PATH:-/var/lib/postgresql/18/docker}"
TARGET="${1:-}"

: "${PGBACKREST_REPO1_CIPHER_PASS:?PGBACKREST_REPO1_CIPHER_PASS required to read the encrypted repository}"

banner() {
  echo ""
  echo "  ***********************************************************************"
  for line in "$@"; do echo "  *** ${line}"; done
  echo "  ***********************************************************************"
  echo ""
}

# Refuse restore while postmaster.pid exists (live server).
if [[ -f "${PG1_PATH}/postmaster.pid" && "${FORCE:-}" != "1" ]]; then
  banner \
    "⛔ REFUSED — a PostgreSQL server appears to be RUNNING on ${PG1_PATH}" \
    "" \
    "   A physical restore OVERWRITES the data directory. Restoring under a live" \
    "   server corrupts it. Stop the postgres service first:" \
    "" \
    "     docker compose -f docker-compose.yml --env-file .env.prod stop postgres" \
    "" \
    "   Then re-run this restore. (FORCE=1 overrides — only if you know the server is down.)"
  exit 1
fi

# --delta for in-place speed; --target-action=promote ends recovery at PITR target.
set -- --stanza="${STANZA}" --pg1-path="${PG1_PATH}" --delta

if [[ -n "${TARGET}" ]]; then
  banner "PITR — restoring '${STANZA}' to ${TARGET} (UTC)"
  set -- "$@" --type=time "--target=${TARGET}" --target-action=promote
else
  banner "RESTORE — restoring '${STANZA}' to the LATEST archived point"
  set -- "$@" --type=default
fi

echo "[pgbackrest-restore] pgbackrest ${*} restore"
pgbackrest "$@" restore

banner \
  "DATABASE RESTORED into ${PG1_PATH}." \
  "" \
  "   1. Start postgres — it replays WAL to the target, then promotes:" \
  "        docker compose … up -d postgres" \
  "   2. ATTACHMENTS are NOT restored. A record has TWO halves — restore the" \
  "        object store next:  attachments-restore.sh" \
  "   3. Then re-apply the Art. 17 erasure ledger (node dist/sites/erasureLedgerReapplyCli.js on" \
  "        sync-api) BEFORE the stack serves anyone." \
  "   The order and the commands: infra/scripts/README.md § Restore (product repository)." \
  "   Workstations then detect the rollback and re-send what they hold."
