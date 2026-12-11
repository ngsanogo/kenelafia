/**
 * Server-side identity vault for Patient records.
 *
 * Clinical half → `entities.payload` under SYNC_PAYLOAD_SECRET.
 * Identity half → `identity.patient_identity.payload` under SYNC_IDENTITY_SECRET.
 */

import type pg from 'pg'
import { can } from '@kenelafia/api-contract'
import type { Role } from '@kenelafia/api-contract'
import {
  mergePatientPayload,
  projectPatientForAccess,
  splitPatientPayload,
  type PatientAccessProjection,
} from '@kenelafia/domain/patientPartition'
import { decryptPayload, encryptPayload, type PayloadKeyring } from './payloadCrypto.js'
import { requireIdentityKeyring } from '../config.js'

export function patientAccessForRole(
  role: string | null,
  revoke?: readonly string[] | null,
): PatientAccessProjection {
  if (role === null) return { identity: false, clinical: false }
  const r = role as Role
  const revoked = (permission: string): boolean => Boolean(revoke?.includes(permission))
  // The identified warehouse feed needs both halves, and its holder never holds
  // interactive patient:read / clinical:read on purpose. The FHIR API needs both too; its
  // holders are the holders of `data:export`, who read both halves anyway.
  // A revoke removes that door the same way it removes an interactive permission.
  const machineIdentified =
    (can(r, 'warehouse:read') && !revoked('warehouse:read')) ||
    (can(r, 'fhir:read') && !revoked('fhir:read'))
  return {
    identity: (can(r, 'patient:read') && !revoked('patient:read')) || machineIdentified,
    clinical: (can(r, 'clinical:read') && !revoked('clinical:read')) || machineIdentified,
  }
}

/**
 * True when the role may see (and therefore publish) both Patient halves — full `enc` allowed.
 * Partial profiles must not replace the workstation seal or fields their pull withholds.
 */
export function patientAccessIsFull(access: PatientAccessProjection): boolean {
  return access.identity && access.clinical
}

/**
 * Project a Patient push patch to the caller's access profile before merge.
 *
 * A front-desk or support workstation only ever holds a projection (no complete `enc`). If their
 * patch were applied raw, field-LWW would still preserve server-side cleartext — but a newer
 * incomplete `enc` would win on entity HLC and poison every later full-access pull that hydrates
 * from that envelope. Dropping `enc` and withheld fields here keeps merge additive for what they
 * may edit and leaves the prior seal untouched.
 */
export function projectPatientPatchForAccess(
  patch: Record<string, unknown>,
  access: PatientAccessProjection,
): Record<string, unknown> {
  if (patientAccessIsFull(access)) return patch
  return projectPatientForAccess(patch, access)
}

/** The two PostgreSQL roles the vault code moves between. */
const IDENTITY_ROLE = 'kenelafia_identity'
const TENANT_ROLE = 'kenelafia_app'

/**
 * Run `fn` as the identity-vault database role, inside a tenant transaction.
 *
 * The tenant role `kenelafia_app` holds NO privilege on `identity.patient_identity`: a
 * clinical path that touches the vault without going through here gets `permission denied`. This is the only door. It refuses unless the transaction is already the tenant role
 * (so `app.current_site` is set and forced RLS applies to the identity role too), switches with
 * `SET LOCAL ROLE`, and hands the transaction back to the tenant role afterwards.
 *
 * Not restored in a `finally`: when `fn` throws the transaction is aborted and rolls back, the
 * role with it — restoring would only fail with "current transaction is aborted".
 */
export async function asIdentityRole<T>(client: pg.PoolClient, fn: () => Promise<T>): Promise<T> {
  // `WHERE` runs before the target list, so no role switch happens unless the guard holds.
  const entered = await client.query(`SELECT set_config('role', $1, true) WHERE current_user = $2`, [
    IDENTITY_ROLE,
    TENANT_ROLE,
  ])
  if (entered.rowCount !== 1) {
    throw new Error('identity vault is reachable only inside a tenant transaction (refusing)')
  }
  const result = await fn()
  await client.query(`SELECT set_config('role', $1, true)`, [TENANT_ROLE])
  return result
}

export async function upsertPatientIdentity(
  client: pg.PoolClient,
  siteId: string,
  patientId: string,
  identity: Record<string, unknown>,
  identityKeyring: PayloadKeyring,
): Promise<void> {
  if (Object.keys(identity).length === 0) {
    await deletePatientIdentity(client, siteId, [patientId])
    return
  }
  const sealed = encryptPayload(identityKeyring, siteId, identity, 'identity')
  await asIdentityRole(client, () =>
    client.query(
      `INSERT INTO identity.patient_identity (site_id, patient_id, payload, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (site_id, patient_id) DO UPDATE SET
         payload = EXCLUDED.payload,
         updated_at = now()`,
      [siteId, patientId, JSON.stringify(sealed)],
    ),
  )
}

/**
 * Remove the identity half of these patients (right to erasure, tombstone purge, cleared identity).
 * Returns how many vault rows were removed.
 */
export async function deletePatientIdentity(
  client: pg.PoolClient,
  siteId: string,
  patientIds: readonly string[],
): Promise<number> {
  if (patientIds.length === 0) return 0
  const res = await asIdentityRole(client, () =>
    client.query(
      `DELETE FROM identity.patient_identity WHERE site_id = $1 AND patient_id = ANY($2::uuid[])`,
      [siteId, [...patientIds]],
    ),
  )
  return res.rowCount ?? 0
}

