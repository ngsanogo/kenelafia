import type pg from 'pg'
import { hashToken, newToken, verifyTokenHash } from '../../auth/auth.js'
import { withTenant } from '../../db/db.js'
import { MAX_MFA_TOKEN_LENGTH } from './helpers.js'

/** Fresh remember-me secret (hash only stored); device row must exist. */
export async function rememberWorkstation(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
  userId: string,
): Promise<string> {
  return withTenant(pool, siteId, (client) => storeTrust(client, siteId, deviceId, userId))
}

export async function storeTrust(
  client: pg.PoolClient,
  siteId: string,
  deviceId: string,
  userId: string,
): Promise<string> {
  const token = newToken()
  await client.query(
    `INSERT INTO device_mfa_trust (site_id, device_id, user_id, token_hash, verified_at, last_used_at)
     VALUES ($1, $2, $3, $4, now(), NULL)
     ON CONFLICT (site_id, device_id, user_id)
       DO UPDATE SET token_hash = EXCLUDED.token_hash, verified_at = now(), last_used_at = NULL`,
    [siteId, deviceId, userId, hashToken(token)],
  )
  return token
}

export async function workstationRemembered(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
  userId: string,
  token: string,
): Promise<boolean> {
  if (token.length > MAX_MFA_TOKEN_LENGTH) return false
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{ token_hash: string }>(
      `SELECT token_hash FROM device_mfa_trust WHERE site_id = $1 AND device_id = $2 AND user_id = $3`,
      [siteId, deviceId, userId],
    )
    const stored = rows[0]?.token_hash
    if (!stored || !verifyTokenHash(token, stored)) return false
    await client.query(
      `UPDATE device_mfa_trust SET last_used_at = now()
        WHERE site_id = $1 AND device_id = $2 AND user_id = $3`,
      [siteId, deviceId, userId],
    )
    return true
  })
}

export async function clearSecondFactor(
  client: pg.PoolClient,
  siteId: string,
  userId: string,
): Promise<boolean> {
  const cleared = await client.query(
    `UPDATE facility_users
        SET totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_counter = NULL,
            totp_pending_secret_enc = NULL, totp_pending_at = NULL
      WHERE site_id = $1 AND user_id = $2`,
    [siteId, userId],
  )
  if (cleared.rowCount === 0) return false
  await client.query(`DELETE FROM device_mfa_trust WHERE site_id = $1 AND user_id = $2`, [
    siteId,
    userId,
  ])
  await client.query(`DELETE FROM mfa_challenges WHERE site_id = $1 AND user_id = $2`, [siteId, userId])
  // Passkeys are part of the same second factor.
  await client.query(`DELETE FROM facility_webauthn_credentials WHERE site_id = $1 AND user_id = $2`, [
    siteId,
    userId,
  ])
  await client.query(`DELETE FROM facility_webauthn_challenges WHERE site_id = $1 AND user_id = $2`, [
    siteId,
    userId,
  ])
  return true
}
