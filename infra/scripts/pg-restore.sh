#!/usr/bin/env bash
# Logical restore (pg-restore). Default: new database; in-place requires explicit target name.
# FORCE=1 for non-empty target. ON_ERROR_STOP on psql load.
#
# Usage:
#   pg-restore.sh --list
#   pg-restore.sh /backups/kenelafia-20260717T112341Z.sql.gz.gpg            # -> new database
#   pg-restore.sh /backups/kenelafia-20260717T112341Z.sql.gz.gpg kenelafia  # -> IN PLACE
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/backups}"
: "${DATABASE_URL:?DATABASE_URL required}"

if [[ "${1:-}" == "--list" || $# -eq 0 ]]; then
  echo "Backups available in ${BACKUP_DIR} :"
  ls -1sh "${BACKUP_DIR}"/kenelafia-*.sql.gz* 2>/dev/null || echo "  (none)"
  echo ""
  echo "Usage : pg-restore.sh <file> [target-database]"
  echo "  without target-database  -> restore into a NEW database (safe)"
  echo "  with target-database     -> restore INTO that database (destructive : type deliberately)"
  exit 0
fi

FILE="$1"
[[ -f "${FILE}" ]] || {
  echo "[pg-restore] file not found : ${FILE}" >&2
  exit 1
}

# Split the URL once: everything up to the last '/' is the server, what follows is the database.
SERVER_URL="${DATABASE_URL%/*}"
SOURCE_DB="${DATABASE_URL##*/}"
SOURCE_DB="${SOURCE_DB%%\?*}" # drop any ?sslmode=... query string
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_DB="${2:-${SOURCE_DB}_restore_${STAMP}}"
TARGET_URL="${SERVER_URL}/${TARGET_DB}"
# `postgres` is the maintenance database: CREATE/DROP DATABASE cannot run from a connection to the
# database being created or dropped.
ADMIN_URL="${SERVER_URL}/postgres"

IN_PLACE="no"
[[ -n "${2:-}" ]] && IN_PLACE="yes"

echo "[pg-restore] source : ${FILE}"

# Recovery point from filename stamp (off-site copy mtime is not authoritative).
BACKUP_STAMP="$(basename "${FILE}" | sed -n 's/^kenelafia-\([0-9]\{8\}T[0-9]\{6\}Z\)\..*$/\1/p')"
if [[ -n "${BACKUP_STAMP}" ]]; then
  # GNU date -d vs BSD date -j for operator laptops and Alpine container.
  ISO="${BACKUP_STAMP:0:4}-${BACKUP_STAMP:4:2}-${BACKUP_STAMP:6:2} ${BACKUP_STAMP:9:2}:${BACKUP_STAMP:11:2}:${BACKUP_STAMP:13:2}"
  EPOCH="$(date -u -d "${ISO}" +%s 2>/dev/null || date -u -j -f '%Y-%m-%d %H:%M:%S' "${ISO}" +%s 2>/dev/null || true)"
  if [[ -n "${EPOCH}" ]]; then
    AGE_H=$((($(date -u +%s) - EPOCH) / 3600))
    echo "[pg-restore] RECOVERY POINT : state as of ${ISO} UTC — ${AGE_H}h of data will be lost"
  else
    echo "[pg-restore] RECOVERY POINT : state as of ${ISO} UTC"
  fi
else
  echo "[pg-restore] RECOVERY POINT : UNKNOWN (filename carries no timestamp) — verify before loading"
fi

if [[ "${IN_PLACE}" == "yes" ]]; then
  echo "[pg-restore] target : ${TARGET_DB}  ⚠ IN-PLACE RESTORE"
else
  echo "[pg-restore] target : ${TARGET_DB}  (new database, safe)"
fi

# --- Create the target if needed -------------------------------------------------------------
if ! psql "${ADMIN_URL}" -tAc "SELECT 1 FROM pg_database WHERE datname = '${TARGET_DB}'" | grep -q 1; then
  echo "[pg-restore] creating database ${TARGET_DB}"
  psql "${ADMIN_URL}" -q -c "CREATE DATABASE \"${TARGET_DB}\""
else
  TABLES="$(psql "${TARGET_URL}" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'" || echo 0)"
  if [[ "${TABLES}" != "0" && "${FORCE:-}" != "1" ]]; then
    echo "" >&2
    echo "  [pg-restore] REFUSED : database '${TARGET_DB}' already contains ${TABLES} table(s)." >&2
    echo "" >&2
    echo "  Loading a dump on top of existing data does not restore anything : it merges." >&2
    echo "  Two options :" >&2
    echo "    - restore into a NEW database : pg-restore.sh ${FILE}" >&2
    echo "    - overwrite deliberately        : FORCE=1 pg-restore.sh ${FILE} ${TARGET_DB}" >&2
    echo "      (FORCE recreates the database EMPTY — all current content is LOST.)" >&2
    echo "" >&2
    exit 1
  fi
  if [[ "${TABLES}" != "0" ]]; then
    echo "[pg-restore] FORCE=1 — database ${TARGET_DB} is recreated EMPTY"
    psql "${ADMIN_URL}" -q -c "DROP DATABASE \"${TARGET_DB}\" WITH (FORCE)"
    psql "${ADMIN_URL}" -q -c "CREATE DATABASE \"${TARGET_DB}\""
  fi
fi

# --- Decrypt / decompress / load -------------------------------------------------------------
load() { psql "${TARGET_URL}" -q -v ON_ERROR_STOP=1; }

if [[ "${FILE}" == *.gpg ]]; then
  : "${BACKUP_ENCRYPT_PASSPHRASE:?BACKUP_ENCRYPT_PASSPHRASE required to read an encrypted backup}"
  echo "[pg-restore] decrypting + loading…"
  export GNUPGHOME="${GNUPGHOME:-/tmp/.gnupg}"
  mkdir -p "${GNUPGHOME}" && chmod 700 "${GNUPGHOME}"
  # Passphrase via fd 3, not argv.
  gpg --batch --yes --quiet --decrypt --pinentry-mode loopback --passphrase-fd 3 \
    "${FILE}" 3<<<"${BACKUP_ENCRYPT_PASSPHRASE}" | gunzip | load
else
  echo "[pg-restore] loading…"
  gunzip -c "${FILE}" | load
fi

COUNT="$(psql "${TARGET_URL}" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")"
echo "[pg-restore] done — ${COUNT} table(s) in ${TARGET_DB}"

echo ""
echo "  ***********************************************************************"
echo "  *** DATABASE RESTORED. ATTACHMENTS ARE NOT."
echo "  ***"
echo "  ***    A record has TWO halves. This one only carries metadata :"
echo "  ***    X-rays and scans live in object storage."
echo "  ***    Next step :  attachments-restore.sh"
if [[ "${IN_PLACE}" == "no" ]]; then
  echo "  ***"
  echo "  ***    Restored into '${TARGET_DB}', NOT the production database."
  echo "  ***    To switch : stop sync-api, then point POSTGRES_DB"
  echo "  ***    at it. Restore order: infra/scripts/README.md § Restore"
fi
echo "  ***********************************************************************"
echo ""
