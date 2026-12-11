/**
 * TOTP MFA for the platform operator door (parity with `../ecosystem/mfa.ts`).
 *
 * Cross-tenant authority must not rest on a password alone. When
 * `PLATFORM_OPERATOR_MFA_REQUIRED` is on (default), password proof opens a challenge — enroll on
 * first login, verify thereafter — and only `/platform/mfa/complete` mints the session.
 *
 * Secrets use the facility AES-GCM envelope under synthetic site `platform`. Wrong codes hit
 * `platform-mfa` lockout; password lockout clears only after full proof.
 */
import type pg from 'pg'
import type { PlatformLoginResponse, ProblemCode } from '@kenelafia/api-contract'
import { MFA_TOKEN_MAX_LENGTH } from '@kenelafia/api-contract'
import { hashToken, newToken } from '../auth/auth.js'
import { requirePayloadKeyring } from '../config.js'
import { withTransaction } from '../db/db.js'
import { decryptField, encryptField } from '../crypto/payloadCrypto.js'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../auth/loginLockout.js'
import { writePlatformAudit } from './audit.js'
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../mfa/totp.js'
import { MAX_TICKET_ATTEMPTS } from '../mfa/service.js'
import { sessionExpiry } from './auth.js'

/** Synthetic site id for field envelopes on the platform plane. */
export const PLATFORM_CRYPTO_SITE = 'platform'
const PLATFORM_LOCK_SITE = ''
const TICKET_TTL_MS = 5 * 60 * 1000
const ISSUER = 'Kenelafia Platform'
const LOCK_SCOPE = 'platform-mfa' as const

type Refusal<C extends ProblemCode = ProblemCode> = { ok: false; code: C }

interface OperatorMfaRow {
  id: string
  username: string
  totp_secret_enc: string | null
  totp_last_counter: string | null
  totp_enrolled_at: Date | null
}

interface OpenPlatformChallenge {
  ticketHash: string
  operatorId: string
  purpose: 'verify' | 'enroll'
  pendingSecretEnc: string | null
}

export type PlatformMfaGate =
  | { ok: true }
  | {
      ok: false
      code: 'auth.mfa_required' | 'auth.mfa_enrollment_required' | 'auth.mfa_locked'
      mfaTicket?: string
      totpSecret?: string
      otpauthUrl?: string
    }

/**
 * Fail-closed: unset / empty / anything other than an explicit false-y token means MFA is owed.
 * Tests and `pnpm dev` may set `PLATFORM_OPERATOR_MFA_REQUIRED=false`.
 */
function platformOperatorMfaRequired(): boolean {
  const raw = process.env.PLATFORM_OPERATOR_MFA_REQUIRED?.trim().toLowerCase()
  if (raw === undefined || raw === '') return true
  return !(raw === '0' || raw === 'false' || raw === 'no' || raw === 'off')
}

/**
 * Boot check: a production process, the demo stack included, must not start with the operator MFA
 * switch off. Only tests and `pnpm dev` may turn it off.
 */
export function assertPlatformOperatorMfaConfig(): void {
  const raw = process.env.PLATFORM_OPERATOR_MFA_REQUIRED?.trim() ?? ''
  if (raw !== '' && !['true', 'false', '0', '1', 'yes', 'no', 'on', 'off'].includes(raw.toLowerCase())) {
    throw new Error(
      `PLATFORM_OPERATOR_MFA_REQUIRED must be a boolean token when set (got ${JSON.stringify(raw)}).`,
    )
  }
  if (!platformOperatorMfaRequired() && process.env.NODE_ENV === 'production') {
    throw new Error(
      'PLATFORM_OPERATOR_MFA_REQUIRED=false is refused when NODE_ENV=production: ' +
        'the platform operator door must not rest on a password alone on a patient-facing host.',
    )
  }
}

function lastCounterOf(row: OperatorMfaRow): number | null {
  if (row.totp_last_counter === null || row.totp_last_counter === undefined) return null
  const n = Number(row.totp_last_counter)
  return Number.isFinite(n) ? n : null
}

async function readOperatorMfa(pool: pg.Pool, operatorId: string): Promise<OperatorMfaRow | null> {
  const { rows } = await pool.query<OperatorMfaRow>(
    `SELECT id, username, totp_secret_enc, totp_last_counter::text AS totp_last_counter,
            totp_enrolled_at
     FROM platform_operators WHERE id = $1`,
    [operatorId],
  )
  return rows[0] ?? null
}

/**
 * After a successful password proof: skip when MFA is not required and nothing is enrolled;
 * otherwise open enroll or verify. Does not mint a session.
 */
