#!/usr/bin/env bash
# Manual coordinated backup: database first, then attachments (wrong order → row without file on restore).
# DRY_RUN=1 logs decision sequence (backup-all.golden.txt).
#
# Usage: backup-all.sh [/path/to/backups]
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/lib/actions.sh"

BACKUP_DIR="${1:-/backups}"

echo "[backup] === 1/2 database (pgBackRest full base backup + WAL) ==="
run_action /usr/local/bin/pgbackrest-backup.sh full

echo "[backup] === 2/2 attachments (+ heartbeat) ==="
run_action /usr/local/bin/backup-files.sh "$BACKUP_DIR"

echo "[backup] complete — database + attachments"
