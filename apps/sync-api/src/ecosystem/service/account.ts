/**
 * Account registration, login, home and establishment entry for one person across facilities.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { assertPasswordNotBreached } from '../../auth/breachedPassword.js'
import {
  accountPasswordIssue,
  normalizeAccountLogin,
  parseDisplayName,
  parsePasswordHash,
  verifyPasswordConstantTime,
  hashPassword,
  type ChartAccessRequest,
  type EcosystemAccount,
  type EcosystemHome,
  type EcosystemMembership,
  type EcosystemRecordLink,
  type FacilityLoginResponse,
  type FacilityUserInfo,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../../config.js'
import { isUniqueViolation } from '../../db/db.js'
import {
  admitToFacility,
  loadLoginSiteRow,
  type FacilityAdmissionRefusal,
} from '../../facility/service.js'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../../auth/loginLockout.js'
import { bumpPersonSessionEpoch, mintEcosystemSession, readPersonSessionEpoch } from '../session.js'
import { openPersonMfaChallenge, personMfaEnrolled } from '../mfa.js'
import { decryptField } from '../../crypto/payloadCrypto.js'
import {
  ECOSYSTEM_LOCK_SITE,
  audit,
  facilityAccountAt,
  findPerson,
  personById,
  toPerson,
  type Fail,
  type Ok,
  type PersonRow,
} from './common.js'

/**
 * Every establishment the person works at (`active`), or that says so and waits for their answer
 * (`invited`), with the live role there. Account directory: it spans tenants by definition, so it
 * reads `facility_users` as the owner — a named exception in `../../rlsScope.ts`.
 */
async function membershipsOf(
  pool: pg.Pool,
  personId: string,
  status: 'active' | 'invited',
): Promise<EcosystemMembership[]> {
  const { rows } = await pool.query<{ site_id: string; name: string; role: string }>(
    `SELECT m.site_id, s.name, fu.role
     FROM person_memberships m
     JOIN sites s ON s.id = m.site_id
     JOIN facility_users fu ON fu.site_id = m.site_id AND fu.user_id = m.facility_user_id
     WHERE m.person_id = $1 AND m.status = $2
     ORDER BY s.name`,
    [personId, status],
  )
  return rows.map((row) => ({ siteId: row.site_id, siteName: row.name, role: row.role }))
}

async function recordsOf(pool: pg.Pool, personId: string): Promise<EcosystemRecordLink[]> {
  const { rows } = await pool.query<{ site_id: string; name: string }>(
    `SELECT DISTINCT l.site_id, s.name
     FROM patient_links l
     JOIN sites s ON s.id = l.site_id
     WHERE l.person_id = $1
     ORDER BY s.name`,
    [personId],
  )
  return rows.map((row) => ({ siteId: row.site_id, siteName: row.name }))
}

/**
 * The requests waiting for this patient's answer. The motive is a field envelope keyed by the
 * request's site; one that will not decrypt fails the read rather than showing the
 * request without it — a missing motive the patient cannot see is missing is the `catch → skip`
 * a known false-green pattern.
 */
async function pendingRequestsOf(pool: pg.Pool, patientPersonId: string): Promise<ChartAccessRequest[]> {
  const { rows } = await pool.query<{
    id: string
    login: string
    display_name: string
    site_id: string
    name: string
    requested_at: Date
    reason_enc: string | null
  }>(
    `SELECT r.id, p.login, p.display_name, r.site_id, s.name, r.requested_at, r.reason_enc
     FROM chart_access_requests r
     JOIN persons p ON p.id = r.requester_person_id
     JOIN sites s ON s.id = r.site_id
     WHERE r.patient_person_id = $1 AND r.status = 'pending'
     ORDER BY r.requested_at DESC`,
    [patientPersonId],
  )
  const keyring = rows.some((row) => row.reason_enc !== null) ? requirePayloadKeyring() : null
  return rows.map((row) => ({
    id: row.id,
    requesterLogin: row.login,
    requesterName: row.display_name,
    workplaceSiteId: row.site_id,
    workplaceSiteName: row.name,
    requestedAt: row.requested_at.toISOString(),
    reason: keyring && row.reason_enc ? decryptField(keyring, row.site_id, row.reason_enc) : null,
  }))
}

