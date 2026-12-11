/**
 * Re-seals the journal rows a power cut or a locked workstation left in clear,
 * run after every unlock.
 *
 * Two journals can hold cleartext for a while, by design:
 *  - a change-log patch is sealed just after its write transaction commits (WebCrypto cannot run
 *    inside a Dexie `rw` transaction), so a power cut in between leaves the patch in clear;
 *  - an access-log entry written while no DEK is held (before unlock) keeps its labels in clear.
 * Entity rows never do: a sealed repository without a DEK refuses to write (`SealingRequiredError`).
 */

import type { KenelafiaDB } from '@/repo/db/schema'
import { ENTITY_TABLE } from '@/repo/db/schema'
import type { KeyProvider } from './keyProvider'
import type { ReadGuard, ReadScope } from '@/auth/readGuard'
import type { Permission } from '@kenelafia/api-contract'
import {
  fillCreatePatch,
  needsCreateFill,
  persistSealedChangeLogPatch,
  sealAccessLogSensitive,
} from './auditSeal'
import { ENTITY_SECURITY } from './sealOptions'

const BATCH = 50

/**
 * Elevation of the sweep — the equivalent of a `SECURITY DEFINER`.
 *
 * The sweep acts on the database's behalf, not the signed-in user's: the shared change log holds
 * every user's writes, and expanding a create patch (see {@link expandDiskSafeCreatePatch}) reads
 * rows the signed-in user may not otherwise be allowed to see.
 *
 * `permits` is derived from the sealed entity kinds only, never the whole guarded map, to keep the
 * widening minimal. The elevation stays ambient while it awaits (a browser has no async-scoped
 * context), so a concurrent UI read is judged with these permissions added to its own. `reason` is
 * mandatory so every elevation stays greppable.
 */
export const RESEAL_JOURNALS_SCOPE: Extract<ReadScope, { kind: 'system' }> = {
  kind: 'system',
  reason: 'journal re-seal: re-seals rows on the database’s own behalf, not a user’s',
  permits: [
    ...new Set(
      Object.values(ENTITY_SECURITY)
        .filter((security) => security.seal)
        .map((security) => security.readPermission)
        .filter((permission): permission is Permission => permission !== undefined),
    ),
  ],
}

export interface ResealJournalsReport {
  changelogSealed: number
  accessLogSealed: number
}

/**
 * Idempotent; safe on every unlock. With no DEK it touches nothing.
 *
 * The guard is MANDATORY: the sweep must elevate explicitly (see {@link RESEAL_JOURNALS_SCOPE}).
 * A suite working on a database without an installed guard passes a `ReadGuard` in `open` scope.
 */
export async function resealJournals(
  db: KenelafiaDB,
  keyProvider: KeyProvider,
  readGuard: ReadGuard,
): Promise<ResealJournalsReport> {
  return readGuard.runAsSystem(RESEAL_JOURNALS_SCOPE, () => sweep(db, keyProvider))
}

async function sweep(db: KenelafiaDB, keyProvider: KeyProvider): Promise<ResealJournalsReport> {
  const dek = keyProvider.getDek()
  if (!dek) return { changelogSealed: 0, accessLogSealed: 0 }

  let changelogSealed = 0
  let accessLogSealed = 0

  // A sealed create may leave a disk-safe patch (clearKeys + meta + entity `enc`) when a power cut
  // hits between the commit and the post-transaction seal. It is expanded from the
  // entity envelope before sealing, so the trusted-processor wire still receives the full
  // payload.
  let logOffset = 0
  for (;;) {
    const logs = await db.changeLog.offset(logOffset).limit(BATCH).toArray()
    if (logs.length === 0) break
    logOffset += logs.length
    for (const row of logs) {
      if (row.encPatch != null || row.patch == null || row.seq == null) continue
      // A power cut can stop a creation between its commit and its background seal. The stored
      // record's envelope is preferred to the journal's.
      const stored = needsCreateFill(row, row.patch)
        ? ((await db.table(ENTITY_TABLE[row.entityType]).get(row.entityId)) as
            { enc?: unknown } | undefined)
        : undefined
      const patch = await fillCreatePatch(dek, row, row.patch, stored?.enc ?? row.patch.enc)
      await persistSealedChangeLogPatch(db, row.seq, row.changeId, patch, dek)
      changelogSealed++
    }
  }

  let accessOffset = 0
  for (;;) {
    const rows = await db.accessLog.offset(accessOffset).limit(BATCH).toArray()
    if (rows.length === 0) break
    accessOffset += rows.length
    for (const row of rows) {
      if (row.enc != null) continue
      const sensitive = {
        userName: row.userName,
        targetLabel: row.targetLabel,
        reason: row.reason,
      }
      if (sensitive.userName == null && sensitive.targetLabel == null && sensitive.reason == null) {
        continue
      }
      const enc = await sealAccessLogSensitive(dek, row.id, sensitive)
      await db.accessLog.put({
        ...row,
        enc,
        userName: undefined,
        targetLabel: undefined,
        reason: undefined,
      })
      accessLogSealed++
    }
  }

  return { changelogSealed, accessLogSealed }
}
