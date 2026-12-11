import type { ReadGuard, ReadScope } from '@/auth/readGuard'
import type { EntityTableName, KenelafiaDB } from '@/repo/db/schema'
import { ENTITY_TABLE } from '@/repo/db/schema'
import type { ChangeLogEntry } from '@kenelafia/domain/changelog'
import type { ReadableIdCounter, Singleton } from '@kenelafia/domain/identity'
import { SINGLETON } from '@kenelafia/domain/identity'
import { SCHEMA_VERSION } from '@kenelafia/domain/syncMeta'
import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import { canonicalJson, sha256Hex } from '@/core/keyvault'
import { decryptContainer, encryptContainer, type EncryptedContainer } from './crypto'

/**
 * Encrypted backup / restore — the ONLY safety net against loss/theft/failure of the
 * device. Exports a complete snapshot (tombstones included — audit), encrypted with AES-GCM,
 * with a SHA-256 digest VERIFIED before any merge.
 * Restore merges per-entity LWW on the HLC authority (monotonic): safe on an empty database AND
 * on an existing one; never destroys a more recent write nor the local device identity.
 *
 * Coverage is derived from `ENTITY_TABLE`, never listed by hand, so a new entity is backed up
 * BY DEFAULT; excluding it requires a justified line below, and `backup.coverage.test.ts` fails
 * if the two diverge.
 */

/**
 * Entity tables deliberately OUTSIDE the local backup, with their reason.
 * Any entity absent from this table is backed up — that is what the guarantee means.
 */
const BACKUP_EXCLUDED_ENTITY_TABLES: Partial<Record<EntityTableName, string>> = {
  debugRecords: 'local diagnostic probe: no clinical, legal or accounting value',
}

/** Coverage SSOT: every entity table, minus the justified exclusions. */
/**
 * Tables restored FIRST: the records before whatever references them.
 *
 * Dexie enforces no referential integrity, so the order is not a technical constraint — it is a
 * DEGRADATION constraint. An interrupted restore (tab closed, power cut) must leave patients
 * without their clinical data, never orphaned allergies and appointments.
 * Bare alphabetical sorting started with `allergies`.
 */
const RESTORE_FIRST: readonly EntityTableName[] = ['patients', 'users', 'encounters']

export const BACKED_UP_ENTITY_TABLES: readonly EntityTableName[] = Object.values(ENTITY_TABLE)
  // `Object.hasOwn`, never `in`: `in` walks the prototype chain, so a table named `constructor` or
  // `toString` would have been excluded silently — with no justified line, and without the coverage
  // test seeing it, since it derives the same expression.
  .filter((table) => !Object.hasOwn(BACKUP_EXCLUDED_ENTITY_TABLES, table))
  .sort((a, b) => {
    const rank = (t: EntityTableName) => {
      const i = RESTORE_FIRST.indexOf(t)
      return i === -1 ? RESTORE_FIRST.length : i
    }
    return rank(a) - rank(b) || a.localeCompare(b)
  })

/**
 * Flat snapshot: one key per entity table (`patients`, `invoices`, …) plus the bookkeeping.
 * The flat shape stays stable across versions: a backup written by an earlier release must stay
 * readable — a backup you can no longer read back is not a backup.
 *
 * ⚠️ Does NOT cover `attachmentBlobs` (attachment bytes — bulk, travel over S3)
 * nor `accessLog` (the read journal: it does not extend `SyncMeta`, so the LWW merge of
 * `restoreBackup` does not apply to it). Neither of those two is an entity and neither appears in
 * `ENTITY_TABLE`; handling them requires a separate mechanism.
 */
export type BackupPayload = Partial<Record<EntityTableName, SyncMeta[]>> & {
  changeLog: ChangeLogEntry[]
  singletons: Singleton[]
  readableIdCounters: ReadableIdCounter[]
}

export interface BackupBundle {
  format: 'kenelafia-backup'
  v: 1
  schemaVersion: number
  exportedAt: string
  deviceId: string
  digest: string // SHA-256 of canonicalJson(payload)
  counts: Record<string, number>
  payload: BackupPayload
}