export async function gatePlatformOperatorMfa(
  pool: pg.Pool,
  operatorId: string,
): Promise<PlatformMfaGate> {
  const row = await readOperatorMfa(pool, operatorId)
  if (!row) return { ok: false, code: 'auth.mfa_locked' }
  const enrolled = row.totp_enrolled_at != null && row.totp_secret_enc != null
  if (!platformOperatorMfaRequired() && !enrolled) return { ok: true }

  if (await isLoginLocked(pool, LOCK_SCOPE, PLATFORM_LOCK_SITE, operatorId)) {
    return { ok: false, code: 'auth.mfa_locked' }
  }

  await pool.query(
    `DELETE FROM platform_operator_mfa_challenges WHERE operator_id = $1 AND expires_at <= now()`,
    [operatorId],
  )

  const purpose = enrolled ? 'verify' : 'enroll'
  const ticket = newToken()
  const pendingSecret = enrolled ? null : generateTotpSecret()
  await pool.query(
    `INSERT INTO platform_operator_mfa_challenges
       (ticket_hash, operator_id, purpose, pending_secret_enc, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      hashToken(ticket),
      operatorId,
      purpose,
      pendingSecret ? encryptField(requirePayloadKeyring(), PLATFORM_CRYPTO_SITE, pendingSecret) : null,
      new Date(Date.now() + TICKET_TTL_MS),
    ],
  )

  if (pendingSecret) {
    return {
      ok: false,
      code: 'auth.mfa_enrollment_required',
      mfaTicket: ticket,
      totpSecret: pendingSecret,
      otpauthUrl: otpauthUrl({ secret: pendingSecret, accountName: row.username, issuer: ISSUER }),
    }
  }
  return { ok: false, code: 'auth.mfa_required', mfaTicket: ticket }
}

async function findPlatformChallenge(
  pool: pg.Pool,
  ticket: string,
): Promise<OpenPlatformChallenge | null> {
  if (ticket.length === 0 || ticket.length > MFA_TOKEN_MAX_LENGTH) return null
  const ticketHash = hashToken(ticket)
  const { rows } = await pool.query<{
    operator_id: string
    purpose: 'verify' | 'enroll'
    pending_secret_enc: string | null
  }>(
    `SELECT operator_id, purpose, pending_secret_enc FROM platform_operator_mfa_challenges
     WHERE ticket_hash = $1 AND expires_at > now()`,
    [ticketHash],
  )
  const row = rows[0]
  return row
    ? {
        ticketHash,
        operatorId: row.operator_id,
        purpose: row.purpose,
        pendingSecretEnc: row.pending_secret_enc,
      }
    : null
}

async function discardPlatformChallenge(pool: pg.Pool, challenge: OpenPlatformChallenge): Promise<void> {
  await pool.query(`DELETE FROM platform_operator_mfa_challenges WHERE ticket_hash = $1`, [
    challenge.ticketHash,
  ])
}

async function mintPlatformSession(
  pool: pg.Pool,
  operatorId: string,
  username: string,
): Promise<PlatformLoginResponse> {
  const token = newToken()
  const expiresAt = sessionExpiry()
  await pool.query(
    'INSERT INTO platform_sessions (token_hash, operator_id, expires_at) VALUES ($1, $2, $3)',
    [hashToken(token), operatorId, expiresAt.toISOString()],
  )
  await pool.query('UPDATE platform_operators SET last_login_at = now() WHERE id = $1', [operatorId])
  return { token, username, expiresAt: expiresAt.toISOString() }
}

/**
 * Redeem a ticket with a TOTP code. Enroll promotes the pending secret; verify advances the counter.
 * On success, mints the platform session (password lockout clears here, not on the password alone).
 */
export async function completePlatformOperatorMfa(
  pool: pg.Pool,
  input: { ticket: string; code: string },
): Promise<
  | { ok: true; body: PlatformLoginResponse }
  | Refusal<
      'auth.mfa_ticket_invalid' | 'auth.mfa_invalid' | 'auth.mfa_attempts_exhausted' | 'auth.mfa_locked'
    >
> {
  const challenge = await findPlatformChallenge(pool, input.ticket)
  if (!challenge) return { ok: false, code: 'auth.mfa_ticket_invalid' }
  const { operatorId } = challenge
  if (await isLoginLocked(pool, LOCK_SCOPE, PLATFORM_LOCK_SITE, operatorId)) {
    await discardPlatformChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_locked' }
  }

  const row = await readOperatorMfa(pool, operatorId)
  if (!row) {
    await discardPlatformChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_ticket_invalid' }
  }

  if (challenge.purpose === 'enroll') {
    const candidate = challenge.pendingSecretEnc
      ? decryptField(requirePayloadKeyring(), PLATFORM_CRYPTO_SITE, challenge.pendingSecretEnc)
      : null
    const counter = candidate ? verifyTotp(candidate, input.code) : null
    if (counter === null) {
      return await failCode(pool, challenge, operatorId)
    }
    const promoted = await withTransaction(pool, async (client) => {
      const consumed = await client.query<{ pending_secret_enc: string | null }>(
        `DELETE FROM platform_operator_mfa_challenges
          WHERE ticket_hash = $1 AND purpose = 'enroll' AND expires_at > now()
          RETURNING pending_secret_enc`,
        [challenge.ticketHash],
      )
      if (consumed.rowCount === 0) return false
      const pending = consumed.rows[0]?.pending_secret_enc ?? null
      if (!pending) return false
      const updated = await client.query(
        `UPDATE platform_operators
            SET totp_secret_enc = $2, totp_enrolled_at = now(), totp_last_counter = $3,
                totp_pending_secret_enc = NULL, totp_pending_at = NULL
          WHERE id = $1 AND totp_enrolled_at IS NULL`,
        [operatorId, pending, counter],
      )
      if (updated.rowCount === 0) return false
      await client.query(`DELETE FROM platform_operator_mfa_challenges WHERE operator_id = $1`, [
        operatorId,
      ])
      await writePlatformAudit(client, operatorId, 'platform.mfa-enroll', null, {})
      return true
    })
    if (!promoted) return { ok: false, code: 'auth.mfa_ticket_invalid' }
  } else {
    const secret =
      row.totp_enrolled_at && row.totp_secret_enc
        ? decryptField(requirePayloadKeyring(), PLATFORM_CRYPTO_SITE, row.totp_secret_enc)
        : null
    if (!secret) {
      await discardPlatformChallenge(pool, challenge)
      return { ok: false, code: 'auth.mfa_ticket_invalid' }
    }
    const counter = verifyTotp(secret, input.code, Date.now(), lastCounterOf(row))
    if (counter === null) {
      return await failCode(pool, challenge, operatorId)
    }
    const settled = await withTransaction(pool, async (client) => {
      const consumed = await client.query(
        `DELETE FROM platform_operator_mfa_challenges
          WHERE ticket_hash = $1 AND purpose = 'verify' AND expires_at > now()
          RETURNING operator_id`,
        [challenge.ticketHash],
      )
      if (consumed.rowCount === 0) return 'auth.mfa_ticket_invalid' as const
      const advanced = await client.query(
        `UPDATE platform_operators SET totp_last_counter = $2
          WHERE id = $1 AND totp_enrolled_at IS NOT NULL
            AND (totp_last_counter IS NULL OR totp_last_counter < $2)`,
        [operatorId, counter],
      )
      if (advanced.rowCount === 0) return 'auth.mfa_invalid' as const
      return null
    })
    if (settled !== null) {
      if (settled === 'auth.mfa_invalid') {
        await recordLoginFailure(pool, LOCK_SCOPE, PLATFORM_LOCK_SITE, operatorId)
      }
      return { ok: false, code: settled }
    }
  }

  await recordLoginSuccess(pool, LOCK_SCOPE, PLATFORM_LOCK_SITE, operatorId)
  await recordLoginSuccess(pool, 'platform', PLATFORM_LOCK_SITE, row.username)
  return { ok: true, body: await mintPlatformSession(pool, operatorId, row.username) }
}

async function failCode(
  pool: pg.Pool,
  challenge: OpenPlatformChallenge,
  operatorId: string,
): Promise<Refusal<'auth.mfa_invalid' | 'auth.mfa_attempts_exhausted' | 'auth.mfa_ticket_invalid'>> {
  await recordLoginFailure(pool, LOCK_SCOPE, PLATFORM_LOCK_SITE, operatorId)
  const spent = await pool.query<{ attempts: number }>(
    `UPDATE platform_operator_mfa_challenges SET attempts = attempts + 1
     WHERE ticket_hash = $1 RETURNING attempts`,
    [challenge.ticketHash],
  )
  const attempts = spent.rows[0]?.attempts
  if (attempts === undefined) return { ok: false, code: 'auth.mfa_ticket_invalid' }
  if (attempts >= MAX_TICKET_ATTEMPTS) {
    await discardPlatformChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_attempts_exhausted' }
  }
  return { ok: false, code: 'auth.mfa_invalid' }
}
