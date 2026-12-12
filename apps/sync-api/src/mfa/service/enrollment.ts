import type pg from 'pg'
import type { MfaMode, MfaRequirement } from '@kenelafia/api-contract'
import { isMfaMode, mfaRequirement } from '@kenelafia/api-contract'
import { withTenant } from '../../db/db.js'
import { requirePayloadKeyring } from '../../config.js'
import { decryptField, encryptField } from '../../crypto/payloadCrypto.js'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../../auth/loginLockout.js'
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../totp.js'
import { finishWebAuthnAuthentication, userHasWebAuthn, type PasskeyAnswer } from '../webauthn.js'
import { auditMfa } from './audit.js'
import {
  ISSUER,
  SETUP_TTL_MS,
  lastCounterOf,
  lockKey,
  modeOf,
  readMfaRow,
  type MfaRow,
  type Refusal,
} from './helpers.js'
import { clearSecondFactor, storeTrust } from './trust.js'

export async function readOwnMfaStatus(
  pool: pg.Pool,
  siteId: string,
  userId: string,
  siteEnabled: boolean,
  mandatory = false,
): Promise<
  | { ok: true; enrolled: boolean; mfaMode: MfaMode; requiredBy: MfaRequirement }
  | Refusal<'user.not_found'>
> {
  const row = await readMfaRow(pool, siteId, userId)
  if (!row) return { ok: false, code: 'user.not_found' }
  const mode = modeOf(row)
  return {
    ok: true,
    enrolled: row.totp_enrolled_at != null,
    mfaMode: mode,
    requiredBy: mfaRequirement(siteEnabled, mode, mandatory),
  }
}

/** Prove the current secret and advance its counter (wrong codes count toward lockout). */
async function proveCurrentSecret(
  pool: pg.Pool,
  siteId: string,
  userId: string,
  row: MfaRow,
  code: string | undefined,
): Promise<{ ok: true } | Refusal<'auth.mfa_invalid' | 'auth.mfa_locked'>> {
  if (await isLoginLocked(pool, 'facility-mfa', siteId, lockKey(userId))) {
    return { ok: false, code: 'auth.mfa_locked' }
  }
  const secret = decryptField(requirePayloadKeyring(), siteId, row.totp_secret_enc)
  const counter = secret && code ? verifyTotp(secret, code, Date.now(), lastCounterOf(row)) : null
  const advanced =
    counter === null
      ? null
      : await withTenant(pool, siteId, (client) =>
          client.query(
            `UPDATE facility_users SET totp_last_counter = $3
              WHERE site_id = $1 AND user_id = $2 AND totp_enrolled_at IS NOT NULL
                AND (totp_last_counter IS NULL OR totp_last_counter < $3)`,
            [siteId, userId, counter],
          ),
        )
  if (!advanced || advanced.rowCount === 0) {
    await recordLoginFailure(pool, 'facility-mfa', siteId, lockKey(userId))
    return { ok: false, code: 'auth.mfa_invalid' }
  }
  await recordLoginSuccess(pool, 'facility-mfa', siteId, lockKey(userId))
  return { ok: true }
}

/** The second factor a person holds, shown again: a code of their app, or an answer of their passkey. */
export interface SecondFactorProof {
  currentCode?: string
  webauthn?: PasskeyAnswer
}

type ProofRefusal = Refusal<
  | 'user.not_found'
  | 'auth.mfa_invalid'
  | 'auth.mfa_locked'
  | 'auth.webauthn_failed'
  | 'auth.webauthn_unavailable'
>

async function provePasskey(
  pool: pg.Pool,
  siteId: string,
  userId: string,
  answer: PasskeyAnswer,
): Promise<{ ok: true } | ProofRefusal> {
  if (await isLoginLocked(pool, 'facility-mfa', siteId, lockKey(userId))) {
    return { ok: false, code: 'auth.mfa_locked' }
  }
  const verified = await finishWebAuthnAuthentication(pool, { siteId, userId, ...answer })
  if (!verified.ok) {
    await recordLoginFailure(pool, 'facility-mfa', siteId, lockKey(userId))
    return verified
  }
  await recordLoginSuccess(pool, 'facility-mfa', siteId, lockKey(userId))
  return { ok: true }
}

/**
 * Whoever holds a second factor shows it before any of theirs changes, so an open session, or the
 * password with it, can neither replace it, remove it, nor put another beside it. Someone who holds
 * none has nothing to show.
 */
