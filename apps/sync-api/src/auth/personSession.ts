/**
 * Facility person-session JWT. Device bearer identifies the workstation; facility routes also need
 * this short-lived HS256 proof of a recent user login (`personSessionScope.ts` for exceptions).
 * Crypto via `jose` only. Role is not a claim — demotion takes effect via live `facility_users` join.
 */

import { SignJWT, jwtVerify } from 'jose'
import type { Context } from 'hono'
import { getAuth } from './auth.js'
import { requirePersonSessionSecret } from '../config.js'
import { problem } from '../runtime/problem.js'

export const PERSON_SESSION_HEADER = 'X-Person-Session'
export const PERSON_SESSION_TYP = 'facility_person' as const
/** ~20 minutes — short enough that a shared PC forces re-proof; long enough for a consult. */
export const PERSON_SESSION_TTL_SEC = 20 * 60
/**
 * Ceiling from the last password proof (`auth_time`), not from renewal — stops a copied token pair
 * from sliding for the device bearer's full life.
 */
export const PERSON_SESSION_MAX_AGE_SEC = 8 * 60 * 60
/**
 * Sensitive actions (export, erasure fulfill, MFA disable, privileged user change) require a
 * password proof no older than this. Client refreshes via `POST /facility/session`.
 */
export const STEP_UP_MAX_AGE_SEC = 15 * 60

export interface PersonSessionClaims {
  /** Facility user id (`facility_users.user_id`). */
  sub: string
  /** Site id — must equal the device token's site. */
  sid: string
  /** Device id — must equal the device token's device. */
  did: string
  typ: typeof PERSON_SESSION_TYP
  /** Epoch SECONDS of the password proof this session descends from (OIDC `auth_time`). */
  authTime: number
  /**
   * Live `facility_users.session_epoch` at mint. Password change, logout and deactivation bump the
   * row; a stolen JWT carrying a stale value fails here before TTL.
   */
  sessionEpoch: number
}

export interface MintedPersonSession {
  token: string
  expiresAt: Date
}

function secretKey(): Uint8Array {
  return new TextEncoder().encode(requirePersonSessionSecret())
}

export async function mintPersonSession(input: {
  userId: string
  siteId: string
  deviceId: string
  nowMs?: number
  /**
   * Epoch seconds of the password proof. Omitted = this mint IS the proof (login, `/session`);
   * a renewal passes the value it inherited so the ceiling cannot be pushed back.
   */
  authTimeSec?: number
  /**
   * Live `facility_users.session_epoch`. Omitted = `0` (tests and rows that still hold the
   * migration default). Production mint paths always pass the value they just read.
   */
  sessionEpoch?: number
}): Promise<MintedPersonSession> {
  const nowMs = input.nowMs ?? Date.now()
  const nowSec = Math.floor(nowMs / 1000)
  const authTime = input.authTimeSec ?? nowSec
  const sessionEpoch = input.sessionEpoch ?? 0
  if (!Number.isInteger(sessionEpoch) || sessionEpoch < 0) {
    throw new Error('person session mint refused: sessionEpoch must be a non-negative integer')
  }
  // Clamp to the ceiling so a late-shift renewal expires at the ceiling, not one TTL past it.
  const expSec = Math.min(nowSec + PERSON_SESSION_TTL_SEC, authTime + PERSON_SESSION_MAX_AGE_SEC)
  const expiresAt = new Date(expSec * 1000)
  const token = await new SignJWT({
    sid: input.siteId,
    did: input.deviceId,
    typ: PERSON_SESSION_TYP,
    auth_time: authTime,
    sv: sessionEpoch,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setIssuedAt(nowSec)
    .setExpirationTime(expSec)
    .sign(secretKey())
  return { token, expiresAt }
}

/**
 * Cryptographic verify only. Binding checks (sid/did/sub vs live device) live in
 * {@link requirePersonSession} so unit tests can exercise mint/verify without HTTP auth.
 */
export async function verifyPersonSessionToken(token: string): Promise<PersonSessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), { algorithms: ['HS256'] })
    if (payload.typ !== PERSON_SESSION_TYP) return null
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) return null
    if (typeof payload.sid !== 'string' || payload.sid.length === 0) return null
    if (typeof payload.did !== 'string' || payload.did.length === 0) return null
    // `auth_time` mandatory: without it the password-proof ceiling cannot be enforced.
    if (typeof payload.auth_time !== 'number' || !Number.isInteger(payload.auth_time)) return null
    // `sv` mandatory: treating missing as 0 would revive tokens after a bump that left the row at 0.
    if (typeof payload.sv !== 'number' || !Number.isInteger(payload.sv) || payload.sv < 0) return null
    return {
      sub: payload.sub,
      sid: payload.sid,
      did: payload.did,
      typ: PERSON_SESSION_TYP,
      authTime: payload.auth_time,
      sessionEpoch: payload.sv,
    }
  } catch {
    // Expired, bad signature, malformed — all map to invalid (fail-closed; no oracle on why).
    return null
  }
}

