# Infrastructure scripts — backup and restore

> **Operations** scripts. Not application code. They are baked into the images of the services
> that run them (`infra/backup/Dockerfile`, and `infra/postgres/Dockerfile` for the PITR restore)
> and scheduled by [`docker-compose.yml`](../../docker-compose.yml) through
> [`infra/backup/entrypoint.sh`](../backup/entrypoint.sh).

## ⚠ One backup = BOTH halves of a record

A patient record lives in **two places**: the PostgreSQL database (data) and the RustFS object
store (attachments — X-rays, scans). **Neither half alone is a backup**:

- restoring the database **alone** brings back attachment metadata **with no files** → a
  consultation pointing to an X-ray that no longer exists;
- restoring the files **alone** brings back nothing consultable.

Each half runs on its own clock: the server archives every WAL segment continuously,
the sidecar takes the database base backups and mirrors the attachments.

## The scheduled path

`entrypoint.sh` (the `backup` service, no argument) creates the pgBackRest stanza, then runs
busybox `crond` with three lines — and only these three:

| Schedule (env, default) | Script | What it writes |
|---|---|---|
| `BACKUP_DB_FULL_CRON` (`0 1 * * 0`) | `pgbackrest-backup.sh full` | full base backup + `expire` → `pgbackrest_repo`; `/status/last-db-backup.json` |
| `BACKUP_DB_DIFF_CRON` (`0 1 * * 1-6`) | `pgbackrest-backup.sh diff` | differential base backup + `expire` → `pgbackrest_repo` |
| `BACKUP_FILES_CRON` (`*/15 * * * *`) | `backup-files.sh` | attachment mirror + erasure-ledger snapshot → `backups`; `/status/last-backup.json` |

`last-backup.json` is the heartbeat the "System status" screen and `/metrics` read: it is
refreshed only after the mirror AND the ledger snapshot are on disk AND the database is
restorable (archiving healthy, one base backup present). Otherwise it goes stale on purpose and
the staleness alarm fires.

## Contents

| File | Runs in | Scheduled? | Role |
|---|---|---|---|
| `pgbackrest-backup.sh` | backup | yes | Database base backup (`full`/`diff`/`incr`) then tiered retention (`expire`) |
| `backup-files.sh` | backup | yes | Attachments half: `attachments-backup.sh`, the Art. 17 ledger snapshot, then the heartbeat. Refuses a cycle when the ledger is not mounted |
| `attachments-backup.sh` | backup | via `backup-files.sh` | Encrypted incremental mirror of the object store through its S3 API (`rclone sync --backup-dir`) |
| `backup-all.sh` | backup | no — `once` | Both halves now, in order (database FIRST): `docker compose … run --rm backup once` |
| `lib/actions.sh` | backup | sourced | Decision/effect wrapper: `DRY_RUN=1` prints the plan the `*.golden.txt` files pin (`backup-all.test.mjs`) |
| `pgbackrest-restore.sh` | postgres (and backup) | no | Physical restore of the cluster, to the latest point or a timestamp (PITR). Refuses a running server |
| `attachments-restore.sh` | backup | no | Puts the mirror back into the object store (`copy`, never `sync`: a restore only adds) |
| `pg-backup.sh` | backup | no | Manual LOGICAL dump, gzip + gpg (`/backups/kenelafia-*.sql.gz.gpg`). For what a physical backup cannot do: cross a PostgreSQL major version, or export. Not part of the off-site contract |
| `pg-restore.sh` | backup | no | Loads such a dump. Without a target: into a **new** database, never onto the live one |

## Why the order is database FIRST

The two halves cannot be captured at the same instant: what is written between them will be in
one and not the other. So we choose **which**, and the two choices are not equal:

- **database then files** → a write between gives an orphan file nobody references: invisible, not
  serious;
- **files then database** → a write between gives a consultation pointing to a **missing** X-ray.
  That is exactly the failure this sidecar exists to prevent.

Under continuous archiving the database is always AHEAD of the mirror, so a coordinated restore
picks its point-in-time target from the mirror (below).

## Two verified points that explain the rest

- **The mirror goes through the S3 API, never a copy of volume `rustfs_data`**: RustFS's on-disk
  format may change between versions, and a raw copy would silently become unrestorable. Via
  the API, only **our** passphrase is needed to read it again.
- **`BACKUP_ENCRYPT_PASSPHRASE` is mandatory** and encrypts all of it: the pgBackRest repository
  (aes-256-cbc), the attachment mirror (rclone crypt) and the logical dumps (gpg). Lost, **every
  backup is unrecoverable**: keep it off the server.

