#!/usr/bin/env bash
# Restore encrypted mirror → object store. Uses copy not sync (never delete live objects).
# Run after DB PITR; re-apply Art. 17 erasure ledger after objects are back.
#
# Usage: attachments-restore.sh [/path/to/backups]
set -euo pipefail

BACKUP_ROOT="${1:-/backups}"
VAULT_DIR="${BACKUP_ROOT}/attachments"

: "${S3_ENDPOINT:?S3_ENDPOINT required}"
: "${S3_BUCKET:?S3_BUCKET required}"
: "${S3_ACCESS_KEY:?S3_ACCESS_KEY required}"
: "${S3_SECRET_KEY:?S3_SECRET_KEY required}"
: "${BACKUP_ENCRYPT_PASSPHRASE:?BACKUP_ENCRYPT_PASSPHRASE required — it is the only key to the mirror}"

[[ -d "${VAULT_DIR}" ]] || { echo "[attachments-restore] no mirror at ${VAULT_DIR}" >&2; exit 1; }

export RCLONE_CONFIG_SRC_TYPE=s3
export RCLONE_CONFIG_SRC_PROVIDER=Other
export RCLONE_CONFIG_SRC_ENDPOINT="${S3_ENDPOINT}"
export RCLONE_CONFIG_SRC_ACCESS_KEY_ID="${S3_ACCESS_KEY}"
export RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="${S3_SECRET_KEY}"
export RCLONE_CONFIG_SRC_REGION="${S3_REGION:-us-east-1}"
export RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true

export RCLONE_CONFIG_VAULT_TYPE=crypt
export RCLONE_CONFIG_VAULT_REMOTE="${VAULT_DIR}"
# SC2155: assign then export so obscure failure is not masked by export's exit status.
RCLONE_CONFIG_VAULT_PASSWORD="$(rclone obscure "${BACKUP_ENCRYPT_PASSPHRASE}")"
export RCLONE_CONFIG_VAULT_PASSWORD

MIRROR_MTIME="$(rclone lsl VAULT:current 2>/dev/null | sort -k2,3 | tail -1 | awk '{print $2" "$3}' || true)"
if [[ -n "${MIRROR_MTIME}" ]]; then
  echo "[attachments-restore] RECOVERY POINT : newest object dated ${MIRROR_MTIME} UTC"
else
  echo "[attachments-restore] RECOVERY POINT : UNKNOWN (mirror unreadable or empty) — verify before restoring"
fi

echo "[attachments-restore] restoring ${VAULT_DIR}/current -> ${S3_BUCKET}"
rclone copy VAULT:current "SRC:${S3_BUCKET}" --transfers 4 --stats-one-line --stats 30s

echo "[attachments-restore] done — $(rclone size "SRC:${S3_BUCKET}" 2>/dev/null | tr '\n' ' ')"
echo "[attachments-restore] objects land re-encrypted at rest: the bucket's default encryption"
echo "                      applies to writes, whatever the client sends (see storage/s3.ts)."
