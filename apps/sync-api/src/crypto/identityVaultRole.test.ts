import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { withTenant, withTransaction } from '../db/db.js'
import { openTestPool } from '../sync/testHelpers.js'
import { requireIdentityKeyring } from '../config.js'
import {
  asIdentityRole,
  deletePatientIdentity,
  loadPatientIdentities,
  upsertPatientIdentity,
} from './identityVault.js'
import { erasePatientSubject } from '../sites/entityPurge.js'
import { encryptPayload } from './payloadCrypto.js'
import { requirePayloadKeyring } from '../config.js'

/**
 * The identity vault has its own database role. These tests prove the
 * separation at the SQL level, below the application code — a clinical path that forgets the vault
 * rules fails, instead of silently reading or writing identity.
 */
let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

/** A facility of its own: tests never share one. */
async function newSite(): Promise<string> {
  const site = `idrole-${randomUUID().slice(0, 8)}`
  await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'Identity role', 'IDR')`, [
    site,
  ])
  return site
}

/** A patient's identity half written into a facility's vault, as the push path stores it. */
async function storeIdentity(site: string, patientId: string, family: string): Promise<void> {
  await withTenant(pool, site, (client) =>
    upsertPatientIdentity(client, site, patientId, { family }, requireIdentityKeyring()),
  )
}

describe('identity vault database role', () => {
  it('the clinical tenant role holds no privilege on the vault; the identity role holds it and nothing else', async () => {
    const { rows } = await pool.query<{ app_table: boolean; app_schema: boolean; id_table: string[] }>(
      `SELECT has_table_privilege('kenelafia_app', 'identity.patient_identity', 'SELECT,INSERT,UPDATE,DELETE') AS app_table,
              has_schema_privilege('kenelafia_app', 'identity', 'USAGE') AS app_schema,
              ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
                     WHERE has_table_privilege('kenelafia_identity', 'identity.patient_identity', p)) AS id_table`,
    )
    expect(rows[0]?.app_table).toBe(false)
    expect(rows[0]?.app_schema).toBe(false)
    expect(rows[0]?.id_table).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE'])

    const other = await pool.query<{ table_schema: string; table_name: string }>(
      `SELECT table_schema, table_name FROM information_schema.role_table_grants
        WHERE grantee = 'kenelafia_identity' AND NOT (table_schema = 'identity' AND table_name = 'patient_identity')`,
    )
    expect(other.rows).toEqual([])
    // Never a login: the pool reaches it only through SET ROLE.
    const login = await pool.query<{ rolcanlogin: boolean; rolsuper: boolean }>(
      `SELECT rolcanlogin, rolsuper FROM pg_roles WHERE rolname = 'kenelafia_identity'`,
    )
    expect(login.rows[0]).toEqual({ rolcanlogin: false, rolsuper: false })
  })

  it('a clinical tenant statement on the vault is refused with permission denied', async () => {
    const site = await newSite()

    // Each refusal awaited as it is made: a second statement started early can be refused before
    // anything awaits it, and Node reports that as an unhandled rejection.
    await expect(
      withTenant(pool, site, (client) => client.query('SELECT count(*) FROM identity.patient_identity')),
    ).rejects.toThrow(/permission denied/i)
    await expect(
      withTenant(pool, site, (client) =>
        client.query(
          `INSERT INTO identity.patient_identity (site_id, patient_id, payload) VALUES ($1, $2, '{}')`,
          [site, randomUUID()],
        ),
      ),
    ).rejects.toThrow(/permission denied/i)
  })

  it('refuses to open the vault outside a tenant transaction', async () => {
    await expect(
      withTransaction(pool, (client) => asIdentityRole(client, async () => 1)),
    ).rejects.toThrow(/only inside a tenant transaction/)
  })

  it('writes and reads through the identity role, then returns the transaction to the tenant role', async () => {
    const site = await newSite()
    const patient = randomUUID()
    const ring = requireIdentityKeyring()

    const seen = await withTenant(pool, site, async (client) => {
      await upsertPatientIdentity(client, site, patient, { family: 'Alpha' }, ring)
      const map = await loadPatientIdentities(client, site, [patient], ring)
      const who = await client.query<{ current_user: string }>('SELECT current_user')
      return { family: map.get(patient)?.family, role: who.rows[0]?.current_user }
    })

    expect(seen).toEqual({ family: 'Alpha', role: 'kenelafia_app' })
  })

  it('keeps RLS in force for the identity role: another site sees and removes nothing', async () => {
    const [siteA, siteB] = [await newSite(), await newSite()]
    const [patientA, patientB] = [randomUUID(), randomUUID()]
    const ring = requireIdentityKeyring()
    await storeIdentity(siteA, patientA, 'Alpha')
    await storeIdentity(siteB, patientB, 'Beta')

    const seenFromB = await withTenant(pool, siteB, async (client) => {
      const map = await loadPatientIdentities(client, siteB, [patientA, patientB], ring)
      // Even with the other site's id named explicitly, the policy answers nothing.
      const forged = await loadPatientIdentities(client, siteA, [patientA], ring)
      const removed = await deletePatientIdentity(client, siteA, [patientA])
      return { ids: [...map.keys()], forged: forged.size, removed }
    })
    const stillThere = await withTenant(pool, siteA, (client) =>
      loadPatientIdentities(client, siteA, [patientA], ring),
    )

    expect(seenFromB).toEqual({ ids: [patientB], forged: 0, removed: 0 })
    expect(stillThere.get(patientA)?.family).toBe('Alpha')
  })

  it('subject erasure removes the vault row, not just the clinical stub', async () => {
    const siteA = await newSite()
    const ring = requireIdentityKeyring()
    const clinical = requirePayloadKeyring()
    const patientId = randomUUID()
    await withTenant(pool, siteA, async (client) => {
      await upsertPatientIdentity(client, siteA, patientId, { family: 'Erased' }, ring)
      await client.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
         VALUES ($1, $2, 'Patient', $3, 1, '000000000000001:00001:idr', $4)`,
        [
          patientId,
          siteA,
          JSON.stringify(
            encryptPayload(clinical, siteA, { id: patientId, kind: 'Patient', bloodGroup: 'O' }),
          ),
          patientId,
        ],
      )
    })
    const result = await withTenant(pool, siteA, async (client) => {
      const erased = await erasePatientSubject(client, siteA, patientId, new Date())
      const after = await loadPatientIdentities(client, siteA, [patientId], ring)
      return { purged: erased.purgedEntities, identityLeft: after.size }
    })
    expect(result).toEqual({ purged: 1, identityLeft: 0 })
  })
})