async function accountOf(pool: pg.Pool, row: PersonRow): Promise<EcosystemAccount> {
  const [memberships, invitations, records, accessRequests] = await Promise.all([
    membershipsOf(pool, row.id, 'active'),
    membershipsOf(pool, row.id, 'invited'),
    recordsOf(pool, row.id),
    pendingRequestsOf(pool, row.id),
  ])
  return { person: toPerson(row), memberships, invitations, records, accessRequests }
}

async function homeOf(pool: pg.Pool, row: PersonRow): Promise<EcosystemHome> {
  const sessionEpoch = await readPersonSessionEpoch(pool, row.id)
  const session = await mintEcosystemSession(row.id, sessionEpoch)
  return {
    ...(await accountOf(pool, row)),
    session: session.token,
    expiresAt: session.expiresAt.toISOString(),
  }
}

/** Invalidate every outstanding account JWT for this person. */
export async function logoutPerson(pool: pg.Pool, personId: string): Promise<void> {
  await bumpPersonSessionEpoch(pool, personId)
}

export async function registerPerson(
  pool: pg.Pool,
  input: { login: string; password: string; displayName: string },
): Promise<Ok<EcosystemHome> | Fail> {
  const login = normalizeAccountLogin(input.login)
  const displayName = parseDisplayName(input.displayName)
  if (!login || !displayName || accountPasswordIssue(input.password) !== null) {
    return { ok: false, code: 'validation.failed' }
  }
  const breach = await assertPasswordNotBreached(input.password)
  if (!breach.ok) return { ok: false, code: breach.code }
  const passwordHash = await hashPassword(input.password)
  const id = randomUUID()
  try {
    await pool.query(
      `INSERT INTO persons (id, login, display_name, password_hash) VALUES ($1, $2, $3, $4)`,
      [id, login, displayName, JSON.stringify(passwordHash)],
    )
  } catch (err) {
    if (isUniqueViolation(err, 'persons_login_key')) return { ok: false, code: 'user.username_taken' }
    throw err
  }
  const row = await personById(pool, id)
  if (!row) return { ok: false, code: 'internal.unexpected_error' }
  return { ok: true, body: await homeOf(pool, row) }
}

type PersonLoginResult =
  | Ok<EcosystemHome>
  | Fail
  | { ok: false; code: 'auth.mfa_required'; mfaTicket: string }
  | { ok: false; code: 'auth.mfa_locked' }

