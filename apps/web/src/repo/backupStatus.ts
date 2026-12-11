import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type BackupSingleton } from '@kenelafia/domain/identity'
import { assessBackupRisk, type BackupRisk } from '@kenelafia/domain/backupRisk'
import { isSyncableEntityKind } from '@kenelafia/api-contract'

/**
 * Backup safety-net database access: reads facts, delegates the risk decision to
 * `domain/backupRisk.ts` (pure and tested).
 */

/** Records the timestamp of this workstation's last successful backup. Idempotent (overwrites). */
export async function recordBackupTaken(db: KenelafiaDB, at: string): Promise<void> {
  const entry: BackupSingleton = { key: SINGLETON.backup, lastBackupAt: at }
  await db.singletons.put(entry)
}

export async function readLastBackupAt(db: KenelafiaDB): Promise<string | undefined> {
  const row = (await db.singletons.get(SINGLETON.backup)) as BackupSingleton | undefined
  return row?.lastBackupAt
}

/**
 * What is protected nowhere: neither on the server nor in a backup.
 *
 * `pending` + `error` = the outbox, exactly what the server has not yet accepted (same
 * definition as `pendingSyncCount`, which drives the header badge — single source of truth).
 */
export async function assessLocalBackupRisk(db: KenelafiaDB, now: string): Promise<BackupRisk> {
  const rows = await db.changeLog.where('syncState').anyOf(['pending', 'error']).toArray()
  const pendingChangeTimes = rows
    .filter((r) => isSyncableEntityKind(r.entityType))
    .map((r) => r.wallClock)
  const lastBackupAt = await readLastBackupAt(db)
  return assessBackupRisk({ pendingChangeTimes, lastBackupAt, now })
}
