import type pg from 'pg'
import type { FacilityUserInfo } from '@kenelafia/api-contract'
import { mfaChallengeOwed } from '@kenelafia/api-contract'
import { hashToken, newToken } from '../../auth/auth.js'
import { withTenant } from '../../db/db.js'
import { requirePayloadKeyring } from '../../config.js'
import { decryptField, encryptField } from '../../crypto/payloadCrypto.js'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../../auth/loginLockout.js'
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../totp.js'
import {
  finishWebAuthnAuthentication,
  userHasWebAuthn,
  type AuthenticationResponseJSON,
} from '../webauthn.js'
import { auditMfa } from './audit.js'
import {
  ISSUER,
  MAX_TICKET_ATTEMPTS,
  TICKET_TTL_MS,
  lastCounterOf,
  lockKey,
  modeOf,
  readMfaRow,
  type MfaChallenge,
  type MfaDoor,
  type OpenChallenge,
  type Refusal,
} from './helpers.js'
import { workstationRemembered } from './trust.js'

/**
 * Second-factor gate before enrolling a workstation. Shared by both doors that mint a facility
 * session (`admitToFacility`) so they cannot drift apart.
 */
export async function gateSecondFactor(
  pool: pg.Pool,
  input: {
    siteId: string
    user: FacilityUserInfo
    deviceId: string
    deviceLabel?: string
    siteEnabled: boolean
    /** Facility-wide mandate: every account owes the factor. */
    mandatory?: boolean
    trustToken?: string
    door: MfaDoor
  },
): Promise<{ ok: true } | MfaChallenge> {
  const row = await readMfaRow(pool, input.siteId, input.user.userId)
  const totpEnrolled = row?.totp_enrolled_at != null
  const passkeyEnrolled = await userHasWebAuthn(pool, input.siteId, input.user.userId)
  // Passkey alone counts as enrolled — do not force TOTP setup.
  const enrolled = totpEnrolled || passkeyEnrolled
  if (!mfaChallengeOwed(input.siteEnabled, modeOf(row), enrolled, input.mandatory)) {
    return { ok: true }
  }

  if (
    input.trustToken &&
    (await workstationRemembered(
      pool,
      input.siteId,
      input.deviceId,
      input.user.userId,
      input.trustToken,
    ))
  ) {
    return { ok: true }
  }

  if (await isLoginLocked(pool, 'facility-mfa', input.siteId, lockKey(input.user.userId))) {
    return { ok: false, code: 'auth.mfa_locked' }
  }

  const purpose = enrolled ? 'verify' : 'enroll'
  const ticket = newToken()
  // First enroll still uses TOTP (passkey enroll needs a live person session + RP).
  const pendingSecret = enrolled ? null : generateTotpSecret()
  const keyring = requirePayloadKeyring()
  await withTenant(pool, input.siteId, async (client) => {
    await client.query(
      `DELETE FROM mfa_challenges WHERE site_id = $1 AND user_id = $2 AND expires_at <= now()`,
      [input.siteId, input.user.userId],
    )
    await client.query(
      `INSERT INTO mfa_challenges
         (ticket_hash, site_id, user_id, device_id, device_label, purpose, pending_secret_enc, door, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        hashToken(ticket),
        input.siteId,
        input.user.userId,
        input.deviceId,
        input.deviceLabel ?? null,
        purpose,
        pendingSecret ? encryptField(keyring, input.siteId, pendingSecret) : null,
        input.door,
        new Date(Date.now() + TICKET_TTL_MS),
      ],
    )
  })
  if (pendingSecret) {
    return {
      ok: false,
      code: 'auth.mfa_enrollment_required',
      mfaTicket: ticket,
      totpSecret: pendingSecret,
      otpauthUrl: otpauthUrl({
        secret: pendingSecret,
        accountName: input.user.username,
        issuer: ISSUER,
      }),
    }
  }
  return {
    ok: false,
    code: 'auth.mfa_required',
    mfaTicket: ticket,
    webauthnAvailable: passkeyEnrolled,
  }
}

/** Open challenge for a ticket, or null. Does not consume. */
export async function findOpenChallenge(pool: pg.Pool, ticket: string): Promise<OpenChallenge | null> {
  const ticketHash = hashToken(ticket)
  // Owner connection: the ticket names the tenant (`../../tenancy/rlsScope.ts`); later work is under that site.
  const { rows } = await pool.query<{
    site_id: string
    user_id: string
    device_id: string
    device_label: string | null
    purpose: 'verify' | 'enroll'
    door: MfaDoor
    pending_secret_enc: string | null
  }>(
    `SELECT site_id, user_id, device_id, device_label, purpose, door, pending_secret_enc
       FROM mfa_challenges WHERE ticket_hash = $1 AND expires_at > now()`,
    [ticketHash],
  )
  const row = rows[0]
  if (!row) return null
  return {
    ticketHash,
    siteId: row.site_id,
    userId: row.user_id,
    deviceId: row.device_id,
    deviceLabel: row.device_label ?? undefined,
    purpose: row.purpose,
    door: row.door,
    pendingSecretEnc: row.pending_secret_enc,
  }
}

export async function discardChallenge(pool: pg.Pool, challenge: OpenChallenge): Promise<void> {
  await withTenant(pool, challenge.siteId, (client) =>
    client.query(`DELETE FROM mfa_challenges WHERE site_id = $1 AND ticket_hash = $2`, [
      challenge.siteId,
      challenge.ticketHash,
    ]),
  )
}

/**
 * Verify a code and consume the ticket. `DELETE … RETURNING` with expiry, and
 * `totp_last_counter < n`, so concurrent races yield one success.
 */
export async function redeemChallenge(
  pool: pg.Pool,
  challenge: OpenChallenge,
  code: string,
): Promise<
  | { ok: true; user: FacilityUserInfo }
  | Refusal<
      'auth.mfa_invalid' | 'auth.mfa_ticket_invalid' | 'auth.mfa_attempts_exhausted' | 'auth.mfa_locked'
    >
> {
  const { siteId, userId } = challenge
  if (await isLoginLocked(pool, 'facility-mfa', siteId, lockKey(userId))) {
    await discardChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_locked' }
  }

  const keyring = requirePayloadKeyring()
  const row = await readMfaRow(pool, siteId, userId)
  const totpEnrolled = row?.totp_enrolled_at != null
  // State moved since issue (reset / other enroll) — ticket is stale.
  if (!row) {
    await discardChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_ticket_invalid' }
  }
  if (challenge.purpose === 'enroll' && totpEnrolled) {
    await discardChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_ticket_invalid' }
  }
  // Passkey-only verify: no TOTP secret — leave the ticket for WebAuthn.
  if (challenge.purpose === 'verify' && !totpEnrolled) {
    return { ok: false, code: 'auth.mfa_invalid' }
  }
  const secret =
    challenge.purpose === 'enroll'
      ? decryptField(keyring, siteId, challenge.pendingSecretEnc)
      : decryptField(keyring, siteId, row.totp_secret_enc)
  if (!secret) {
    await discardChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_ticket_invalid' }
  }

  const counter = verifyTotp(
    secret,
    code,
    Date.now(),
    challenge.purpose === 'enroll' ? null : lastCounterOf(row),
  )
  if (counter === null) {
    await recordLoginFailure(pool, 'facility-mfa', siteId, lockKey(userId))
    const spent = await withTenant(pool, siteId, (client) =>
      client.query<{ attempts: number }>(
        `UPDATE mfa_challenges SET attempts = attempts + 1
          WHERE site_id = $1 AND ticket_hash = $2 RETURNING attempts`,
        [siteId, challenge.ticketHash],
      ),
    )
    const attempts = spent.rows[0]?.attempts
    if (attempts === undefined) return { ok: false, code: 'auth.mfa_ticket_invalid' }
    if (attempts >= MAX_TICKET_ATTEMPTS) {
      await discardChallenge(pool, challenge)
      return { ok: false, code: 'auth.mfa_attempts_exhausted' }
    }
    return { ok: false, code: 'auth.mfa_invalid' }
  }

  const settled = await settleChallenge(pool, challenge, counter)
  if (!settled.ok) {
    if (settled.code === 'auth.mfa_invalid') {
      await recordLoginFailure(pool, 'facility-mfa', siteId, lockKey(userId))
    }
    return settled
  }
  await recordLoginSuccess(pool, 'facility-mfa', siteId, lockKey(userId))
  return settled
}

/**
 * Consume the ticket and advance state after a matched `counter` (one transaction). Exported so
 * races can be tested: `DELETE … RETURNING` with expiry; `totp_last_counter < n` refuses replay.
 */
export async function settleChallenge(
  pool: pg.Pool,
  challenge: OpenChallenge,
  counter: number,
): Promise<
  { ok: true; user: FacilityUserInfo } | Refusal<'auth.mfa_invalid' | 'auth.mfa_ticket_invalid'>
> {
  const { siteId, userId } = challenge
  const outcome = await withTenant(pool, siteId, async (client) => {
    const consumed = await client.query(
      `DELETE FROM mfa_challenges
        WHERE site_id = $1 AND ticket_hash = $2 AND expires_at > now() RETURNING ticket_hash`,
      [siteId, challenge.ticketHash],
    )
    if (consumed.rowCount === 0) return 'auth.mfa_ticket_invalid' as const
    if (challenge.purpose === 'enroll') {
      const enrolledNow = await client.query(
        `UPDATE facility_users
            SET totp_secret_enc = $3, totp_enrolled_at = now(), totp_last_counter = $4,
                totp_pending_secret_enc = NULL, totp_pending_at = NULL
          WHERE site_id = $1 AND user_id = $2 AND totp_enrolled_at IS NULL`,
        [siteId, userId, challenge.pendingSecretEnc, counter],
      )
      // Another enroll won the race.
      if (enrolledNow.rowCount === 0) return 'auth.mfa_ticket_invalid' as const
      await auditMfa(
        client,
        { siteId, actorUserId: userId, deviceId: challenge.deviceId },
        'mfa.enroll',
        userId,
      )
    } else {
      const advanced = await client.query(
        `UPDATE facility_users SET totp_last_counter = $3
          WHERE site_id = $1 AND user_id = $2 AND totp_enrolled_at IS NOT NULL
            AND (totp_last_counter IS NULL OR totp_last_counter < $3)`,
        [siteId, userId, counter],
      )
      // Concurrent redeem of the same step — replay.
      if (advanced.rowCount === 0) return 'auth.mfa_invalid' as const
    }
    const found = await client.query<{ user_id: string; name: string; username: string; role: string }>(
      `SELECT user_id, name, username, role FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
    return found.rows[0] ?? ('auth.mfa_ticket_invalid' as const)
  })
  if (typeof outcome === 'string') return { ok: false, code: outcome }
  return {
    ok: true,
    user: {
      userId: outcome.user_id,
      name: outcome.name,
      username: outcome.username,
      role: outcome.role,
    },
  }
}

/**
 * Finish a verify ticket with WebAuthn. Enroll tickets still require TOTP.
 */
export async function redeemChallengeWithWebAuthn(
  pool: pg.Pool,
  challenge: OpenChallenge,
  input: { challenge: string; response: AuthenticationResponseJSON },
): Promise<
  | { ok: true; user: FacilityUserInfo }
  | Refusal<
      | 'auth.mfa_invalid'
      | 'auth.mfa_ticket_invalid'
      | 'auth.mfa_attempts_exhausted'
      | 'auth.mfa_locked'
      | 'auth.webauthn_failed'
      | 'auth.webauthn_unavailable'
    >
> {
  const { siteId, userId } = challenge
  if (challenge.purpose !== 'verify') {
    return { ok: false, code: 'auth.webauthn_failed' }
  }
  if (await isLoginLocked(pool, 'facility-mfa', siteId, lockKey(userId))) {
    await discardChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_locked' }
  }
  if (!(await userHasWebAuthn(pool, siteId, userId))) {
    return { ok: false, code: 'auth.webauthn_failed' }
  }

  const verified = await finishWebAuthnAuthentication(pool, {
    siteId,
    userId,
    response: input.response,
    challenge: input.challenge,
  })
  if (!verified.ok) {
    await recordLoginFailure(pool, 'facility-mfa', siteId, lockKey(userId))
    const spent = await withTenant(pool, siteId, (client) =>
      client.query<{ attempts: number }>(
        `UPDATE mfa_challenges SET attempts = attempts + 1
          WHERE site_id = $1 AND ticket_hash = $2 RETURNING attempts`,
        [siteId, challenge.ticketHash],
      ),
    )
    const attempts = spent.rows[0]?.attempts
    if (attempts === undefined) return { ok: false, code: 'auth.mfa_ticket_invalid' }
    if (attempts >= MAX_TICKET_ATTEMPTS) {
      await discardChallenge(pool, challenge)
      return { ok: false, code: 'auth.mfa_attempts_exhausted' }
    }
    return { ok: false, code: verified.code }
  }

  const settled = await settleChallengeAfterWebAuthn(pool, challenge)
  if (!settled.ok) return settled
  await recordLoginSuccess(pool, 'facility-mfa', siteId, lockKey(userId))
  return settled
}

/** Consume a verify ticket after a passkey assertion (no TOTP counter). */
async function settleChallengeAfterWebAuthn(
  pool: pg.Pool,
  challenge: OpenChallenge,
): Promise<{ ok: true; user: FacilityUserInfo } | Refusal<'auth.mfa_ticket_invalid'>> {
  const { siteId, userId } = challenge
  const outcome = await withTenant(pool, siteId, async (client) => {
    const consumed = await client.query(
      `DELETE FROM mfa_challenges
        WHERE site_id = $1 AND ticket_hash = $2 AND expires_at > now() RETURNING ticket_hash`,
      [siteId, challenge.ticketHash],
    )
    if (consumed.rowCount === 0) return 'auth.mfa_ticket_invalid' as const
    await auditMfa(
      client,
      { siteId, actorUserId: userId, deviceId: challenge.deviceId },
      'mfa.verify-webauthn',
      userId,
    )
    const found = await client.query<{
      user_id: string
      name: string
      username: string
      role: string
    }>(`SELECT user_id, name, username, role FROM facility_users WHERE site_id = $1 AND user_id = $2`, [
      siteId,
      userId,
    ])
    return found.rows[0] ?? ('auth.mfa_ticket_invalid' as const)
  })
  if (typeof outcome === 'string') return { ok: false, code: outcome }
  return {
    ok: true,
    user: {
      userId: outcome.user_id,
      name: outcome.name,
      username: outcome.username,
      role: outcome.role,
    },
  }
}