/**
 * Fail-closed gate for every person-scoped route. Requires a valid person JWT whose site/device/user
 * match the LIVE device binding from authMiddleware (`devices.user_id`, not a client claim).
 */
export async function requirePersonSession(c: Context): Promise<PersonSessionClaims | Response> {
  const raw = c.req.header(PERSON_SESSION_HEADER)?.trim()
  if (!raw) return problem(c, 'auth.person_session_required')

  const claims = await verifyPersonSessionToken(raw)
  if (!claims) return problem(c, 'auth.person_session_invalid')

  const auth = getAuth(c)
  if (
    claims.sid !== auth.siteId ||
    claims.did !== auth.deviceId ||
    auth.userId === null ||
    claims.sub !== auth.userId
  ) {
    return problem(c, 'auth.person_device_mismatch')
  }
  // Live epoch from the same join that resolved the role. Mismatch = password change,
  // logout or deactivation since mint — same problem code as a bad JWT (no oracle).
  if (auth.sessionEpoch === null || claims.sessionEpoch !== auth.sessionEpoch) {
    return problem(c, 'auth.person_session_invalid')
  }

  return claims
}

/**
 * Fail-closed step-up: the person session must descend from a password proof younger than
 * {@link STEP_UP_MAX_AGE_SEC}. Returns a problem Response when the proof is too old.
 */
export function requireFreshAuth(
  c: Context,
  claims: PersonSessionClaims,
  maxAgeSec: number = STEP_UP_MAX_AGE_SEC,
  nowMs: number = Date.now(),
): Response | null {
  const ageSec = Math.floor(nowMs / 1000) - claims.authTime
  if (!Number.isFinite(ageSec) || ageSec < 0 || ageSec > maxAgeSec) {
    return problem(c, 'auth.step_up_required')
  }
  return null
}

/** Why a renewal was refused — each maps to one problem code the client can act on. */
export type PersonSessionRenewal =
  { ok: true; session: MintedPersonSession } | { ok: false; code: 'auth.reauthentication_required' }

/**
 * Slide a live session: same person, same device, same `auth_time`, a fresh TTL.
 * Caller already passed {@link requirePersonSession}. Refused when the password proof is older than
 * {@link PERSON_SESSION_MAX_AGE_SEC} (less a minute so the new token is not born expiring).
 */
export async function renewPersonSession(
  claims: PersonSessionClaims,
  nowMs: number = Date.now(),
): Promise<PersonSessionRenewal> {
  const remainingSec = claims.authTime + PERSON_SESSION_MAX_AGE_SEC - Math.floor(nowMs / 1000)
  if (remainingSec <= 60) return { ok: false, code: 'auth.reauthentication_required' }
  const session = await mintPersonSession({
    userId: claims.sub,
    siteId: claims.sid,
    deviceId: claims.did,
    nowMs,
    authTimeSec: claims.authTime,
    sessionEpoch: claims.sessionEpoch,
  })
  return { ok: true, session }
}
