/**
 * TOTP MFA for `/pro/compte` (parity with `../mfa/service.ts`). Facility MFA only covers establishment
 * entry; without this, a stolen account password opens every linked chart/grant.
 *
 * Tickets and TOTP steps succeed once (`DELETE … RETURNING`, `totp_last_counter < n`); wrong codes
 * hit `ecosystem-mfa` lockout; password lockout clears only after full proof. Self-service advances
 * the current counter and promotes by compare-and-set. Acts journal to `platform_audit_log` (no
 * site). Secrets use the facility AES-GCM envelope under synthetic site `ecosystem`.
 */
import type pg from 'pg'
import type {
  PersonMfaAckResponse,
  PersonMfaSetupResponse,
  PersonMfaStatusResponse,
  ProblemCode,
} from '@kenelafia/api-contract'
import { MFA_TOKEN_MAX_LENGTH } from '@kenelafia/api-contract'
import { hashToken, newToken } from '../auth/auth.js'
import { requirePayloadKeyring } from '../config.js'
import { withTransaction } from '../db/db.js'
import { decryptField, encryptField } from '../crypto/payloadCrypto.js'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../auth/loginLockout.js'
import { writePlatformAudit } from '../platform/audit.js'
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../mfa/totp.js'
import { MAX_TICKET_ATTEMPTS } from '../mfa/service.js'

/** Synthetic site id for field envelopes and lockout rows on the account plane. */
export const ECOSYSTEM_CRYPTO_SITE = 'ecosystem'
/** No tenant for the account — empty site_id like platform (login_attempts PK forbids NULL). */
const ECOSYSTEM_LOCK_SITE = ''
const TICKET_TTL_MS = 5 * 60 * 1000
/** A self-service candidate secret must be confirmed within this window, or set up again. */
const SETUP_TTL_MS = 15 * 60 * 1000
const ISSUER = 'Kenelafia'
const LOCK_SCOPE = 'ecosystem-mfa' as const

type Refusal<C extends ProblemCode = ProblemCode> = { ok: false; code: C }

interface PersonMfaRow {
  id: string
  login: string
  totp_secret_enc: string | null
  totp_last_counter: string | null
  totp_enrolled_at: Date | null
  totp_pending_secret_enc: string | null
  totp_pending_at: Date | null
}

/** The open sign-in challenge a ticket names, read without consuming it. */
export interface OpenPersonChallenge {
  ticketHash: string
  personId: string
}

function lastCounterOf(row: PersonMfaRow): number | null {
  if (row.totp_last_counter === null || row.totp_last_counter === undefined) return null
  const n = Number(row.totp_last_counter)
  return Number.isFinite(n) ? n : null
}

async function readPersonMfa(pool: pg.Pool, personId: string): Promise<PersonMfaRow | null> {
  const { rows } = await pool.query<PersonMfaRow>(
    `SELECT id, login, totp_secret_enc, totp_last_counter::text AS totp_last_counter,
            totp_enrolled_at, totp_pending_secret_enc, totp_pending_at
     FROM persons WHERE id = $1`,
    [personId],
  )
  return rows[0] ?? null
}

/** The platform-journal row of an account MFA act: ids and an action code, never a secret. */
async function auditAccountMfa(
  client: pg.PoolClient,
  action: 'account.mfa-enroll' | 'account.mfa-rotate' | 'account.mfa-disable',
  personId: string,
): Promise<void> {
  await writePlatformAudit(client, null, action, null, { personId })
}

export async function personMfaEnrolled(pool: pg.Pool, personId: string): Promise<boolean> {
  const row = await readPersonMfa(pool, personId)
  return row?.totp_enrolled_at != null
}