export async function loginPerson(
  pool: pg.Pool,
  input: { login: string; password: string },
): Promise<PersonLoginResult> {
  const login = normalizeAccountLogin(input.login)
  // Server-side brute-force lockout — same shared policy as facility/platform. Without it,
  // /ecosystem/login and /ecosystem/enter only had a per-IP rate limit, so a direct caller
  // could grind one account password forever (and /enter mints a clinician session).
  if (login && (await isLoginLocked(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, login))) {
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  const row = login ? await findPerson(pool, login) : null
  const stored = row ? parsePasswordHash(row.password_hash) : null
  const matches = await verifyPasswordConstantTime(input.password, stored)
  if (!login || !row || !matches) {
    // Unknown login: do NOT record — an attacker-chosen name must not grow login_attempts
    // without bound (same rule as platformLogin).
    if (row && login) await recordLoginFailure(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, login)
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  // Account-level MFA: when the person enrolled an authenticator, the password alone must not
  // mint the session. Facility MFA (enter-establishment) is a separate door. The password lockout
  // clears only once the WHOLE proof stood — here when no second factor is owed, otherwise in
  // `completePersonMfa`: clearing it on the password alone would let anyone holding the password
  // reset the counter before every code guess (the facility door's rule).
  if (await personMfaEnrolled(pool, row.id)) {
    const challenge = await openPersonMfaChallenge(pool, row.id)
    if (!challenge.ok) return { ok: false, code: challenge.code }
    return { ok: false, code: 'auth.mfa_required', mfaTicket: challenge.mfaTicket }
  }
  await recordLoginSuccess(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, login)
  return { ok: true, body: await homeOf(pool, row) }
}

/** Mint the account home after a successful second-factor proof (used by MFA complete). */
export async function homeForPersonId(
  pool: pg.Pool,
  personId: string,
): Promise<Ok<EcosystemHome> | Fail> {
  const row = await personById(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  return { ok: true, body: await homeOf(pool, row) }
}

export async function readAccount(
  pool: pg.Pool,
  personId: string,
): Promise<Ok<EcosystemAccount> | Fail> {
  const row = await personById(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  return { ok: true, body: await accountOf(pool, row) }
}

/**
 * The account's password, proven again before an act an open tab must not be enough for: deleting
 * the account, confirming a workplace.
 * Same constant-time check and same refusal as entering an establishment: a stale or
 * stolen tab token is not enough.
 */
export async function proveAccountPassword(
  pool: pg.Pool,
  personId: string,
  password: string,
): Promise<{ ok: true } | Fail> {
  const person = await personById(pool, personId)
  if (person && (await isLoginLocked(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, person.login))) {
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  const stored = person ? parsePasswordHash(person.password_hash) : null
  const matches = await verifyPasswordConstantTime(password, stored)
  if (!person || !matches) {
    if (person) await recordLoginFailure(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, person.login)
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  await recordLoginSuccess(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, person.login)
  return { ok: true }
}

/**
 * The account enters one of its establishments.
 *
 * Proof is the account password, asked again on the way in: the account session is an
 * eight-hour bearer in a browser tab, and enrolling a workstation on it alone would make that
 * tab worth stealing. The membership names the facility user; the session the workstation
 * receives is the one a facility login would mint for that user, nothing more.
 */
export async function enterEstablishment(
  pool: pg.Pool,
  personId: string,
  input: {
    siteId: string
    password: string
    deviceId: string
    deviceLabel?: string
    mfaTrustToken?: string
  },
): Promise<Ok<FacilityLoginResponse> | FacilityAdmissionRefusal> {
  const person = await personById(pool, personId)
  if (person && (await isLoginLocked(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, person.login))) {
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  const stored = person ? parsePasswordHash(person.password_hash) : null
  const matches = await verifyPasswordConstantTime(input.password, stored)
  if (!person || !matches) {
    if (person) await recordLoginFailure(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, person.login)
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  const lockKey = person.login

  const { rows } = await pool.query<{ facility_user_id: string }>(
    `SELECT facility_user_id FROM person_memberships
     WHERE person_id = $1 AND site_id = $2 AND status = 'active'`,
    [personId, input.siteId],
  )
  const membership = rows[0]
  const member = membership
    ? await facilityAccountAt(pool, input.siteId, membership.facility_user_id)
    : null
  // Good password but no membership is not a lockout failure — the credential stood; the person
  // simply has no door here.
  if (!member) return { ok: false, code: 'ecosystem.membership_required' }
  const user: FacilityUserInfo = {
    userId: member.user_id,
    name: member.name,
    username: member.username,
    role: member.role,
  }

  const loaded = await loadLoginSiteRow(pool, input.siteId)
  if (!loaded.ok) return loaded
  // The same admission a facility password gets: the establishment's second-factor
  // rule binds the person whichever door they came through. A challenge is returned as is, and
  // `/facility/mfa/complete` finishes it — and writes the entry row below for this door.
  const issued = await admitToFacility(pool, {
    siteRow: loaded.siteRow,
    user,
    deviceId: input.deviceId,
    deviceLabel: input.deviceLabel,
    mfaTrustToken: input.mfaTrustToken,
    door: 'account',
  })
  // The counter clears only once the WHOLE proof stood (password and any second factor). Clearing
  // on the password alone would let anyone holding it reset the lockout before every code guess;
  // MFA-complete clears via auditCompletedEntry when a challenge was owed.
  if (issued.ok) await recordLoginSuccess(pool, 'ecosystem', ECOSYSTEM_LOCK_SITE, lockKey)
  if (!issued.ok) return issued
  // The site is the row's own `site_id`; the target is the workstation this entry enrolled.
  await audit(pool, {
    siteId: input.siteId,
    userId: user.userId,
    deviceId: input.deviceId,
    action: 'ecosystem.enter',
    targetType: 'Device',
    targetId: input.deviceId,
  })
  return issued
}
