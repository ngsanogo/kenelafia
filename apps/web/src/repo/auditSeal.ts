/**
 * Sealing of audit stores at rest: changeLog patches and accessLog labels.
 * SSOT for crypto boundaries on append-only local journals.
 */

import type { ChangeLogEntry } from '@kenelafia/domain/changelog'
import type { AccessLogEntry } from '@kenelafia/domain/entities'
import { openRecord, sealRecord, type SealedBlob } from '@/core/keyvault'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'
import { reportEvent } from '@/core/observability'

const CHANGE_LOG_KIND = 'ChangeLog'
const ACCESS_LOG_KIND = 'AccessLog'

export interface AccessLogSensitive {
  userName?: string
  targetLabel?: string
  reason?: string
}

function hasAccessSensitive(fields: AccessLogSensitive): boolean {
  return fields.userName != null || fields.targetLabel != null || fields.reason != null
}

/** Seal a changeLog patch under the session DEK (AAD `ChangeLog:{changeId}`). */
export async function sealChangeLogPatch(
  dek: CryptoKey,
  changeId: string,
  patch: Record<string, unknown>,
): Promise<SealedBlob> {
  return sealRecord(dek, CHANGE_LOG_KIND, changeId, patch)
}

/** Open a stored changeLog patch (cleartext until its post-commit seal, then `encPatch`). */
export async function openChangeLogPatch(
  dek: CryptoKey | undefined,
  entry: ChangeLogEntry,
): Promise<Record<string, unknown>> {
  if (entry.patch != null) return entry.patch
  if (entry.encPatch == null) return {}
  if (!dek) throw new SealedRecordLockedError(CHANGE_LOG_KIND, entry.changeId)
  return openRecord<Record<string, unknown>>(dek, CHANGE_LOG_KIND, entry.changeId, entry.encPatch)
}

/**
 * The whole patch of a creation. Until its background seal lands, the journal holds only what may
 * lie on the disk: clear keys, metadata and the record's envelope. The protected fields come from
 * that envelope; what the patch already holds wins. Any other patch is returned unchanged, and so
 * is one whose envelope cannot be opened.
 */
export async function fillCreatePatch(
  dek: CryptoKey,
  change: Pick<ChangeLogEntry, 'entityType' | 'entityId' | 'op'>,
  patch: Record<string, unknown>,
  envelope: unknown = patch.enc,
): Promise<Record<string, unknown>> {
  if (!needsCreateFill(change, patch)) return patch
  try {
    const fields = await openRecord<Record<string, unknown>>(
      dek,
      change.entityType,
      change.entityId,
      envelope as SealedBlob,
    )
    return { ...fields, ...patch }
  } catch {
    // Damaged, or sealed under another key: the envelope is all there is. It is kept as it is.
    return patch
  }
}

/** Does this patch hold the disk-safe shape of a creation, rather than its fields? */
export function needsCreateFill(
  change: Pick<ChangeLogEntry, 'op'>,
  patch: Record<string, unknown>,
): boolean {
  return change.op === 'create' && patch.enc != null && typeof patch.enc === 'object'
}

/**
 * In-flight seals, per database.
 *
 * A changeLog patch is written in cleartext inside the write transaction and sealed just after —
 * WebCrypto is async and cannot run inside a Dexie `rw` transaction. A fire-and-forget seal with
 * its rejection swallowed fails open (a cleartext patch stays on disk, silently) and cannot be
 * observed, so a check for "no cleartext patch left" can race seals still in flight.
 *
 * Tracking the promises makes the operation awaitable and its failures countable. It does not
 * remove the exposure window itself — a power cut between the commit and the seal still leaves a
 * cleartext patch until `resealJournals` sweeps it at the next sign-in — but the window is now
 * provable instead of invisible.
 */
interface SealTracker {
  pending: Set<Promise<void>>
  failures: number
  lastError?: unknown
}

const trackers = new WeakMap<object, SealTracker>()