/** Open a verify challenge after a successful password proof. Does not mint a session. */
export async function openPersonMfaChallenge(
  pool: pg.Pool,
  personId: string,
): Promise<{ ok: true; mfaTicket: string } | Refusal<'auth.mfa_locked' | 'mfa.not_enrolled'>> {
  const row = await readPersonMfa(pool, personId)
  if (!row?.totp_enrolled_at || !row.totp_secret_enc) {
    return { ok: false, code: 'mfa.not_enrolled' }
  }
  // No new ticket while the person is locked: a ticket is an attempt budget.
  if (await isLoginLocked(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)) {
    return { ok: false, code: 'auth.mfa_locked' }
  }
  // Expired tickets of this person go with the new one, so the table stays bounded per person.
  await pool.query(`DELETE FROM person_mfa_challenges WHERE person_id = $1 AND expires_at <= now()`, [
    personId,
  ])
  const ticket = newToken()
  await pool.query(
    `INSERT INTO person_mfa_challenges (ticket_hash, person_id, purpose, expires_at)
     VALUES ($1, $2, 'verify', $3)`,
    [hashToken(ticket), personId, new Date(Date.now() + TICKET_TTL_MS)],
  )
  return { ok: true, mfaTicket: ticket }
}

/** The live challenge a ticket names, or `null` when it is unknown or expired. Consumes nothing. */
export async function findPersonChallenge(
  pool: pg.Pool,
  ticket: string,
): Promise<OpenPersonChallenge | null> {
  if (ticket.length === 0 || ticket.length > MFA_TOKEN_MAX_LENGTH) return null
  const ticketHash = hashToken(ticket)
  const { rows } = await pool.query<{ person_id: string }>(
    `SELECT person_id FROM person_mfa_challenges
     WHERE ticket_hash = $1 AND purpose = 'verify' AND expires_at > now()`,
    [ticketHash],
  )
  const row = rows[0]
  return row ? { ticketHash, personId: row.person_id } : null
}

async function discardPersonChallenge(pool: pg.Pool, challenge: OpenPersonChallenge): Promise<void> {
  await pool.query(`DELETE FROM person_mfa_challenges WHERE ticket_hash = $1`, [challenge.ticketHash])
}

/**
 * Redeem a ticket with a TOTP code. Failures count on ticket and person; success clears both MFA
 * and account-password lockouts (`loginPerson` left the latter until full proof).
 */
export async function completePersonMfa(
  pool: pg.Pool,
  input: { ticket: string; code: string },
): Promise<
  | { ok: true; personId: string }
  | Refusal<
      'auth.mfa_ticket_invalid' | 'auth.mfa_invalid' | 'auth.mfa_attempts_exhausted' | 'auth.mfa_locked'
    >
> {
  const challenge = await findPersonChallenge(pool, input.ticket)
  if (!challenge) return { ok: false, code: 'auth.mfa_ticket_invalid' }
  const { personId } = challenge
  if (await isLoginLocked(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)) {
    await discardPersonChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_locked' }
  }

  const row = await readPersonMfa(pool, personId)
  // The factor was disabled or replaced since the ticket was issued: it no longer describes anything.
  const secret =
    row?.totp_enrolled_at && row.totp_secret_enc
      ? decryptField(requirePayloadKeyring(), ECOSYSTEM_CRYPTO_SITE, row.totp_secret_enc)
      : null
  if (!row || !secret) {
    await discardPersonChallenge(pool, challenge)
    return { ok: false, code: 'auth.mfa_ticket_invalid' }
  }

  const counter = verifyTotp(secret, input.code, Date.now(), lastCounterOf(row))
  if (counter === null) {
    await recordLoginFailure(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)
    const spent = await pool.query<{ attempts: number }>(
      `UPDATE person_mfa_challenges SET attempts = attempts + 1
       WHERE ticket_hash = $1 RETURNING attempts`,
      [challenge.ticketHash],
    )
    const attempts = spent.rows[0]?.attempts
    if (attempts === undefined) return { ok: false, code: 'auth.mfa_ticket_invalid' }
    if (attempts >= MAX_TICKET_ATTEMPTS) {
      await discardPersonChallenge(pool, challenge)
      return { ok: false, code: 'auth.mfa_attempts_exhausted' }
    }
    return { ok: false, code: 'auth.mfa_invalid' }
  }

  const settled = await settlePersonChallenge(pool, challenge, counter)
  if (!settled.ok) {
    if (settled.code === 'auth.mfa_invalid') {
      await recordLoginFailure(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)
    }
    return settled
  }
  await recordLoginSuccess(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)
  await recordLoginSuccess(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, row.login)
  return { ok: true, personId }
}

