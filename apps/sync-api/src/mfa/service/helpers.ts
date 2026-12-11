import type pg from 'pg'
import type { MfaMode, ProblemCode } from '@kenelafia/api-contract'
import { MFA_TOKEN_MAX_LENGTH, isMfaMode } from '@kenelafia/api-contract'
import { withTenant } from '../../db/db.js'

export const TICKET_TTL_MS = 5 * 60 * 1000
/** Self-service candidate must be confirmed within this window. */
export const SETUP_TTL_MS = 15 * 60 * 1000
/** Wrong codes per ticket before it is deleted. */
export const MAX_TICKET_ATTEMPTS = 5
/** Max ticket/trust secret length on the wire (`newToken()` is 43 chars). */
export const MAX_MFA_TOKEN_LENGTH = MFA_TOKEN_MAX_LENGTH
export const ISSUER = 'Kenelafia'
/** Synthetic device id for platform-operator MFA acts (never enrols; cf. ecosystem portal id). */
export const PLATFORM_DEVICE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'

export type MfaDoor = 'facility' | 'account'

export type MfaChallenge = {
  ok: false
  code: 'auth.mfa_required' | 'auth.mfa_enrollment_required' | 'auth.mfa_locked'
  mfaTicket?: string
  otpauthUrl?: string
  totpSecret?: string
  webauthnAvailable?: boolean
}

export type Refusal<C extends ProblemCode = ProblemCode> = { ok: false; code: C }

export interface MfaRow {
  mfa_mode: string
  totp_secret_enc: string | null
  totp_last_counter: string | null
  totp_enrolled_at: Date | null
  totp_pending_secret_enc: string | null
  totp_pending_at: Date | null
}

export interface OpenChallenge {
  ticketHash: string
  siteId: string
  userId: string
  deviceId: string
  deviceLabel: string | undefined
  purpose: 'verify' | 'enroll'
  door: MfaDoor
  pendingSecretEnc: string | null
}

export function lockKey(userId: string): string {
  return userId
}

export function modeOf(row: MfaRow | null): MfaMode {
  return isMfaMode(row?.mfa_mode) ? row.mfa_mode : 'inherit'
}

export function lastCounterOf(row: MfaRow | null): number | null {
  if (row?.totp_last_counter === null || row?.totp_last_counter === undefined) return null
  const n = Number(row.totp_last_counter)
  return Number.isFinite(n) ? n : null
}

export async function readMfaRow(pool: pg.Pool, siteId: string, userId: string): Promise<MfaRow | null> {
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<MfaRow>(
      `SELECT mfa_mode, totp_secret_enc, totp_last_counter::text AS totp_last_counter, totp_enrolled_at,
              totp_pending_secret_enc, totp_pending_at
         FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
    return rows[0] ?? null
  })
}
