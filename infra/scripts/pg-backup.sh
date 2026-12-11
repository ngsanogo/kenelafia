#!/usr/bin/env bash
# Logical pg_dump + gpg — manual major-version migrate/export, not scheduled backup.
# Atomic .part rename; retention only after success. Passphrase via fd 3, not argv.
#
# Usage: pg-backup.sh [/path/to/backups]
set -euo pipefail

BACKUP_DIR="${1:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="${BACKUP_DIR}/kenelafia-${TIMESTAMP}.sql.gz"

mkdir -p "${BACKUP_DIR}"

: "${DATABASE_URL:?DATABASE_URL required}"
: "${BACKUP_ENCRYPT_PASSPHRASE:?BACKUP_ENCRYPT_PASSPHRASE required — refusing to write a plaintext dump of health data}"

echo "[pg-backup] writing ${FILE}"
pg_dump "${DATABASE_URL}" --no-owner --format=plain | gzip -9 > "${FILE}.part"

ENCRYPTED="${FILE}.gpg"
echo "[pg-backup] encrypting -> ${ENCRYPTED}"
export GNUPGHOME="${GNUPGHOME:-/tmp/.gnupg}"
mkdir -p "${GNUPGHOME}" && chmod 700 "${GNUPGHOME}"
gpg --batch --yes --symmetric --cipher-algo AES256 \
  --pinentry-mode loopback --passphrase-fd 3 \
  -o "${ENCRYPTED}.part" "${FILE}.part" 3<<<"${BACKUP_ENCRYPT_PASSPHRASE}"
rm -f "${FILE}.part"
mv "${ENCRYPTED}.part" "${ENCRYPTED}"
FILE="${ENCRYPTED}"

echo "[pg-backup] done ($(du -h "${FILE}" | cut -f1))"

if [[ -n "${BACKUP_RETENTION_DAYS:-}" ]]; then
  echo "[pg-backup] pruning backups older than ${BACKUP_RETENTION_DAYS} days"
  find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'kenelafia-*' \
    -mtime "+${BACKUP_RETENTION_DAYS}" -delete
fi
