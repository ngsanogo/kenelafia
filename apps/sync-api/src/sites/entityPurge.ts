/**
 * Right to erasure for entity tombstones (RGPD Art. 17 / Art. 5-1-e) and on-demand per-subject
 * erasure.
 *
 * A delete keeps the full payload — the modified fields the server can read and the
 * DEK-sealed nominative fields — until purged. Retention sweep strips PHI past
 * `TOMBSTONE_RETENTION_DAYS`. On-demand erase soft-deletes + strips immediately for one patient.
 */
import type pg from 'pg'
import { dropAgendaIndexRow } from '../agenda/agendaIndex.js'
import { requirePayloadKeyring } from '../config.js'
import { decryptPayload, encryptPayload } from '../crypto/payloadCrypto.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { deletePatientIdentity } from '../crypto/identityVault.js'

/**
 * The only keys a purged tombstone keeps. Everything else — the sealed `enc`, `fieldMeta`, and every
 * domain/derived field — is dropped. These mirror `merge.ts` BOOKKEEPING_KEYS plus `id`, so a fresh
 * puller still merges the row as a delete.
 *
 * `mergedInto` is kept too. A merged duplicate is a Patient tombstone whose clinical rows
 * stay live under ITS id; the pointer is the only thing that ties them to the surviving record. It
 * is a record id, not a fact about the person — but once the retention sweep dropped it, a later
 * copy or erasure of the survivor could no longer find the duplicate's visits.
 */
const TOMBSTONE_BOOKKEEPING = [
  'id',
  'version',
  'updatedAt',
  'updatedAtHlc',
  'updatedBy',
  'updatedDevice',
  'deletedAt',
  'deletedBy',
  'deleteReason',
  'del',
  'mergedInto',
] as const

/** Reduce a tombstoned entity's cleartext payload to its delete bookkeeping. */
function stripToTombstone(payload: Record<string, unknown>, nowIso: string): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const k of TOMBSTONE_BOOKKEEPING) {
    if (payload[k] !== undefined) kept[k] = payload[k]
  }
  kept.del = 1
  kept.purgedAt = nowIso
  return kept
}

/** Subject linkage stored beside the encrypted payload for indexed erasure. */
export function subjectIdOf(
  entityType: string,
  entityId: string,
  payload: Record<string, unknown>,
): string | null {
  if (entityType === 'Patient') return entityId
  const pid = payload.patientId
  return typeof pid === 'string' && pid.length > 0 ? pid : null
}

/**
 * Strip the PHI from tombstones older than `retentionDays` for one site. Returns how many were
 * purged. Rewrites ONLY `payload` and `purged_at`; `version`, `updated_at_hlc` and `deleted_at` stay,
 * so a purged tombstone holds its sync position and is never re-pulled. Per-row decrypt failures
 * skip that row (data safety — never guess at ciphertext) but THROW after the batch when any were
 * unreadable: claiming success with silent leftovers would mark the background job green while PHI
 * remains.
 */
export interface TombstonePurgeResult {
  /** Rows whose PHI was stripped and marked `purged_at` in this batch. */
  purged: number
  /** Rows that could not be read (retired key generation, tampered ciphertext) and so still hold PHI. */
  unreadable: number
}

/**
 * Strips PHI from tombstones older than the retention window, one page at a time.
 *
 * Must never throw on an unreadable row: it runs inside a `withTenant` transaction, and a throw
 * would roll that transaction back, discarding every successful strip in the batch — and with no
 * stable `ORDER BY`, the next run would re-select the same page and fail identically, freezing a
 * site's PHI retention on one corrupt row while the metric only showed a failing job. Instead: a
 * `SAVEPOINT` per row (a bad UPDATE rolls back only itself, not the transaction), a stable
 * `ORDER BY` so progress is deterministic, and the unreadable COUNT returned to the caller, which
 * surfaces it AFTER the commit so readable rows keep making progress.
 */
export async function purgeExpiredTombstones(
  client: pg.PoolClient,
  siteId: string,
  now: Date,
  retentionDays: number,
): Promise<TombstonePurgeResult> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000)
  const keyring = requirePayloadKeyring()
  const { rows } = await client.query<{
    id: string
    entity_type: string
    payload: Record<string, unknown>
  }>(
    `SELECT id, entity_type, payload FROM entities
     WHERE site_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2 AND purged_at IS NULL
     ORDER BY entity_type, id
     LIMIT 500`,
    [siteId, cutoff],
  )

  const nowIso = now.toISOString()
  let purged = 0
  let unreadable = 0
  for (const row of rows) {
    await client.query('SAVEPOINT tombstone_row')
    try {
      const clear = decryptPayload(keyring, siteId, row.payload)
      const sealed = encryptPayload(keyring, siteId, stripToTombstone(clear, nowIso))
      await client.query(
        `UPDATE entities SET payload = $1, purged_at = now()
         WHERE site_id = $2 AND entity_type = $3 AND id = $4`,
        [JSON.stringify(sealed), siteId, row.entity_type, row.id],
      )
      await queuePurge(client, siteId, row.entity_type, row.id)
      // The identity half lives in the vault, not in this row: stripping the clinical
      // stub alone would leave the person's name and contacts behind.
      if (row.entity_type === 'Patient') await deletePatientIdentity(client, siteId, [row.id])
      await client.query('RELEASE SAVEPOINT tombstone_row')
      purged++
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT tombstone_row')
      unreadable++
      log('warn', 'tombstone_purge_skipped', { error: errorName(err), code: errorCode(err) })
    }
  }
  return { purged, unreadable }
}