## The off-site contract

A backup that lives only on the server does not survive the server. The volumes that make a
record restorable are named once, in `docker-compose.yml` under `x-off-site-volumes`:
`pgbackrest_repo` (the database half) and `backups` (the attachment half, with the erasure-ledger
snapshot). Copying them off the host is the operator's job; this sidecar has no
outbound network. On a host, the docker volume names are printed by:

```bash
docker compose -f docker-compose.yml --env-file .env.prod config --format json \
  | jq -r '."x-off-site-volumes"[] as $v | .volumes[$v].name'
```

`infra/scripts/backup-contract.test.mjs` derives that list from what the sidecar writes and fails
when a volume is missing from it. Two secrets travel beside those copies, never inside them:
`BACKUP_ENCRYPT_PASSPHRASE` (reads both halves) and `SYNC_PAYLOAD_SECRET` with every generation
still listed in `SYNC_PAYLOAD_SECRET_PREVIOUS` (reads the sealed rows of the restored database).

## Restore

When, on which host and from which copy is the operator's procedure. The ORDER, and the
command of each step, is the product's, and each step's script ships in the image of the service
that runs it (`infra/scripts/pg-pitr.test.mjs` fails when a documented entrypoint is missing from
its image). `<project>` is the compose project (`kenelafia` on a host; the volumes of the off-site
contract are already back in place). `docker compose …` stands for the deployment's own
`-f docker-compose.yml --env-file .env.prod`.

```bash
# 0. Nothing may write while the record is put back.
docker compose … stop sync-api backup postgres

# 1. Database — physical restore, to a point at or BEFORE the attachment mirror's recovery point:
#    `completedAt` in /status/last-backup.json on the same host, or the RECOVERY POINT that
#    attachments-restore.sh prints. A database restored past it references X-rays the mirror lacks.
docker compose … run --rm --user 70:70 -v <project>_pgdata:/var/lib/postgresql \
  --entrypoint /usr/local/bin/pgbackrest-restore.sh postgres "2026-07-29 14:30:00+00"
docker compose … up -d postgres          # replays WAL to the target, then promotes

# 2. Attachments — restore only ADDS (copy, never sync).
docker compose … run --rm --entrypoint /usr/local/bin/attachments-restore.sh backup

# 3. Erasure ledger — ONLY on a new host, where the erasure_ledger volume came back empty: put the
#    snapshot back into it. It refuses to overwrite a ledger that survived (that one is newer).
docker compose … run --rm --no-deps -v <project>_backups:/backups:ro --entrypoint sh sync-api -c \
  'test ! -s /var/lib/kenelafia/erasure-ledger/ledger.jsonl && cp -R /backups/erasure-ledger/. /var/lib/kenelafia/erasure-ledger/'

# 4. Art. 17 — re-apply the ledger AFTER the attachments (it deletes erased subjects' objects,
#    which step 2 just brought back) and BEFORE anyone uses the record. Exit 0 only.
docker compose … run --rm --entrypoint node sync-api dist/sites/erasureLedgerReapplyCli.js

# 5. Back in service.
docker compose … up -d
```

After step 5 a workstation whose work the backup lacks stops its sync and says the server went back
in time, even when colleagues have synced since (ADR 0020). On each one, a person who may administer
sync presses the banner's button that sends the workstation's data to the restored server: the
workstation sends back every change it still holds — the server ignores those it already has — and
pulls everything again. The other workstations carry on and receive what is sent back. Do not wipe
a workstation after a restore: it may hold the only copy of what the backup lacks. A workstation keeps an accepted change for
`CHANGELOG_ACK_RETENTION_DAYS` (`apps/web/src/sync/constants.ts`), so a change the server accepted
longer ago than that before the restore point is lost with the backup.

Logical dumps (`pg-backup.sh`) are restored with `pg-restore.sh` into a new database:

```bash
docker compose … run --rm --entrypoint /usr/local/bin/pg-restore.sh backup --list
```

> A backup never restored is not a backup: restore is exercised, not assumed.
> `scripts/restore-drill.sh` runs steps 0 to 5 above on the built images in
> the `restore-drill` job of `images.yml`, and fails if a row, an attachment or the ledger re-apply
> does not come back. A workstation is in it: a change it pushed after the last archived WAL
> segment is lost with the host, and the drill fails unless the workstation's next cycle stops on
> the rollback and sending back puts that change on the restored server.
