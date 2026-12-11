/**
 * Account JWT (`typ` ecosystem_person): person only, no site/device. Facility middleware rejects it.
 * Logout bumps `persons.session_epoch` (`sv`) so a stolen token fails before the 8h TTL.
 */

import { SignJWT, jwtVerify } from 'jose'
import type { Context } from 'hono'
import type pg from 'pg'
import { requirePersonSessionSecret } from '../config.js'
import { problem } from '../runtime/problem.js'

export const ECOSYSTEM_SESSION_HEADER = 'X-Ecosystem-Session'
const ECOSYSTEM_SESSION_TYP = 'ecosystem_person' as const
/** One working day. There is no renewal: the password is the next proof. */
const ECOSYSTEM_SESSION_TTL_SEC = 8 * 60 * 60

export interface EcosystemSessionClaims {
  sub: string
  typ: typeof ECOSYSTEM_SESSION_TYP
  sessionEpoch: number
}

export interface MintedEcosystemSession {
  token: string
  expiresAt: Date
}

function secretKey(): Uint8Array {
  return new TextEncoder().encode(requirePersonSessionSecret())
}

export async function readPersonSessionEpoch(pool: pg.Pool, personId: string): Promise<number> {
  const { rows } = await pool.query<{ session_epoch: number }>(
    `SELECT session_epoch FROM persons WHERE id = $1`,
    [personId],
  )
  return rows[0]?.session_epoch ?? 0
}

export async function bumpPersonSessionEpoch(pool: pg.Pool, personId: string): Promise<void> {
  await pool.query(`UPDATE persons SET session_epoch = session_epoch + 1 WHERE id = $1`, [personId])
}

export async function mintEcosystemSession(
  personId: string,
  sessionEpoch = 0,
  nowMs = Date.now(),
): Promise<MintedEcosystemSession> {
  if (!Number.isInteger(sessionEpoch) || sessionEpoch < 0) {
    throw new Error('ecosystem session mint refused: sessionEpoch must be a non-negative integer')
  }
  const nowSec = Math.floor(nowMs / 1000)
  const expSec = nowSec + ECOSYSTEM_SESSION_TTL_SEC
  const token = await new SignJWT({ typ: ECOSYSTEM_SESSION_TYP, sv: sessionEpoch })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(personId)
    .setIssuedAt(nowSec)
    .setExpirationTime(expSec)
    .sign(secretKey())
  return { token, expiresAt: new Date(expSec * 1000) }
}

export async function verifyEcosystemSessionToken(
  token: string,
): Promise<EcosystemSessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), { algorithms: ['HS256'] })
    if (payload.typ !== ECOSYSTEM_SESSION_TYP) return null
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) return null
    if (typeof payload.sv !== 'number' || !Number.isInteger(payload.sv) || payload.sv < 0) return null
    return { sub: payload.sub, typ: ECOSYSTEM_SESSION_TYP, sessionEpoch: payload.sv }
  } catch {
    return null
  }
}

/**
 * Person id when a valid account session is present; otherwise `null` without refusing the request
 * (e.g. public booking that does more when signed in).
 */
export async function optionalEcosystemPerson(c: Context, pool: pg.Pool): Promise<string | null> {
  const raw = c.req.header(ECOSYSTEM_SESSION_HEADER)?.trim()
  if (!raw) return null
  const claims = await verifyEcosystemSessionToken(raw)
  if (!claims) return null
  const live = await readPersonSessionEpoch(pool, claims.sub)
  return claims.sessionEpoch === live ? claims.sub : null
}

export async function requireEcosystemSession(
  c: Context,
  pool: pg.Pool,
): Promise<EcosystemSessionClaims | Response> {
  const raw = c.req.header(ECOSYSTEM_SESSION_HEADER)?.trim()
  if (!raw) return problem(c, 'ecosystem.session_required')
  const claims = await verifyEcosystemSessionToken(raw)
  if (!claims) return problem(c, 'ecosystem.session_invalid')
  const live = await readPersonSessionEpoch(pool, claims.sub)
  if (claims.sessionEpoch !== live) return problem(c, 'ecosystem.session_invalid')
  return claims
}