/**
 * Reads every backed-up table (tombstones included) into a snapshot.
 * Iterates over `BACKED_UP_ENTITY_TABLES`: no table is named here, so none can be forgotten when
 * adding an entity.
 *
 * ⚠️ KNOWN LIMIT, stated rather than papered over: everything is loaded into memory in one block,
 * then serialized to canonical JSON then encrypted, i.e. several simultaneous copies of the same
 * data set. On an entry-level tablet
 * with several years of activity, the export can fail by memory exhaustion precisely when it is
 * most needed. The remedy is a streaming export (table by table, incremental digest), which changes
 * the container FORMAT: that is a decision, not an adjustment, and it is not taken here.
 */
export async function collectBackup(db: KenelafiaDB): Promise<BackupPayload> {
  const entityRows = await Promise.all(
    BACKED_UP_ENTITY_TABLES.map(async (table) => [
      table,
      (await db.table(table).toArray()) as SyncMeta[],
    ]),
  )
  const [changeLog, singletons, readableIdCounters] = await Promise.all([
    db.changeLog.toArray(),
    db.singletons.toArray(),
    db.readableIdCounters.toArray(),
  ])
  return {
    ...Object.fromEntries(entityRows),
    changeLog,
    singletons,
    readableIdCounters,
  } as BackupPayload
}

/**
 * Backup elevation — equivalent of a `SECURITY DEFINER`.
 *
 * A backup reads the ENTIRE database by nature: patients, clinical, accounts. The three permissions
 * below are exactly those `collectBackup` consumes, no more, no less.
 *
 * The right to ENTER here is `data:export` — verified by the caller, and reachable IN EMERGENCY via
 * justified, traced break-glass (`assertBreakGlassEligible`, `recordBreakGlass`). Without this
 * elevation, break-glass would be a lie: the button would unlock and the first clinical read would
 * fail for the role emergency is supposed to open the door for.
 */
export const BACKUP_READ_SCOPE = {
  kind: 'system',
  reason: 'encrypted backup: read entire database to seal into a file',
  // ENUMERATED, never a blank cheque: these are exactly the read permissions of the
  // tables in `BACKED_UP_ENTITY_TABLES`, no more and no less.
  // `backup.coverage.test.ts` fails if a backed-up entity requires a permission missing from here.
  permits: ['patient:read', 'clinical:read', 'billing:read', 'pharmacy:write', 'admin:users'],
} as const satisfies Extract<ReadScope, { kind: 'system' }>

/** Builds the bundle (with digest), encrypts it, and returns the recovery key to display once. */
export async function exportBackup(
  db: KenelafiaDB,
  deviceId: string,
  passphrase: string,
  at: string,
  readGuard?: ReadGuard,
): Promise<{ container: EncryptedContainer; bundle: BackupBundle; recoveryKey: string }> {
  const payload = readGuard
    ? await readGuard.runAsSystem(BACKUP_READ_SCOPE, () => collectBackup(db))
    : await collectBackup(db)
  const digest = await sha256Hex(canonicalJson(payload))
  const bundle: BackupBundle = {
    format: 'kenelafia-backup',
    v: 1,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: at,
    deviceId,
    digest,
    counts: countsOf(payload),
    payload,
  }
  const { container, recoveryKey } = await encryptContainer(bundle, passphrase)
  return { container, bundle, recoveryKey }
}

export interface ImportedBackup {
  bundle: BackupBundle
  digestOk: boolean // recomputed digest == announced digest (content integrity)
}

/** Decrypts + VERIFIES the digest. `digestOk=false` signals inconsistent content (must not be merged). */
export async function importBackup(
  container: EncryptedContainer,
  passphrase: string,
): Promise<ImportedBackup> {
  const bundle = await decryptContainer<BackupBundle>(container, passphrase)
  if (bundle.format !== 'kenelafia-backup') throw new Error('Unrecognized backup.')
  const digest = await sha256Hex(canonicalJson(bundle.payload))
  return { bundle, digestOk: digest === bundle.digest }
}

export interface RestoreStats {
  applied: number
  skipped: number
}

/** Compares two serialized HLCs ("millis:counter:node") — lexicographic ordering suffices (fixed widths). */
function hlcNewer(incoming: string, existing: string): boolean {
  return incoming > existing
}

/**
 * Restores/merges a bundle into the database: per-entity LWW on the HLC authority. Preserves the local
 * DEVICE identity (never replaces its device singleton) and ADVANCES the HLC to the maximum observed
 * to stay monotonic. VERIFIES integrity itself (recomputed digest) and schema compatibility
 * BEFORE any merge: the defense sits at the data entry point, never delegated to the UI.
 */
