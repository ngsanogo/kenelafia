import type pg from 'pg'
import { stripForbiddenSyncFields, type EntityKind, type StoredEntity } from '@kenelafia/api-contract'
import { requireIdentityKeyring } from '../../config.js'
import { encryptPayload, type PayloadKeyring } from '../../crypto/payloadCrypto.js'
import { partitionAndStorePatientIdentity } from '../../crypto/identityVault.js'
import { subjectIdOf } from '../../sites/entityPurge.js'
import { isAgendaEntityType, writeAgendaIndex } from '../../agenda/agendaIndex.js'
import type { ServerHlcIssuer } from '../serverHlc.js'

/**
 * Restore the invariant "an APPLIED merge always advances the row's updated_at_hlc".
 *
 * The field-aware merge can apply a fresh field to a row whose watermark another field already moved
 * past, returning the SAME `updatedAtHlc`. Every pull cursor is `updated_at_hlc > $cursor`, so a peer
 * (and the warehouse feed) already at that watermark would never re-fetch the applied edit — a
 * silent replication miss (a critical-result acknowledgment that never leaves the server). When the
 * watermark did not move, we re-stamp the row with a server HLC strictly above it, so every up-to-date
 * consumer re-pulls it. `nowMillis` is the batch's server clock; `clock` serializes per site.
 */
export async function advanceWatermarkIfStalled(
  clock: ServerHlcIssuer,
  existing: StoredEntity | null,
  next: StoredEntity,
  nowMillis: number,
): Promise<StoredEntity> {
  // Bump only an applied merge whose watermark did NOT move (existing present, same HLC).
  if (existing?.updatedAtHlc !== next.updatedAtHlc) return next
  const stamped = await clock.issueAbove(existing.updatedAtHlc, nowMillis)
  return { ...next, updatedAtHlc: stamped, payload: { ...next.payload, updatedAtHlc: stamped } }
}

export async function saveEntity(
  client: pg.PoolClient,
  siteId: string,
  entityType: EntityKind,
  entityId: string,
  stored: StoredEntity,
  keyring: PayloadKeyring,
  identityKeyring: PayloadKeyring = requireIdentityKeyring(),
): Promise<void> {
  const deletedAt = stored.payload.deletedAt
  // The FULL payload is persisted, encrypted at
  // rest under the server keyring (`_serverEnc`). The host is a trusted processor; full
  // fidelity is what lets it merge every field, police privileged fields, and serve the warehouse
  // feed. Credentials stay out (`stripForbiddenSyncFields`); the workstation PULL path still strips
  // to clearKeys on the way OUT (sync/routes.ts) so the client contract is unchanged.
  // Patient identifying attributes leave this column for `identity.patient_identity`
  // under a distinct keyring — clinical stub remains here.
  let payload = stripForbiddenSyncFields(entityType, stored.payload)
  if (entityType === 'Patient') {
    payload = await partitionAndStorePatientIdentity(client, siteId, entityId, payload, identityKeyring)
  }
  const subjectId = subjectIdOf(entityType, entityId, payload)
  const toStore = encryptPayload(keyring, siteId, { ...payload })
  await client.query(
    `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, deleted_at, subject_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (site_id, entity_type, id) DO UPDATE SET
       payload = EXCLUDED.payload,
       version = EXCLUDED.version,
       updated_at_hlc = EXCLUDED.updated_at_hlc,
       deleted_at = EXCLUDED.deleted_at,
       subject_id = COALESCE(EXCLUDED.subject_id, entities.subject_id),
       change_seq = EXCLUDED.change_seq,
       updated_at = now()`,
    [
      entityId,
      siteId,
      entityType,
      JSON.stringify(toStore),
      stored.version,
      stored.updatedAtHlc,
      deletedAt ? new Date(deletedAt) : null,
      subjectId,
    ],
  )
  // The agenda index follows the row in the same transaction, so a free slot, a reminder
  // or the patient's own list never reads an agenda the entities table no longer holds.
  if (isAgendaEntityType(entityType)) {
    await writeAgendaIndex(client, siteId, entityType, entityId, payload)
  }
  // The server account follows the person's record. A `User` tombstone is a deactivation,
  // replicated whenever the workstation that made it is next online; bringing the record back is a
  // reactivation. Only a change of state writes, so an ordinary edit of an active person is one
  // indexed no-op UPDATE. Both push and review requeue store through here, so neither can skip it.
  if (entityType === 'User') {
    // Deactivation also bumps session_epoch so a person JWT cannot ride past the
    // device-bearer gate if a future path ever checked the JWT first.
    await client.query(
      `UPDATE facility_users
          SET deactivated_at = CASE WHEN $3 THEN now() ELSE NULL END,
              session_epoch = CASE
                WHEN $3 AND deactivated_at IS NULL THEN session_epoch + 1
                ELSE session_epoch
              END,
              -- A reactivated person has a full idle delay ahead of them (ADR 0004).
              idle_clock_started_at = CASE WHEN $3 THEN idle_clock_started_at ELSE now() END
        WHERE site_id = $1 AND user_id = $2 AND (deactivated_at IS NULL) = $3`,
      [siteId, entityId, deletedAt != null],
    )
    // The last day follows the record the same way: only a move writes. The payload invariant
    // already refused anything but a calendar day or null. Moved ahead or lifted, it gives the
    // access back (ADR 0001), so the idle delay starts again too: an intern extended months after
    // their last day would otherwise be told the account is open and still be refused.
    const accessEndsOn = typeof payload.accessEndsOn === 'string' ? payload.accessEndsOn : null
    await client.query(
      `UPDATE facility_users
          SET access_ends_on = $3::date,
              idle_clock_started_at = CASE
                WHEN $3::date IS NULL OR $3::date > access_ends_on THEN now()
                ELSE idle_clock_started_at
              END
        WHERE site_id = $1 AND user_id = $2 AND access_ends_on IS DISTINCT FROM $3::date`,
      [siteId, entityId, accessEndsOn],
    )
  }
}