/** Remove the whole identity vault of one facility (offboarding purge). Returns the rows removed. */
export async function deleteAllPatientIdentity(client: pg.PoolClient, siteId: string): Promise<number> {
  const res = await asIdentityRole(client, () =>
    client.query(`DELETE FROM identity.patient_identity WHERE site_id = $1`, [siteId]),
  )
  return res.rowCount ?? 0
}

/** Count the vault rows of one facility (purge proof, export manifest). */
export async function countPatientIdentity(client: pg.PoolClient, siteId: string): Promise<number> {
  const { rows } = await asIdentityRole(client, () =>
    client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM identity.patient_identity WHERE site_id = $1`,
      [siteId],
    ),
  )
  return Number(rows[0]?.n ?? 0)
}

/**
 * One keyset page of the vault, decrypted, in `patient_id` order — the facility export walks it.
 * `after` is the last patient id of the previous page (or null for the first).
 */
export async function pagePatientIdentities(
  client: pg.PoolClient,
  siteId: string,
  after: string | null,
  limit: number,
  identityKeyring: PayloadKeyring = requireIdentityKeyring(),
): Promise<{ patientId: string; identity: Record<string, unknown> }[]> {
  const { rows } = await asIdentityRole(client, () =>
    client.query<{ patient_id: string; payload: Record<string, unknown> }>(
      `SELECT patient_id, payload FROM identity.patient_identity
        WHERE site_id = $1 AND ($2::uuid IS NULL OR patient_id > $2::uuid)
        ORDER BY patient_id LIMIT $3`,
      [siteId, after, limit],
    ),
  )
  return rows.map((r) => ({
    patientId: r.patient_id,
    identity: decryptPayload(identityKeyring, siteId, r.payload, 'identity'),
  }))
}

export async function loadPatientIdentities(
  client: pg.PoolClient,
  siteId: string,
  patientIds: readonly string[],
  identityKeyring: PayloadKeyring = requireIdentityKeyring(),
): Promise<Map<string, Record<string, unknown>>> {
  const map = new Map<string, Record<string, unknown>>()
  if (patientIds.length === 0) return map
  const { rows } = await asIdentityRole(client, () =>
    client.query<{ patient_id: string; payload: Record<string, unknown> }>(
      `SELECT patient_id, payload FROM identity.patient_identity
       WHERE site_id = $1 AND patient_id = ANY($2::uuid[])`,
      [siteId, [...patientIds]],
    ),
  )
  for (const row of rows) {
    map.set(row.patient_id, decryptPayload(identityKeyring, siteId, row.payload, 'identity'))
  }
  return map
}

/**
 * Persist a Patient: clinical stub in `entities`, identity half in the vault.
 * Returns the clinical payload to encrypt into `entities.payload`.
 */
export async function partitionAndStorePatientIdentity(
  client: pg.PoolClient,
  siteId: string,
  patientId: string,
  fullPayload: Record<string, unknown>,
  identityKeyring: PayloadKeyring,
): Promise<Record<string, unknown>> {
  const { clinical, identity } = splitPatientPayload(fullPayload)
  await upsertPatientIdentity(client, siteId, patientId, identity, identityKeyring)
  return clinical
}

/**
 * Rejoin the identity half of every Patient among `rows`, with ONE vault read for the batch; rows of
 * other kinds pass through untouched. For the server's privileged readers (FHIR, the warehouse
 * extract) that need the whole record: without it a Patient read from `entities` alone has no name,
 * sex or birth date. Runs inside the caller's tenant transaction ({@link asIdentityRole}).
 */
export async function rejoinPatientRows<
  R extends { id: string; kind: string; payload: Record<string, unknown> },
>(
  client: pg.PoolClient,
  siteId: string,
  rows: readonly R[],
  identityKeyring: PayloadKeyring = requireIdentityKeyring(),
): Promise<R[]> {
  const patientIds = rows.filter((r) => r.kind === 'Patient').map((r) => r.id)
  if (patientIds.length === 0) return [...rows]
  const identities = await loadPatientIdentities(client, siteId, patientIds, identityKeyring)
  return rows.map((row) =>
    row.kind === 'Patient'
      ? { ...row, payload: mergePatientPayload(row.payload, identities.get(row.id)) }
      : row,
  )
}

/** Rejoin identity for server-side merge / privileged reads. */
export async function rejoinPatientPayload(
  client: pg.PoolClient,
  siteId: string,
  patientId: string,
  clinical: Record<string, unknown>,
  identityKeyring?: PayloadKeyring,
): Promise<Record<string, unknown>> {
  const identities = await loadPatientIdentities(client, siteId, [patientId], identityKeyring)
  return mergePatientPayload(clinical, identities.get(patientId))
}

/**
 * Project Patient payloads for a pull/feed caller. When `includeIdentity` is false the vault is
 * not read (support profile — clinical stub only).
 */
export async function projectPatientsForCaller(
  client: pg.PoolClient,
  siteId: string,
  patients: { id: string; payload: Record<string, unknown> }[],
  access: PatientAccessProjection,
  identityKeyring?: PayloadKeyring,
): Promise<Record<string, unknown>[]> {
  if (patients.length === 0) return []
  let identityMap = new Map<string, Record<string, unknown>>()
  if (access.identity) {
    identityMap = await loadPatientIdentities(
      client,
      siteId,
      patients.map((p) => p.id),
      identityKeyring,
    )
  }
  return patients.map(({ id, payload }) => {
    const full = mergePatientPayload(payload, identityMap.get(id))
    return projectPatientForAccess(full, access)
  })
}