export async function restoreBackup(db: KenelafiaDB, bundle: BackupBundle): Promise<RestoreStats> {
  // Integrity guardrail: never merge corrupted content or content from a more recent schema,
  // even if the caller forgot to check `digestOk` (BackupPanel does, the tests do not).
  if (bundle.format !== 'kenelafia-backup') throw new Error('Unrecognized backup.')
  const digest = await sha256Hex(canonicalJson(bundle.payload))
  if (digest !== bundle.digest) {
    throw new Error('Invalid digest: backup corrupted, restore refused.')
  }
  if (bundle.schemaVersion > SCHEMA_VERSION) {
    throw new Error(
      `Backup created by a newer application version (schema ${bundle.schemaVersion} > ${SCHEMA_VERSION}). Update the application before restoring.`,
    )
  }
  const stats: RestoreStats = { applied: 0, skipped: 0 }
  const p = bundle.payload

  const mergeTable = async <T extends SyncMeta>(name: string, rows: T[]) => {
    const table = db.table(name)
    await db.transaction('rw', table, async () => {
      for (const row of rows) {
        const existing = (await table.get(row.id)) as T | undefined
        if (!existing || hlcNewer(row.updatedAtHlc, existing.updatedAtHlc)) {
          await table.put(row)
          stats.applied++
        } else {
          stats.skipped++
        }
      }
    })
  }

  // `?? []`: a backup written by an earlier version does not carry the tables added since. It stays
  // restorable — the missing tables are simply empty.
  for (const table of BACKED_UP_ENTITY_TABLES) {
    await mergeTable(table, p[table] ?? [])
  }

  // changeLog: idempotent append by changeId (local cursor ++seq reassigned).
  await db.transaction('rw', db.changeLog, async () => {
    for (const entry of p.changeLog) {
      const dup = await db.changeLog.where('changeId').equals(entry.changeId).count()
      if (dup === 0) {
        const { seq: _seq, ...rest } = entry
        await db.changeLog.add(rest)
        stats.applied++
      } else {
        stats.skipped++
      }
    }
  })

  // Singletons: restore the SITE and the counters, preserve the LOCAL device, bump the HLC.
  await db.transaction('rw', [db.singletons, db.readableIdCounters], async () => {
    for (const s of p.singletons) {
      if (s.key === SINGLETON.device) continue // never overwrite the local device identity
      if (s.key === SINGLETON.hlc) continue // handled below (max)
      await db.singletons.put(s)
    }
    for (const c of p.readableIdCounters) {
      const existing = await db.readableIdCounters.get(c.key)
      if (!existing || c.next > existing.next) await db.readableIdCounters.put(c)
    }
    await advanceHlcToMax(db, p)
  })

  return stats
}

/** Advances the persisted HLC to the maximum observed (entities + imported singleton) → monotonicity preserved. */
async function advanceHlcToMax(db: KenelafiaDB, p: BackupPayload): Promise<void> {
  let maxMillis = 0
  let maxCounter = 0
  const consider = (hlc: string) => {
    const [ms, ctr] = hlc.split(':')
    const m = Number(ms)
    const c = Number(ctr)
    if (m > maxMillis || (m === maxMillis && c > maxCounter)) {
      maxMillis = m
      maxCounter = c
    }
  }
  for (const table of BACKED_UP_ENTITY_TABLES) {
    for (const r of p[table] ?? []) consider(r.updatedAtHlc)
  }
  const incomingHlc = p.singletons.find((s) => s.key === SINGLETON.hlc)
  if (incomingHlc && 'state' in incomingHlc)
    consider(`${incomingHlc.state.lastMillis}:${incomingHlc.state.counter}`)

  const current = await db.singletons.get(SINGLETON.hlc)
  const curState = current && 'state' in current ? current.state : { lastMillis: 0, counter: 0 }
  if (
    maxMillis > curState.lastMillis ||
    (maxMillis === curState.lastMillis && maxCounter > curState.counter)
  ) {
    await db.singletons.put({
      key: SINGLETON.hlc,
      state: { lastMillis: maxMillis, counter: maxCounter },
    })
  }
}

/**
 * Counts EVERY backed-up table. The count is what the user reads to convince themselves their
 * backup is complete; an incomplete count would hide a coverage gap from both the screen and the
 * file.
 */
function countsOf(p: BackupPayload): Record<string, number> {
  const counts: Record<string, number> = { changeLog: p.changeLog.length }
  for (const table of BACKED_UP_ENTITY_TABLES) counts[table] = (p[table] ?? []).length
  return counts
}
