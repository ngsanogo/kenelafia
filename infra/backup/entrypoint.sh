#!/bin/sh
# Default: stanza-create (idempotent), schedule DB + attachment crons, foreground crond.
# `once`: backup-all.sh and exit. Runs as postgres so pgBackRest repo has one owner.
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
STANZA="${PGBACKREST_STANZA:-kenelafia}"

if [ "${1:-}" = "once" ]; then
  exec /usr/local/bin/backup-all.sh "$BACKUP_DIR"
fi

# stanza-create needs socket; failure is logged but non-fatal (WAL retained until archiving works).
i=0
while [ "$i" -lt 30 ]; do
  if pg_isready -h /var/run/postgresql -q; then break; fi
  i=$((i + 1))
  sleep 1
done
echo "[backup] pgbackrest stanza-create (idempotent) for stanza '${STANZA}'"
if pgbackrest --stanza="${STANZA}" stanza-create; then
  pgbackrest --stanza="${STANZA}" check ||
    echo "[backup] ⚠ pgbackrest check failed — WAL archiving not healthy yet (will retry on schedule)" >&2
else
  echo "[backup] ⚠ stanza-create failed — scheduling anyway; verify the postgres socket + repo volume" >&2
fi

# read_only rootfs: crontab under /tmp; file name must match crond user (postgres).
CRON_DIR=/tmp/crontabs
CRON_USER="$(id -un)"
mkdir -p "$CRON_DIR"
{
  echo "${BACKUP_DB_FULL_CRON:-0 1 * * 0} /usr/local/bin/pgbackrest-backup.sh full"
  echo "${BACKUP_DB_DIFF_CRON:-0 1 * * 1-6} /usr/local/bin/pgbackrest-backup.sh diff"
  echo "${BACKUP_FILES_CRON:-*/15 * * * *} /usr/local/bin/backup-files.sh $BACKUP_DIR"
} >"$CRON_DIR/$CRON_USER"
echo "[backup] scheduled (crontab '$CRON_USER'):"
sed 's/^/[backup]   /' "$CRON_DIR/$CRON_USER"
exec crond -f -l 8 -c "$CRON_DIR"
