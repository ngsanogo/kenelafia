import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { withTenant } from '../../db/db.js'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'
import { recordLoginSuccess } from '../../auth/loginLockout.js'

/** Access-journal row for an MFA act — ids and action only, never a secret or code. */
export async function auditMfa(
  client: pg.PoolClient,
  actor: { siteId: string; actorUserId: string; deviceId: string; attested?: boolean },
  action: string,
  targetUserId: string,
  target?: { type: 'User' | 'Device'; id: string },
): Promise<void> {
  const resolved = target ?? { type: 'User' as const, id: targetUserId }
  const attested = actor.attested ?? true
  const stored = await insertAccessAuditRow(client, {
    id: randomUUID(),
    siteId: actor.siteId,
    deviceId: actor.deviceId,
    userId: actor.actorUserId,
    userIdAttested: attested ? 'attested' : 'unbound',
    authoritativeUserId: attested ? actor.actorUserId : null,
    action,
    targetType: resolved.type,
    targetId: resolved.id,
    emergency: false,
    reason: null,
    at: new Date(),
  })
  // Security act without a journal row is refused, not done.
  if (!stored) throw new Error('mfa audit row was not written')
}

/**
 * Journal a completed account-door entry (same row as unchallenged `enterEstablishment`) and clear
 * the account-password lockout.
 */
export async function auditCompletedEntry(
  pool: pg.Pool,
  input: { siteId: string; userId: string; deviceId: string },
): Promise<void> {
  await withTenant(pool, input.siteId, (client) =>
    auditMfa(
      client,
      { siteId: input.siteId, actorUserId: input.userId, deviceId: input.deviceId },
      'ecosystem.enter',
      input.userId,
      { type: 'Device', id: input.deviceId },
    ),
  )
  const { rows } = await pool.query<{ login: string }>(
    `SELECT p.login
     FROM person_memberships m
     JOIN persons p ON p.id = m.person_id
     WHERE m.site_id = $1 AND m.facility_user_id = $2 AND m.status = 'active'`,
    [input.siteId, input.userId],
  )
  const login = rows[0]?.login
  if (login) await recordLoginSuccess(pool, 'ecosystem', '', login)
}

/** Clear password lockout once password and MFA both succeeded. */
export async function recordProvenSignIn(
  pool: pg.Pool,
  siteId: string,
  username: string,
): Promise<void> {
  await recordLoginSuccess(pool, 'facility', siteId, username.trim().toLowerCase())
}