export interface SubjectErasureResult {
  /** Rows whose PHI was stripped (Patient + linked entities). */
  purgedEntities: number
  /** Attachment entity ids whose object store bytes should be erased. */
  attachmentIds: string[]
  /**
   * Rows that could not be decrypted, and therefore could not be checked or erased.
   *
   * Reported rather than swallowed: a row we cannot read may well be the subject's. The caller must
   * not present the erasure as complete while this is non-zero.
   */
  unreadableRows: number
}

/** One row of the erasure walk — the three columns the decision needs, nothing else. */
interface PurgeCandidate {
  id: string
  entity_type: string
  payload: Record<string, unknown>
}

/**
 * Queue an erased entity on the purge feed so every workstation drops its local copy.
 *
 * Stripping the server row is not enough: the pull is a strictly increasing cursor over
 * `updated_at_hlc`, which a purge deliberately does not move, so a purged record never travels
 * again. In an offline-first product IndexedDB is where the data actually lives — without this feed
 * the subject's record survives on every other workstation, decryptable, indefinitely.
 *
 * `ON CONFLICT DO NOTHING`: the retention sweep and an on-demand erasure can both reach the same
 * row, and a second entry would only make clients re-delete what is already gone.
 */
async function queuePurge(
  client: pg.PoolClient,
  siteId: string,
  entityType: string,
  entityId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO entity_purges (site_id, entity_type, entity_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (site_id, entity_type, entity_id) DO NOTHING`,
    [siteId, entityType, entityId],
  )
  // The agenda index carries the patient id and the times: it goes with the PHI.
  await dropAgendaIndexRow(client, siteId, entityType, entityId)
}

/**
 * On-demand right-to-erasure for one patient subject (facility admin).
 *
 * Soft-deletes any still-live row, then immediately strips PHI to tombstone bookkeeping and sets
 * `purged_at`. Backups are not rewritten in place — durability across restore is the append-only
 * erasure ledger outside `pgdata`, re-applied after every restore. Never logs the
 * patient id.
 */
export async function erasePatientSubject(
  client: pg.PoolClient,
  siteId: string,
  patientId: string,
  now: Date,
): Promise<SubjectErasureResult> {
  const keyring = requirePayloadKeyring()
  const nowIso = now.toISOString()

  // Every write sets `subject_id` (`subjectIdOf`): the Patient row's own id, its rows' `patientId`.
  const { rows } = await client.query<PurgeCandidate>(
    `SELECT id, entity_type, payload FROM entities
     WHERE site_id = $1 AND purged_at IS NULL AND subject_id = $2`,
    [siteId, patientId],
  )

  let purgedEntities = 0
  let unreadableRows = 0
  const attachmentIds: string[] = []

  // SAVEPOINT per row: the callers below count a throw as `unreadableRows`, but a throw from
  // the UPDATE itself (not the decrypt) would ABORT the whole transaction — every later statement
  // then fails as `25P02` and is miscounted as unreadable, and `ok` reports rows whose writes were
  // in fact rolled back. Rolling back to the savepoint keeps the transaction usable and the count
  // honest; the throw is re-raised so the existing catch still tallies it.
  const eraseRow = async (row: PurgeCandidate): Promise<void> => {
    await client.query('SAVEPOINT erase_row')
    try {
      const clear = decryptPayload(keyring, siteId, row.payload)
      if (!clear.deletedAt) {
        clear.deletedAt = nowIso
        clear.deletedBy = 'subject-erasure'
        clear.deleteReason = 'subject_erasure'
      }
      clear.del = 1
      const sealed = encryptPayload(keyring, siteId, stripToTombstone(clear, nowIso))
      await client.query(
        `UPDATE entities
         SET payload = $1,
             deleted_at = COALESCE(deleted_at, $2::timestamptz),
             purged_at = now()
         WHERE site_id = $3 AND entity_type = $4 AND id = $5`,
        [JSON.stringify(sealed), nowIso, siteId, row.entity_type, row.id],
      )
      await queuePurge(client, siteId, row.entity_type, row.id)
      await client.query('RELEASE SAVEPOINT erase_row')
      purgedEntities++
      if (row.entity_type === 'Attachment') attachmentIds.push(row.id)
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT erase_row')
      throw err
    }
  }

  // The identity vault holds the person's name and contacts outside `entities`: it goes
  // first and unconditionally, so even a Patient row that cannot be decrypted leaves no identity.
  await deletePatientIdentity(client, siteId, [patientId])

  for (const row of rows) {
    try {
      await eraseRow(row)
    } catch (err) {
      unreadableRows++
      log('warn', 'subject_erasure_row_skipped', { error: errorName(err), code: errorCode(err) })
    }
  }

  log('info', 'subject_erasure_completed', {
    purgedEntities,
    attachmentCount: attachmentIds.length,
    unreadableRows,
  })
  return { purgedEntities, attachmentIds, unreadableRows }
}