function trackerFor(db: object): SealTracker {
  let t = trackers.get(db)
  if (!t) {
    t = { pending: new Set(), failures: 0 }
    trackers.set(db, t)
  }
  return t
}

/**
 * Register a seal started outside the transaction. The rejection is recorded, never discarded —
 * `awaitPendingChangeLogSeals` reports it.
 */
export function trackChangeLogSeal(db: object, promise: Promise<void>): void {
  const t = trackerFor(db)
  const tracked = promise
    .catch((err: unknown) => {
      t.failures++
      t.lastError = err
      // Counting is not reporting: the counter lives in a WeakMap keyed by the database object,
      // read only by the durability bench's throwaway self-test database — never by a caregiver's
      // real workstation. `reportEvent` is what reaches the real database (`installTelemetry` at
      // boot) and the operator's "system state" screen.
      //
      // Emitted here, not at the call site, so no future caller can track a seal and forget to
      // report it: one place tracks, one place reports, and they are the same place.
      reportEvent('audit.seal_failed', { errorName: err instanceof Error ? err.name : 'Other' })
    })
    .finally(() => t.pending.delete(tracked))
  t.pending.add(tracked)
}

/**
 * Wait for every seal started on this database, then report how many failed.
 *
 * Loops rather than awaiting once: a seal can be started by another write while we are waiting, and
 * returning with that one still in flight would recreate the race this exists to close.
 */
export async function awaitPendingChangeLogSeals(
  db: object,
): Promise<{ failures: number; lastError?: unknown }> {
  const t = trackerFor(db)
  while (t.pending.size > 0) await Promise.all([...t.pending])
  return { failures: t.failures, lastError: t.lastError }
}

/** Persist sealed patch and drop cleartext from a changeLog row. */
export async function persistSealedChangeLogPatch(
  db: { changeLog: { update: (seq: number, patch: Partial<ChangeLogEntry>) => Promise<number> } },
  seq: number,
  changeId: string,
  patch: Record<string, unknown>,
  dek: CryptoKey,
): Promise<void> {
  const encPatch = await sealChangeLogPatch(dek, changeId, patch)
  await db.changeLog.update(seq, { encPatch, patch: undefined })
}

export async function sealAccessLogSensitive(
  dek: CryptoKey,
  id: string,
  fields: AccessLogSensitive,
): Promise<SealedBlob> {
  return sealRecord(dek, ACCESS_LOG_KIND, id, fields)
}

/** Hydrate one accessLog row (opens `enc` when present). */
export async function hydrateAccessLogEntry(
  dek: CryptoKey | undefined,
  row: AccessLogEntry,
): Promise<AccessLogEntry> {
  if (row.enc == null) return row
  if (!dek) {
    return {
      ...row,
      userName: undefined,
      targetLabel: undefined,
      reason: undefined,
    }
  }
  const opened = await openRecord<AccessLogSensitive>(dek, ACCESS_LOG_KIND, row.id, row.enc)
  return {
    ...row,
    userName: opened.userName ?? row.userName,
    targetLabel: opened.targetLabel ?? row.targetLabel,
    reason: opened.reason ?? row.reason,
  }
}

export async function hydrateAccessLogRows(
  dek: CryptoKey | undefined,
  rows: AccessLogEntry[],
): Promise<AccessLogEntry[]> {
  return Promise.all(rows.map((r) => hydrateAccessLogEntry(dek, r)))
}

/** Build stored accessLog shape: sealed labels when DEK is available. */
export async function buildStoredAccessLogEntry(
  base: Omit<AccessLogEntry, 'userName' | 'targetLabel' | 'reason' | 'enc'>,
  sensitive: AccessLogSensitive,
  dek: CryptoKey | undefined,
): Promise<AccessLogEntry> {
  if (dek && hasAccessSensitive(sensitive)) {
    const enc = await sealAccessLogSensitive(dek, base.id, sensitive)
    return { ...base, enc }
  }
  return { ...base, ...sensitive }
}
