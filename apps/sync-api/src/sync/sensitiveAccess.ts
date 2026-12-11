/**
 * `clinical:read:sensitive` on the wire.
 *
 * The permission names visits marked `sensitive` (HIV, mental health, GBV).
 * Withholding only the Encounter row leaves Observation, Prescription, Condition and
 * Attachment envelopes readable by anyone who still holds `clinical:read`. A linked row
 * stays on the cursor as a clear-key stub — dropping it would move `nextSinceHlc` past
 * data the workstation must still know exists.
 */
import type pg from 'pg'
import { mergedRecordForPull, stripSealedCleartext, type EntityKind } from '@kenelafia/api-contract'
import { can, type Role } from '@kenelafia/api-contract'
import { isSensitiveEncounter } from '@kenelafia/domain/sensitiveEncounter'
import { decryptPayload, type PayloadKeyring } from '../crypto/payloadCrypto.js'

export function mayReadSensitiveClinical(
  role: string | null,
  revoke: readonly string[] | null | undefined,
): boolean {
  if (role == null) return false
  if (revoke?.includes('clinical:read:sensitive')) return false
  return can(role as Role, 'clinical:read:sensitive')
}

/** Clear-key skeleton. `enc` is removed so hydrate cannot restore the sealed clinical text. */
function withholdSealedContent(
  entityType: EntityKind,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const stub = stripSealedCleartext(entityType, {
    ...payload,
    enc: payload.enc ?? { v: 1, iv: 'withheld', ct: 'withheld', alg: 'AES-GCM' },
  })
  delete stub.enc
  return stub
}

/** True when this row is a sensitive encounter, or names one. */
export function withholdsSensitiveContent(
  kind: string,
  payload: Record<string, unknown>,
  sensitiveEncounterIds: ReadonlySet<string>,
): boolean {
  if (kind === 'Encounter' && isSensitiveEncounter(payload)) return true
  const linked = encounterIdOf(payload)
  return linked !== undefined && sensitiveEncounterIds.has(linked)
}

function encounterIdOf(payload: Record<string, unknown>): string | undefined {
  const id = payload.encounterId
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/**
 * Pull projection for one decrypted row. Patients are projected by the identity vault
 * before this runs.
 */
export function projectPulledPayload(
  entityType: EntityKind,
  payload: Record<string, unknown>,
  opts: { maySensitive: boolean; sensitiveEncounterIds: ReadonlySet<string>; merged: boolean },
): Record<string, unknown> {
  const selfSensitive = entityType === 'Encounter' && isSensitiveEncounter(payload)
  const linked = encounterIdOf(payload)
  const linkedSensitive = linked !== undefined && opts.sensitiveEncounterIds.has(linked)
  if (!opts.maySensitive && (selfSensitive || linkedSensitive)) {
    return withholdSealedContent(entityType, payload)
  }
  return opts.merged
    ? mergedRecordForPull(entityType, payload)
    : stripSealedCleartext(entityType, payload)
}

/**
 * Encounter ids whose stored payload is marked `sensitive`, plus any encounter row
 * that will not decrypt. A row we cannot read is treated as sensitive so its children
 * are not shipped in the clear. Called only for callers who lack the sensitive right.
 */
export async function loadSensitiveEncounterIds(
  client: pg.PoolClient,
  siteId: string,
  keyring: PayloadKeyring,
): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string; payload: Record<string, unknown> }>(
    `SELECT id::text AS id, payload FROM entities
      WHERE site_id = $1 AND entity_type = 'Encounter'`,
    [siteId],
  )
  const ids = new Set<string>()
  for (const row of rows) {
    try {
      const payload = decryptPayload(keyring, siteId, row.payload)
      if (isSensitiveEncounter(payload)) ids.add(row.id)
    } catch {
      ids.add(row.id)
    }
  }
  return ids
}

/** True when this attachment's encounter is sensitive, or the attachment row will not decrypt. */
export async function attachmentTiedToSensitiveEncounter(
  client: pg.PoolClient,
  siteId: string,
  attachmentId: string,
  keyring: PayloadKeyring,
): Promise<boolean> {
  const { rows } = await client.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM entities
      WHERE site_id = $1 AND entity_type = 'Attachment' AND id = $2::uuid`,
    [siteId, attachmentId],
  )
  const row = rows[0]
  if (!row) return false
  let payload: Record<string, unknown>
  try {
    payload = decryptPayload(keyring, siteId, row.payload)
  } catch {
    return true
  }
  const encounterId = encounterIdOf(payload)
  if (!encounterId) return false
  const { rows: encounters } = await client.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM entities
      WHERE site_id = $1 AND entity_type = 'Encounter' AND id = $2::uuid`,
    [siteId, encounterId],
  )
  const encounter = encounters[0]
  if (!encounter) return false
  try {
    return isSensitiveEncounter(decryptPayload(keyring, siteId, encounter.payload))
  } catch {
    return true
  }
}
