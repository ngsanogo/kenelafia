import type pg from 'pg'
import type { EntityKind, StoredEntity } from '@kenelafia/api-contract'
import { requireIdentityKeyring } from '../../config.js'
import { decryptPayload, type PayloadKeyring } from '../../crypto/payloadCrypto.js'
import { loadPatientIdentities } from '../../crypto/identityVault.js'
import { mergePatientPayload } from '@kenelafia/domain/patientPartition'

/**
 * Keys (`entityType:entityId`) already erased at a data subject's request.
 *
 * Kept OUT of {@link StoredEntity}: that shape is the merge input, shared with the client, and
 * `purged_at` is a server-side erasure fact that merge must never weigh. One extra indexed read per
 * push batch, on the primary key.
 */
export async function loadErasedKeys(
  client: pg.PoolClient,
  siteId: string,
  keys: { entityType: EntityKind; entityId: string }[],
): Promise<Set<string>> {
  const erased = new Set<string>()
  if (keys.length === 0) return erased
  const { rows } = await client.query<{ entity_type: string; id: string }>(
    `SELECT entity_type, id FROM entities
     WHERE site_id = $1
       AND purged_at IS NOT NULL
       AND (entity_type, id) IN (SELECT * FROM UNNEST($2::text[], $3::uuid[]))`,
    [siteId, keys.map((k) => k.entityType), keys.map((k) => k.entityId)],
  )
  for (const row of rows) erased.add(`${row.entity_type}:${row.id}`)
  return erased
}

/**
 * Ids of patients whose SUBJECT was erased on this site (Art. 17 durability). A subject-level
 * erasure (`erasePatientSubject`) purges the Patient row (`purged_at` set), so a purged Patient id
 * IS an erased subject. Used to refuse a NEW record (a fresh id the server never saw) that references
 * a forgotten patient — the same-id `loadErasedKeys` guard cannot catch that, because the record's
 * own id was never erased. Erased subjects are rare (one per Art. 17 request), so the set is small.
 *
 * NOTE (§7.2): this blocks all future writes carrying an erased subject id. A legitimately
 * re-registered patient uses a NEW Patient id, so this is safe in practice — but the exact
 * post-erasure retention policy still needs a legal/data-protection sign-off before real patients.
 */
export async function loadErasedSubjects(client: pg.PoolClient, siteId: string): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM entities
     WHERE site_id = $1 AND entity_type = 'Patient' AND purged_at IS NOT NULL`,
    [siteId],
  )
  return new Set(rows.map((r) => r.id))
}

export async function loadEntitiesBatch(
  client: pg.PoolClient,
  siteId: string,
  keys: { entityType: EntityKind; entityId: string }[],
  // Resolved ONCE by the batch caller and threaded in, never re-read here: the keyring is
  // process-global boot config, so re-resolving it per call would cost up to five `readFileSync` + a
  // Zod parse for nothing. The per-site key is still derived per row from `siteId` inside
  // `decryptPayload`.
  keyring: PayloadKeyring,
  identityKeyring: PayloadKeyring = requireIdentityKeyring(),
): Promise<Map<string, StoredEntity>> {
  const map = new Map<string, StoredEntity>()
  if (keys.length === 0) return map

  const entityTypes = keys.map((k) => k.entityType)
  const entityIds = keys.map((k) => k.entityId)
  const { rows } = await client.query<{
    entity_type: EntityKind
    id: string
    payload: Record<string, unknown>
    updated_at_hlc: string
    version: number
  }>(
    `SELECT entity_type, id, payload, updated_at_hlc, version
     FROM entities
     WHERE site_id = $1
       AND (entity_type, id) IN (SELECT * FROM UNNEST($2::text[], $3::uuid[]))`,
    [siteId, entityTypes, entityIds],
  )

  const clinical = rows.map((row) => ({
    row,
    payload: decryptPayload(keyring, siteId, row.payload) as StoredEntity['payload'],
  }))
  const patientIds = clinical
    .filter((item) => item.row.entity_type === 'Patient')
    .map((item) => item.row.id)
  const identities =
    patientIds.length === 0
      ? new Map<string, Record<string, unknown>>()
      : await loadPatientIdentities(client, siteId, patientIds, identityKeyring)
  for (const item of clinical) {
    const payload =
      item.row.entity_type === 'Patient'
        ? (mergePatientPayload(item.payload, identities.get(item.row.id)) as StoredEntity['payload'])
        : item.payload
    map.set(`${item.row.entity_type}:${item.row.id}`, {
      payload,
      updatedAtHlc: item.row.updated_at_hlc,
      version: item.row.version,
    })
  }
  return map
}