export async function proveSecondFactor(
  pool: pg.Pool,
  input: { siteId: string; userId: string; proof: SecondFactorProof },
): Promise<{ ok: true } | ProofRefusal> {
  const { siteId, userId, proof } = input
  const row = await readMfaRow(pool, siteId, userId)
  if (!row) return { ok: false, code: 'user.not_found' }
  const holdsPasskey = await userHasWebAuthn(pool, siteId, userId)
  if (proof.webauthn && holdsPasskey) return provePasskey(pool, siteId, userId, proof.webauthn)
  if (row.totp_enrolled_at != null) {
    return proveCurrentSecret(pool, siteId, userId, row, proof.currentCode)
  }
  return holdsPasskey ? { ok: false, code: 'auth.mfa_invalid' } : { ok: true }
}

/** Start or rotate self-service TOTP. Candidate stays pending until confirmed. */
export async function startOwnEnrollment(
  pool: pg.Pool,
  input: { siteId: string; userId: string; proof: SecondFactorProof },
): Promise<{ ok: true; totpSecret: string; otpauthUrl: string; expiresAt: Date } | ProofRefusal> {
  const proven = await proveSecondFactor(pool, input)
  if (!proven.ok) return proven
  const secret = generateTotpSecret()
  const keyring = requirePayloadKeyring()
  const username = await withTenant(pool, input.siteId, async (client) => {
    const updated = await client.query<{ username: string }>(
      `UPDATE facility_users SET totp_pending_secret_enc = $3, totp_pending_at = now()
        WHERE site_id = $1 AND user_id = $2
        RETURNING username`,
      [input.siteId, input.userId, encryptField(keyring, input.siteId, secret)],
    )
    return updated.rows[0]?.username
  })
  if (!username) return { ok: false, code: 'user.not_found' }
  return {
    ok: true,
    totpSecret: secret,
    otpauthUrl: otpauthUrl({ secret, accountName: username, issuer: ISSUER }),
    expiresAt: new Date(Date.now() + SETUP_TTL_MS),
  }
}

/**
 * Promote the pending secret after a matching code. Forgets prior remember-me tokens; remembers
 * this workstation.
 */
export async function confirmOwnEnrollment(
  pool: pg.Pool,
  input: { siteId: string; userId: string; deviceId: string; code: string },
): Promise<
  | { ok: true; mfaTrustToken: string }
  | Refusal<'user.not_found' | 'auth.mfa_invalid' | 'auth.mfa_locked' | 'mfa.setup_expired'>
> {
  const { siteId, userId } = input
  const row = await readMfaRow(pool, siteId, userId)
  if (!row) return { ok: false, code: 'user.not_found' }
  if (await isLoginLocked(pool, 'facility-mfa', siteId, lockKey(userId))) {
    return { ok: false, code: 'auth.mfa_locked' }
  }
  const pendingAt = row.totp_pending_at?.getTime()
  if (!row.totp_pending_secret_enc || pendingAt === undefined || Date.now() - pendingAt > SETUP_TTL_MS) {
    return { ok: false, code: 'mfa.setup_expired' }
  }
  const candidate = decryptField(requirePayloadKeyring(), siteId, row.totp_pending_secret_enc)
  const counter = candidate ? verifyTotp(candidate, input.code) : null
  if (counter === null) {
    await recordLoginFailure(pool, 'facility-mfa', siteId, lockKey(userId))
    return { ok: false, code: 'auth.mfa_invalid' }
  }
  const wasEnrolled = row.totp_enrolled_at != null
  const token = await withTenant(pool, siteId, async (client) => {
    // CAS on the candidate we checked — a newer setup wins and this confirm is a no-op.
    const promoted = await client.query(
      `UPDATE facility_users
          SET totp_secret_enc = totp_pending_secret_enc, totp_enrolled_at = now(),
              totp_last_counter = $3, totp_pending_secret_enc = NULL, totp_pending_at = NULL
        WHERE site_id = $1 AND user_id = $2 AND totp_pending_secret_enc = $4`,
      [siteId, userId, counter, row.totp_pending_secret_enc],
    )
    if (promoted.rowCount === 0) return null
    await client.query(`DELETE FROM device_mfa_trust WHERE site_id = $1 AND user_id = $2`, [
      siteId,
      userId,
    ])
    await client.query(`DELETE FROM mfa_challenges WHERE site_id = $1 AND user_id = $2`, [
      siteId,
      userId,
    ])
    await auditMfa(
      client,
      { siteId, actorUserId: userId, deviceId: input.deviceId },
      wasEnrolled ? 'mfa.rotate' : 'mfa.enroll',
      userId,
    )
    return storeTrust(client, siteId, input.deviceId, userId)
  })
  if (!token) return { ok: false, code: 'mfa.setup_expired' }
  await recordLoginSuccess(pool, 'facility-mfa', siteId, lockKey(userId))
  return { ok: true, mfaTrustToken: token }
}

