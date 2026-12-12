/**
 * Shared person lookups, membership helpers and the portal audit writer used across
 * the ecosystem account surface.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type { EcosystemPerson, ProblemCode } from '@kenelafia/api-contract'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'
import { asTenant, withTenant, withTransaction } from '../../db/db.js'

/** No tenant for the account password — empty site_id like platform (login_attempts PK forbids NULL). */
export const ECOSYSTEM_LOCK_SITE = ''

/** Not a workstation. The audit row still needs a device id; this one never enrolls. */
export const PORTAL_DEVICE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'

export type Fail = { ok: false; code: ProblemCode }
export type Ok<T> = { ok: true; body: T }

export interface PersonRow {
  id: string
  login: string
  display_name: string
  password_hash: unknown
}

export async function findPerson(pool: pg.Pool, login: string): Promise<PersonRow | null> {
  const { rows } = await pool.query<PersonRow>(
    `SELECT id, login, display_name, password_hash FROM persons WHERE login = $1`,
    [login],
  )
  return rows[0] ?? null
}

export async function personById(pool: pg.Pool, id: string): Promise<PersonRow | null> {
  const { rows } = await pool.query<PersonRow>(
    `SELECT id, login, display_name, password_hash FROM persons WHERE id = $1`,
    [id],
  )
  return rows[0] ?? null
}

export function toPerson(row: PersonRow): EcosystemPerson {
  return { id: row.id, login: row.login, displayName: row.display_name }
}

/**
 * The facility account a membership points at, read under that establishment's tenant: the live
 * role (a demotion takes effect at once) and the names the facility session needs. Null when the
 * account row is gone. The membership itself is account data and lives outside any tenant
 * (`person_memberships`); the account row it names does not.
 */
export async function facilityAccountAt(
  pool: pg.Pool,
  siteId: string,
  facilityUserId: string,
): Promise<{ user_id: string; name: string; username: string; role: string } | null> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ user_id: string; name: string; username: string; role: string }>(
      `SELECT user_id, name, username, role FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [siteId, facilityUserId],
    ),
  )
  return rows[0] ?? null
}

/**
 * The active member of one establishment that a facility account belongs to, with that account's
 * live role. Null when there is no active membership or the account row is gone.
 */
export async function memberAt(
  pool: pg.Pool,
  siteId: string,
  facilityUserId: string,
): Promise<{ person_id: string; role: string } | null> {
  const { rows } = await pool.query<{ person_id: string }>(
    `SELECT person_id FROM person_memberships
     WHERE site_id = $1 AND facility_user_id = $2 AND status = 'active'`,
    [siteId, facilityUserId],
  )
  const membership = rows[0]
  if (!membership) return null
  const account = await facilityAccountAt(pool, siteId, facilityUserId)
  return account ? { person_id: membership.person_id, role: account.role } : null
}

interface AccountAudit {
  siteId: string
  userId: string
  deviceId: string
  action: string
  targetType: string
  targetId: string
}

/** Journal an account's read of an establishment's rows, in that establishment's own journal. */
export async function audit(pool: pg.Pool, input: AccountAudit): Promise<void> {
  await withTransaction(pool, (client) => auditWithin(client, input))
}

/** The same journal row inside the caller's transaction, so an act and its trace commit together. */
export async function auditWithin(client: pg.PoolClient, input: AccountAudit): Promise<void> {
  // The digest is written with the row. A hand-written INSERT leaves a journal entry the
  // verifier cannot reconstruct (the same reason every other audit write goes through this helper).
  // Under the establishment's tenant: the row is that establishment's journal.
  await asTenant(client, input.siteId, (tenant) =>
    insertAccessAuditRow(tenant, {
      id: randomUUID(),
      siteId: input.siteId,
      deviceId: input.deviceId,
      userId: input.userId,
      userIdAttested: 'attested',
      authoritativeUserId: input.userId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      emergency: false,
      reason: null,
      at: new Date(),
    }),
  )
}
