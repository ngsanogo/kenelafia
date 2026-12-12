import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type { PasswordHash } from '@kenelafia/api-contract'
import { parsePasswordHash } from '@kenelafia/api-contract'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'
import { asTenant, isUniqueViolation, withTenant, withTransaction } from '../../db/db.js'

/** Live session epoch for a facility user. Missing row → 0 (mint still seals `sv`). */
export async function readFacilitySessionEpoch(
  pool: pg.Pool,
  siteId: string,
  userId: string,
): Promise<number> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ session_epoch: number }>(
      `SELECT session_epoch FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    ),
  )
  return rows[0]?.session_epoch ?? 0
}

/** Invalidate every outstanding person JWT for this facility user. */
async function bumpFacilitySessionEpoch(pool: pg.Pool, siteId: string, userId: string): Promise<void> {
  await withTenant(pool, siteId, (client) =>
    client.query(
      `UPDATE facility_users SET session_epoch = session_epoch + 1, updated_at = now()
       WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    ),
  )
}

/** The server accepted this person's password: the last sign-in the roster shows (ADR 0004). */
export async function recordSignIn(pool: pg.Pool, siteId: string, userId: string): Promise<void> {
  await withTenant(pool, siteId, (client) =>
    client.query(
      `UPDATE facility_users SET last_successful_login_at = now() WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    ),
  )
}

/**
 * Give an idle account its access back, with the same password and the same key: its delay starts
 * again now (ADR 0004). Journalled in the same transaction. Does nothing to a deactivated account
 * or one past its last day: each of those is undone where it was done.
 */
export async function reopenIdleAccount(
  pool: pg.Pool,
  input: {
    siteId: string
    actorUserId: string
    deviceId: string
    sessionId: string | null
    userId: string
  },
): Promise<{ ok: true } | { ok: false; code: 'user.not_found' }> {
  return withTenant(pool, input.siteId, async (client) => {
    const reopened = await client.query(
      `UPDATE facility_users SET idle_clock_started_at = now() WHERE site_id = $1 AND user_id = $2`,
      [input.siteId, input.userId],
    )
    if (reopened.rowCount === 0) return { ok: false, code: 'user.not_found' }
    const journalled = await insertAccessAuditRow(client, {
      id: randomUUID(),
      siteId: input.siteId,
      deviceId: input.deviceId,
      userId: input.actorUserId,
      userIdAttested: 'attested',
      authoritativeUserId: input.actorUserId,
      action: 'account.reopen',
      targetType: 'User',
      targetId: input.userId,
      emergency: false,
      reason: null,
      at: new Date(),
      actorKind: 'user',
      sessionId: input.sessionId,
    })
    // Giving access back without a trace is refused, not done: throwing rolls the update back.
    if (!journalled) throw new Error('account reopening audit row was not written')
    return { ok: true }
  })
}

export async function upsertFacilityUser(
  pool: pg.Pool,
  siteId: string,
  input: {
    userId: string
    username: string
    name: string
    role: string
    passwordHash: PasswordHash
    /** False when somebody else writes this account: see the workplace below. */
    bySelf: boolean
  },
): Promise<{ ok: true } | { ok: false; code: 'user.username_taken' }> {
  // Defense in depth: even if a caller bypasses the route gate, refuse to persist a hash
  // that fails the contract floor. Fail-closed — never store a downgraded KDF.
  const passwordHash = parsePasswordHash(input.passwordHash)
  if (!passwordHash) {
    throw new Error('refusing to store passwordHash that fails parsePasswordHash')
  }
  // Runs under the tenant role (RLS): WITH CHECK rejects any attempt to write
  // credentials into another facility. Any credential write bumps session_epoch so a stolen
  // person JWT dies immediately — including admin resets of someone else's password.
  const sealed = JSON.stringify(passwordHash)
  try {
    await withTransaction(pool, async (client) => {
      const passwordMoved = await asTenant(client, siteId, async (tenant) => {
        const stored = await tenant.query<{ same: boolean }>(
          `SELECT password_hash = $3::jsonb AS same FROM facility_users
            WHERE site_id = $1 AND user_id = $2 FOR UPDATE`,
          [siteId, input.userId, sealed],
        )
        await tenant.query(
          `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash, session_epoch)
     VALUES ($1, $2, $3, $4, $5, $6, 0)
     ON CONFLICT (site_id, user_id) DO UPDATE SET
       username = EXCLUDED.username,
       name = EXCLUDED.name,
       role = EXCLUDED.role,
       password_hash = EXCLUDED.password_hash,
       session_epoch = facility_users.session_epoch + 1,
       updated_at = now()`,
          [
            siteId,
            input.userId,
            input.username.trim().toLowerCase(),
            input.name.trim(),
            input.role,
            sealed,
          ],
        )
        return stored.rows[0]?.same === false
      })
      // A password somebody else chose is known to somebody else: until the person confirms this
      // workplace again from their own account, it no longer speaks for that account (ADR 0014).
      if (passwordMoved && !input.bySelf) {
        await client.query(
          `UPDATE person_memberships SET status = 'invited'
            WHERE site_id = $1 AND facility_user_id = $2 AND status = 'active'`,
          [siteId, input.userId],
        )
      }
    })
  } catch (err) {
    // Another account of this facility already holds the identifier — typically created on
    // another workstation. An expected outcome with a name of its own, not a server fault.
    if (isUniqueViolation(err, 'idx_facility_users_site_username')) {
      return { ok: false, code: 'user.username_taken' }
    }
    throw err
  }
  return { ok: true }
}

/**
 * Server-side logout: bump the person's session epoch so every outstanding person JWT
 * for this facility user fails on the next gated request. The device bearer is left alone — the
 * workstation stays enrolled; only the person proof is cut.
 */
export async function facilityLogoutPerson(
  pool: pg.Pool,
  siteId: string,
  userId: string,
): Promise<void> {
  await bumpFacilitySessionEpoch(pool, siteId, userId)
}

/**
 * The role a facility user currently holds, or `undefined` when no such account exists yet.
 *
 * Used by the self-service branch of the user-upsert route to compare a caller's requested role
 * against the STORED one (never the body), so self-service cannot become self-promotion. Runs under
 * the tenant role so RLS is a second guarantee that a caller only ever reads its own site's rows.
 */
export async function readFacilityUserRole(
  pool: pg.Pool,
  siteId: string,
  userId: string,
): Promise<string | undefined> {
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{ role: string }>(
      'SELECT role FROM facility_users WHERE site_id = $1 AND user_id = $2',
      [siteId, userId],
    )
    return rows[0]?.role
  })
}

/**
 * The platform's note of whom it provisioned: the person, not a second password or role.
 * The caller is the owner. The tenant role holds nothing on this table.
 */
export async function insertBootstrapNote(
  client: pg.PoolClient,
  siteId: string,
  admin: { userId: string; username: string; name: string },
): Promise<void> {
  await client.query(
    `INSERT INTO site_bootstrap_admins (site_id, admin_user_id, name, username)
     VALUES ($1, $2, $3, $4)`,
    [siteId, admin.userId, admin.name, admin.username],
  )
}

/**
 * Platform provisioning path: the FIRST administrator of a brand-new site. The caller holds the
 * operator's transaction and runs this under the new site's tenant (`asTenant`), so the account
 * row is checked by RLS like every other.
 */
/**
 * The first administrator: the platform's note, then the account under the tenant.
 * `after` runs in that tenant, for a side row the demo grants itself.
 */
export async function provisionFirstAdministrator(
  client: pg.PoolClient,
  siteId: string,
  admin: {
    userId: string
    username: string
    name: string
    role: string
    passwordHash: unknown
  },
  after?: (tenant: pg.PoolClient) => Promise<void>,
): Promise<void> {
  await insertBootstrapNote(client, siteId, admin)
  await asTenant(client, siteId, async (tenant) => {
    await insertFacilityUserFromBootstrap(tenant, siteId, admin)
    if (after) await after(tenant)
  })
}

export async function insertFacilityUserFromBootstrap(
  client: pg.PoolClient,
  siteId: string,
  admin: {
    userId: string
    username: string
    name: string
    role: string
    passwordHash: unknown
  },
): Promise<void> {
  await client.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [siteId, admin.userId, admin.username, admin.name, admin.role, admin.passwordHash],
  )
}
