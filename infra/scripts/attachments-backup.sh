#!/usr/bin/env bash
# Incremental encrypted mirror of object store via S3 API (not rustfs_data volume — format/version risk).
# sync --backup-dir: legal erasures archived then pruned; plain sync would drop deleted objects immediately.
# Same BACKUP_ENCRYPT_PASSPHRASE as pgBackRest. Passphrase via env/rclone obscure, not argv (ps visibility).
#
# Usage: attachments-backup.sh [/path/to/backups]
set -euo pipefail

BACKUP_ROOT="${1:-./backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

: "${S3_ENDPOINT:?S3_ENDPOINT required}"
: "${S3_BUCKET:?S3_BUCKET required}"
: "${S3_ACCESS_KEY:?S3_ACCESS_KEY required}"
: "${S3_SECRET_KEY:?S3_SECRET_KEY required}"
: "${BACKUP_ENCRYPT_PASSPHRASE:?BACKUP_ENCRYPT_PASSPHRASE required — refusing to write attachments unencrypted}"

VAULT_DIR="${BACKUP_ROOT}/attachments"
mkdir -p "${VAULT_DIR}"

export RCLONE_CONFIG_SRC_TYPE=s3
export RCLONE_CONFIG_SRC_PROVIDER=Other
export RCLONE_CONFIG_SRC_ENDPOINT="${S3_ENDPOINT}"
export RCLONE_CONFIG_SRC_ACCESS_KEY_ID="${S3_ACCESS_KEY}"
export RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="${S3_SECRET_KEY}"
export RCLONE_CONFIG_SRC_REGION="${S3_REGION:-us-east-1}"
export RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true

OBSCURED="$(printf '%s' "${BACKUP_ENCRYPT_PASSPHRASE}" | rclone obscure -)"
export RCLONE_CONFIG_VAULT_TYPE=crypt
export RCLONE_CONFIG_VAULT_REMOTE="${VAULT_DIR}"
export RCLONE_CONFIG_VAULT_PASSWORD="${OBSCURED}"

echo "[attachments-backup] mirroring ${S3_BUCKET} -> ${VAULT_DIR}/current (encrypted)"
rclone sync "SRC:${S3_BUCKET}" VAULT:current \
  --backup-dir "VAULT:archive/${STAMP}" \
  --transfers 4 \
  --stats-one-line \
  --stats 30s

COUNT="$(rclone size VAULT:current --json 2>/dev/null | sed 's/.*"count":\([0-9]*\).*/\1/' || echo '?')"
echo "[attachments-backup] done — ${COUNT} object(s) mirrored ($(du -sh "${VAULT_DIR}" | cut -f1))"

if [[ -n "${BACKUP_RETENTION_DAYS:-}" ]]; then
  echo "[attachments-backup] pruning archived objects older than ${BACKUP_RETENTION_DAYS} days"
  # Prune archive only via rclone (encrypted dir names); never age-prune current/.
  rclone delete VAULT:archive --min-age "${BACKUP_RETENTION_DAYS}d" 2>/dev/null || true
  rclone rmdirs VAULT:archive --leave-root 2>/dev/null || true
fi