/**
 * Self-disable MFA. Refused while site/admin requires it; needs a valid code so an open session
 * alone cannot strip the factor.
 */
export async function disableOwnMfa(
  pool: pg.Pool,
  input: {
    siteId: string
    userId: string
    deviceId: string
    siteEnabled: boolean
    mandatory?: boolean
    code: string
  },
): Promise<
  | { ok: true }
  | Refusal<
      | 'user.not_found'
      | 'security.mfa_site_required'
      | 'security.mfa_admin_required'
      | 'mfa.not_enrolled'
      | 'auth.mfa_invalid'
      | 'auth.mfa_locked'
    >
> {
  const { siteId, userId } = input
  const row = await readMfaRow(pool, siteId, userId)
  if (!row) return { ok: false, code: 'user.not_found' }
  const requiredBy = mfaRequirement(input.siteEnabled, modeOf(row), input.mandatory)
  if (requiredBy === 'site') return { ok: false, code: 'security.mfa_site_required' }
  if (requiredBy === 'administrator') return { ok: false, code: 'security.mfa_admin_required' }
  if (row.totp_enrolled_at == null) return { ok: false, code: 'mfa.not_enrolled' }
  const proven = await proveCurrentSecret(pool, siteId, userId, row, input.code)
  if (!proven.ok) return proven
  await withTenant(pool, siteId, async (client) => {
    await clearSecondFactor(client, siteId, userId)
    await auditMfa(
      client,
      { siteId, actorUserId: userId, deviceId: input.deviceId },
      'mfa.disable',
      userId,
    )
  })
  return { ok: true }
}

/**
 * Remove one of the person's own passkeys. The last second factor stays while the facility or an
 * administrator requires one: without it, the next sign-in would set up a new one on the password
 * alone.
 */
export async function removeOwnPasskey(
  pool: pg.Pool,
  input: {
    siteId: string
    userId: string
    deviceId: string
    credentialId: string
    siteEnabled: boolean
    mandatory?: boolean
    proof: SecondFactorProof
  },
): Promise<
  { ok: true } | ProofRefusal | Refusal<'security.mfa_site_required' | 'security.mfa_admin_required'>
> {
  const { siteId, userId } = input
  const proven = await proveSecondFactor(pool, input)
  if (!proven.ok) return proven
  const refusal = await withTenant(pool, siteId, async (client) => {
    // Locked, so two removals at once cannot each take the other for what is left.
    const account = await client.query<{ mfa_mode: string; totp_enrolled_at: Date | null }>(
      `SELECT mfa_mode, totp_enrolled_at FROM facility_users
        WHERE site_id = $1 AND user_id = $2 FOR UPDATE`,
      [siteId, userId],
    )
    const { rows: held } = await client.query<{ credential_id: string }>(
      `SELECT credential_id FROM facility_webauthn_credentials WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
    const row = account.rows[0]
    if (!row || !held.some((passkey) => passkey.credential_id === input.credentialId)) {
      return 'auth.webauthn_failed' as const
    }
    if (held.length === 1 && row.totp_enrolled_at == null) {
      const mode = isMfaMode(row.mfa_mode) ? row.mfa_mode : 'inherit'
      const requiredBy = mfaRequirement(input.siteEnabled, mode, input.mandatory)
      if (requiredBy === 'site') return 'security.mfa_site_required' as const
      if (requiredBy === 'administrator') return 'security.mfa_admin_required' as const
      await clearSecondFactor(client, siteId, userId)
    } else {
      await client.query(
        `DELETE FROM facility_webauthn_credentials
          WHERE site_id = $1 AND user_id = $2 AND credential_id = $3`,
        [siteId, userId, input.credentialId],
      )
    }
    await auditMfa(
      client,
      { siteId, actorUserId: userId, deviceId: input.deviceId },
      'mfa.passkey-remove',
      userId,
    )
    return null
  })
  return refusal ? { ok: false, code: refusal } : { ok: true }
}