/**
 * Atomic ticket consume + counter advance after a matched step. Exported for race tests:
 * second request on one ticket deletes nothing; second ticket on one step sees a spent counter.
 */
export async function settlePersonChallenge(
  pool: pg.Pool,
  challenge: OpenPersonChallenge,
  counter: number,
): Promise<{ ok: true } | Refusal<'auth.mfa_invalid' | 'auth.mfa_ticket_invalid'>> {
  const outcome = await withTransaction(pool, async (client) => {
    const consumed = await client.query(
      `DELETE FROM person_mfa_challenges
        WHERE ticket_hash = $1 AND purpose = 'verify' AND expires_at > now()
        RETURNING person_id`,
      [challenge.ticketHash],
    )
    // Another request redeemed (or the clock expired) this ticket first.
    if (consumed.rowCount === 0) return 'auth.mfa_ticket_invalid' as const
    const advanced = await client.query(
      `UPDATE persons SET totp_last_counter = $2
        WHERE id = $1 AND totp_enrolled_at IS NOT NULL
          AND (totp_last_counter IS NULL OR totp_last_counter < $2)`,
      [challenge.personId, counter],
    )
    // The same 30-second code was redeemed by a concurrent request: a replay, refused.
    if (advanced.rowCount === 0) return 'auth.mfa_invalid' as const
    return null
  })
  return outcome === null ? { ok: true } : { ok: false, code: outcome }
}

