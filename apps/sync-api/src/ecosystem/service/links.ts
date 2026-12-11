/**
 * Link and unlink memberships and patient records to an account.
 */
import type pg from 'pg'
import {
  normalizeAccountLogin,
  moduleContextFromConfig,
  resolveModuleFlags,
} from '@kenelafia/api-contract'
import { isUniqueViolation, withTenant } from '../../db/db.js'
import { PORTAL_DEVICE_ID, audit, facilityAccountAt, findPerson, type Fail, type Ok } from './common.js'

async function portalOpen(pool: pg.Pool, siteId: string): Promise<boolean> {
  const { rows } = await pool.query<{ config: unknown }>('SELECT config FROM sites WHERE id = $1', [
    siteId,
  ])
  return resolveModuleFlags(moduleContextFromConfig(rows[0]?.config)).portal
}

/**
 * The patient detaches one establishment's record from the account. Every grant that record backed
 * closes with it, and the establishment's journal says so: closing access is an access act too.
 */
export async function unlinkRecord(
  pool: pg.Pool,
  personId: string,
  siteId: string,
): Promise<Ok<{ ok: true }> | Fail> {
  const removed = await pool.query<{ patient_id: string }>(
    `DELETE FROM patient_links WHERE person_id = $1 AND site_id = $2 RETURNING patient_id`,
    [personId, siteId],
  )
  const patientId = removed.rows[0]?.patient_id
  if (removed.rowCount !== 1 || !patientId) return { ok: false, code: 'ecosystem.not_linked' }
  await pool.query(
    `UPDATE chart_grants SET revoked_at = now()
     WHERE patient_person_id = $1 AND site_id = $2 AND revoked_at IS NULL`,
    [personId, siteId],
  )
  await audit(pool, {
    siteId,
    userId: personId,
    deviceId: PORTAL_DEVICE_ID,
    action: 'ecosystem.unlink',
    targetType: 'Patient',
    targetId: patientId,
  })
  return { ok: true, body: { ok: true } }
}

export async function linkMembership(
  pool: pg.Pool,
  siteId: string,
  input: { login: string; facilityUserId: string },
): Promise<Ok<{ ok: true }> | Fail> {
  if (!(await portalOpen(pool, siteId))) return { ok: false, code: 'ecosystem.portal_closed' }
  const login = normalizeAccountLogin(input.login)
  if (!login) return { ok: false, code: 'ecosystem.unknown_account' }
  const person = await findPerson(pool, login)
  if (!person) return { ok: false, code: 'ecosystem.unknown_account' }
  const role = (await facilityAccountAt(pool, siteId, input.facilityUserId))?.role
  if (!role) return { ok: false, code: 'ecosystem.unknown_account' }
  const current = await pool.query<{ facility_user_id: string; status: string }>(
    `SELECT facility_user_id, status FROM person_memberships WHERE person_id = $1 AND site_id = $2`,
    [person.id, siteId],
  )
  const existing = current.rows[0]
  try {
    if (!existing) {
      await pool.query(
        `INSERT INTO person_memberships (person_id, site_id, facility_user_id, role, status)
         VALUES ($1, $2, $3, $4, 'active')`,
        [person.id, siteId, input.facilityUserId, role],
      )
    } else if (existing.status === 'active' && existing.facility_user_id !== input.facilityUserId) {
      return { ok: false, code: 'ecosystem.membership_conflict' }
    } else {
      await pool.query(
        `UPDATE person_memberships
         SET facility_user_id = $3, role = $4, status = 'active'
         WHERE person_id = $1 AND site_id = $2`,
        [person.id, siteId, input.facilityUserId, role],
      )
    }
  } catch (err) {
    if (
      isUniqueViolation(err, 'person_memberships_one_person_per_user') ||
      isUniqueViolation(err, 'person_memberships_pkey')
    ) {
      return { ok: false, code: 'ecosystem.membership_conflict' }
    }
    throw err
  }
  await audit(pool, {
    siteId,
    userId: person.id,
    deviceId: PORTAL_DEVICE_ID,
    action: 'ecosystem.link_membership',
    targetType: 'User',
    targetId: input.facilityUserId,
  })
  return { ok: true, body: { ok: true } }
}

export async function linkPatient(
  pool: pg.Pool,
  siteId: string,
  input: { login: string; patientId: string },
): Promise<Ok<{ ok: true }> | Fail> {
  if (!(await portalOpen(pool, siteId))) return { ok: false, code: 'ecosystem.portal_closed' }
  const login = normalizeAccountLogin(input.login)
  if (!login) return { ok: false, code: 'ecosystem.unknown_account' }
  const person = await findPerson(pool, login)
  if (!person) return { ok: false, code: 'ecosystem.unknown_account' }
  const patient = await withTenant(pool, siteId, (client) =>
    client.query(
      `SELECT 1 FROM entities
       WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2 AND deleted_at IS NULL`,
      [siteId, input.patientId],
    ),
  )
  if (patient.rowCount !== 1) return { ok: false, code: 'ecosystem.not_linked' }
  const current = await pool.query<{ person_id: string }>(
    `SELECT person_id FROM patient_links WHERE site_id = $1 AND patient_id = $2`,
    [siteId, input.patientId],
  )
  const owner = current.rows[0]?.person_id
  if (owner && owner !== person.id) return { ok: false, code: 'ecosystem.link_conflict' }
  if (!owner) {
    await pool.query(`INSERT INTO patient_links (person_id, site_id, patient_id) VALUES ($1, $2, $3)`, [
      person.id,
      siteId,
      input.patientId,
    ])
  }
  await audit(pool, {
    siteId,
    userId: person.id,
    deviceId: PORTAL_DEVICE_ID,
    action: 'ecosystem.link_patient',
    targetType: 'Patient',
    targetId: input.patientId,
  })
  return { ok: true, body: { ok: true } }
}
