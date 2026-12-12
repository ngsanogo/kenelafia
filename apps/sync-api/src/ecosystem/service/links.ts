/**
 * Link and unlink memberships and patient records to an account.
 */
import type pg from 'pg'
import {
  normalizeAccountLogin,
  moduleContextFromConfig,
  resolveModuleFlags,
} from '@kenelafia/api-contract'
import { isUniqueViolation, withTenant, withTransaction } from '../../db/db.js'
import { proveAccountPassword } from './account.js'
import {
  PORTAL_DEVICE_ID,
  audit,
  auditWithin,
  facilityAccountAt,
  findPerson,
  type Fail,
  type Ok,
} from './common.js'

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

/** The member of staff who makes a link, as the facility's session proved them. */
export interface LinkActor {
  userId: string
  deviceId: string
}

/**
 * The establishment says who one of its accounts belongs to. The workplace waits (`invited`) until
 * the person confirms it from their own account ({@link confirmWorkplace}): the establishment alone
 * cannot speak for an account that other establishments and patients trust (ADR 0014).
 */
export async function linkMembership(
  pool: pg.Pool,
  siteId: string,
  input: { login: string; facilityUserId: string },
  actor: LinkActor,
): Promise<Ok<{ ok: true }> | Fail> {
  if (!(await portalOpen(pool, siteId))) return { ok: false, code: 'ecosystem.portal_closed' }
  const login = normalizeAccountLogin(input.login)
  if (!login) return { ok: false, code: 'ecosystem.unknown_account' }
  const person = await findPerson(pool, login)
  if (!person) return { ok: false, code: 'ecosystem.unknown_account' }
  const role = (await facilityAccountAt(pool, siteId, input.facilityUserId))?.role
  if (!role) return { ok: false, code: 'ecosystem.unknown_account' }
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ person_id: string; facility_user_id: string }>(
      `SELECT person_id, facility_user_id FROM person_memberships
       WHERE site_id = $1 AND status = 'active' AND (person_id = $2 OR facility_user_id = $3)`,
      [siteId, person.id, input.facilityUserId],
    )
    const confirmed = rows.some(
      (row) => row.person_id === person.id && row.facility_user_id === input.facilityUserId,
    )
    if (rows.length > 0 && !confirmed) {
      return { ok: false as const, code: 'ecosystem.membership_conflict' as const }
    }
    if (!confirmed) {
      // One account waits for one answer: naming another login withdraws the first, so a mistyped
      // one cannot be confirmed later by whoever it belongs to.
      await client.query(
        `UPDATE person_memberships SET status = 'revoked'
         WHERE site_id = $1 AND facility_user_id = $2 AND person_id <> $3 AND status = 'invited'`,
        [siteId, input.facilityUserId, person.id],
      )
      await client.query(
        `INSERT INTO person_memberships (person_id, site_id, facility_user_id, role, status)
         VALUES ($1, $2, $3, $4, 'invited')
         ON CONFLICT (person_id, site_id) DO UPDATE
           SET facility_user_id = EXCLUDED.facility_user_id, role = EXCLUDED.role, status = 'invited'
         WHERE person_memberships.status <> 'active'`,
        [person.id, siteId, input.facilityUserId, role],
      )
    }
    await auditWithin(client, {
      siteId,
      userId: actor.userId,
      deviceId: actor.deviceId,
      action: 'ecosystem.link_membership',
      targetType: 'User',
      targetId: input.facilityUserId,
    })
    return { ok: true as const, body: { ok: true as const } }
  })
}

/**
 * The person confirms that they work at an establishment that named them. The account password is
 * asked again, as on the way in: what patients opened to this person becomes readable from there.
 */
export async function confirmWorkplace(
  pool: pg.Pool,
  personId: string,
  input: { siteId: string; password: string },
): Promise<Ok<{ ok: true }> | Fail> {
  const proven = await proveAccountPassword(pool, personId, input.password)
  if (!proven.ok) return proven
  try {
    return await withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ facility_user_id: string }>(
        `UPDATE person_memberships SET status = 'active'
         WHERE person_id = $1 AND site_id = $2 AND status = 'invited'
         RETURNING facility_user_id`,
        [personId, input.siteId],
      )
      const facilityUserId = rows[0]?.facility_user_id
      if (!facilityUserId) {
        return { ok: false as const, code: 'ecosystem.invitation_not_found' as const }
      }
      await auditWithin(client, {
        siteId: input.siteId,
        userId: personId,
        deviceId: PORTAL_DEVICE_ID,
        action: 'ecosystem.confirm_membership',
        targetType: 'User',
        targetId: facilityUserId,
      })
      return { ok: true as const, body: { ok: true as const } }
    })
  } catch (err) {
    if (isUniqueViolation(err, 'person_memberships_one_person_per_user')) {
      return { ok: false, code: 'ecosystem.membership_conflict' }
    }
    throw err
  }
}

/** The person declines a workplace that waits for their answer, or leaves one they had confirmed. */
export async function leaveWorkplace(
  pool: pg.Pool,
  personId: string,
  siteId: string,
): Promise<Ok<{ ok: true }> | Fail> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ facility_user_id: string }>(
      `UPDATE person_memberships SET status = 'revoked'
       WHERE person_id = $1 AND site_id = $2 AND status <> 'revoked'
       RETURNING facility_user_id`,
      [personId, siteId],
    )
    const facilityUserId = rows[0]?.facility_user_id
    if (!facilityUserId) return { ok: false, code: 'ecosystem.invitation_not_found' }
    await auditWithin(client, {
      siteId,
      userId: personId,
      deviceId: PORTAL_DEVICE_ID,
      action: 'ecosystem.leave_membership',
      targetType: 'User',
      targetId: facilityUserId,
    })
    return { ok: true, body: { ok: true } }
  })
}

export async function linkPatient(
  pool: pg.Pool,
  siteId: string,
  input: { login: string; patientId: string },
  actor: LinkActor,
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
    userId: actor.userId,
    deviceId: actor.deviceId,
    action: 'ecosystem.link_patient',
    targetType: 'Patient',
    targetId: input.patientId,
  })
  return { ok: true, body: { ok: true } }
}