export async function readPersonMfaStatus(
  pool: pg.Pool,
  personId: string,
): Promise<{ ok: true; body: PersonMfaStatusResponse } | Refusal<'ecosystem.session_invalid'>> {
  const row = await readPersonMfa(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  return {
    ok: true,
    body: { enrolled: row.totp_enrolled_at != null, serverTime: new Date().toISOString() },
  }
}

/** Prove against the current secret and advance its counter; wrong codes count on the person. */
async function proveCurrentSecret(
  pool: pg.Pool,
  row: PersonMfaRow,
  code: string | undefined,
): Promise<{ ok: true } | Refusal<'auth.mfa_invalid' | 'auth.mfa_locked'>> {
  if (await isLoginLocked(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, row.id)) {
    return { ok: false, code: 'auth.mfa_locked' }
  }
  const secret = decryptField(requirePayloadKeyring(), ECOSYSTEM_CRYPTO_SITE, row.totp_secret_enc)
  const counter = secret && code ? verifyTotp(secret, code, Date.now(), lastCounterOf(row)) : null
  const advanced =
    counter === null
      ? null
      : await pool.query(
          `UPDATE persons SET totp_last_counter = $2
            WHERE id = $1 AND totp_enrolled_at IS NOT NULL
              AND (totp_last_counter IS NULL OR totp_last_counter < $2)`,
          [row.id, counter],
        )
  if (!advanced || advanced.rowCount === 0) {
    await recordLoginFailure(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, row.id)
    return { ok: false, code: 'auth.mfa_invalid' }
  }
  await recordLoginSuccess(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, row.id)
  return { ok: true }
}

/**
 * Start or rotate: candidate stays pending until confirmed. Rotation requires a code from the
 * current factor so an open account session alone cannot replace it.
 */
export async function startPersonMfaSetup(
  pool: pg.Pool,
  personId: string,
  currentCode?: string,
): Promise<
  | { ok: true; body: PersonMfaSetupResponse }
  | Refusal<'ecosystem.session_invalid' | 'auth.mfa_invalid' | 'auth.mfa_locked'>
> {
  const row = await readPersonMfa(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  if (row.totp_enrolled_at != null) {
    const proven = await proveCurrentSecret(pool, row, currentCode)
    if (!proven.ok) return proven
  }
  const secret = generateTotpSecret()
  const updated = await pool.query(
    `UPDATE persons SET totp_pending_secret_enc = $2, totp_pending_at = now() WHERE id = $1`,
    [personId, encryptField(requirePayloadKeyring(), ECOSYSTEM_CRYPTO_SITE, secret)],
  )
  if (updated.rowCount === 0) return { ok: false, code: 'ecosystem.session_invalid' }
  return {
    ok: true,
    body: {
      totpSecret: secret,
      otpauthUrl: otpauthUrl({ secret, accountName: row.login, issuer: ISSUER }),
      expiresAt: new Date(Date.now() + SETUP_TTL_MS).toISOString(),
      serverTime: new Date().toISOString(),
    },
  }
}

/**
 * Promote the pending secret after a code from it; drop open tickets; journal in the same transaction.
 */
export async function confirmPersonMfaSetup(
  pool: pg.Pool,
  personId: string,
  code: string,
): Promise<
  | { ok: true; body: PersonMfaAckResponse }
  | Refusal<'ecosystem.session_invalid' | 'mfa.setup_expired' | 'auth.mfa_invalid' | 'auth.mfa_locked'>
> {
  const row = await readPersonMfa(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  if (await isLoginLocked(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)) {
    return { ok: false, code: 'auth.mfa_locked' }
  }
  const pendingAt = row.totp_pending_at?.getTime()
  if (!row.totp_pending_secret_enc || pendingAt === undefined || Date.now() - pendingAt > SETUP_TTL_MS) {
    return { ok: false, code: 'mfa.setup_expired' }
  }
  const candidate = decryptField(
    requirePayloadKeyring(),
    ECOSYSTEM_CRYPTO_SITE,
    row.totp_pending_secret_enc,
  )
  const counter = candidate ? verifyTotp(candidate, code) : null
  if (counter === null) {
    await recordLoginFailure(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)
    return { ok: false, code: 'auth.mfa_invalid' }
  }
  const wasEnrolled = row.totp_enrolled_at != null
  const promoted = await withTransaction(pool, async (client) => {
    // Compare-and-set on the candidate we checked: a second setup started meanwhile wins, and this
    // confirmation (of a secret no longer pending) changes nothing — including a replay of itself.
    const updated = await client.query(
      `UPDATE persons
          SET totp_secret_enc = totp_pending_secret_enc, totp_enrolled_at = now(),
              totp_last_counter = $2, totp_pending_secret_enc = NULL, totp_pending_at = NULL
        WHERE id = $1 AND totp_pending_secret_enc = $3`,
      [personId, counter, row.totp_pending_secret_enc],
    )
    if (updated.rowCount === 0) return false
    await client.query(`DELETE FROM person_mfa_challenges WHERE person_id = $1`, [personId])
    await auditAccountMfa(client, wasEnrolled ? 'account.mfa-rotate' : 'account.mfa-enroll', personId)
    return true
  })
  if (!promoted) return { ok: false, code: 'mfa.setup_expired' }
  await recordLoginSuccess(pool, LOCK_SCOPE, ECOSYSTEM_LOCK_SITE, personId)
  return { ok: true, body: { serverTime: new Date().toISOString() } }
}

/** The person turns the account's authenticator off — only with a valid code from it. */
export async function disablePersonMfa(
  pool: pg.Pool,
  personId: string,
  code: string,
): Promise<
  | { ok: true; body: PersonMfaAckResponse }
  | Refusal<'ecosystem.session_invalid' | 'mfa.not_enrolled' | 'auth.mfa_invalid' | 'auth.mfa_locked'>
> {
  const row = await readPersonMfa(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  if (!row.totp_enrolled_at || !row.totp_secret_enc) return { ok: false, code: 'mfa.not_enrolled' }
  const proven = await proveCurrentSecret(pool, row, code)
  if (!proven.ok) return proven
  const cleared = await withTransaction(pool, async (client) => {
    const updated = await client.query(
      `UPDATE persons
          SET totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_counter = NULL,
              totp_pending_secret_enc = NULL, totp_pending_at = NULL
        WHERE id = $1 AND totp_enrolled_at IS NOT NULL`,
      [personId],
    )
    if (updated.rowCount === 0) return false
    await client.query(`DELETE FROM person_mfa_challenges WHERE person_id = $1`, [personId])
    await auditAccountMfa(client, 'account.mfa-disable', personId)
    return true
  })
  if (!cleared) return { ok: false, code: 'mfa.not_enrolled' }
  return { ok: true, body: { serverTime: new Date().toISOString() } }
}
