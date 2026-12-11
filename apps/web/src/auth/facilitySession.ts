import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { User } from '@kenelafia/domain/entities'
import { type FacilityLoginResponse, isRole } from '@kenelafia/api-contract'
import {
  authenticate,
  authenticateByUserId,
  findUserByUsername,
  type AuthenticatedSession,
} from '@/auth/session'
import { ensureLocalWorkstation } from '@/auth/enrollment'
import { ensureUserVaultWrap, KeyVaultError, publishKeyVault } from '@/auth/keyVaultSync'
import { reconcileUsernames, syncHousekeepingContext } from '@/auth/usernameCollision'
import { loadMfaTrust, saveMfaTrust } from '@/auth/mfaTrust'
import {
  facilityLogin,
  completeFacilityMfa,
  beginFacilityMfaWebAuthn,
  FacilityHttpError,
} from '@/api/facility'
import { startAuthentication } from '@simplewebauthn/browser'
import { saveSyncToken, syncTokenBelongsTo, savePersonSession, loadPersonSession } from '@/sync/config'
import { checkSyncHealth } from '@/sync/enroll'
import { requiresPlatformProvisioning } from '@/app/platformRouting'
import { logFailure } from '@/telemetry/consoleSafe'
import { rememberAttestedRole } from '@/auth/attestedRole'
import {
  ACCOUNT_CLOSED_CODES,
  ACCOUNT_INACTIVE_CODE,
  forgetDeactivated,
  isDeactivatedHere,
  rememberDeactivated,
  USER_ACCESS_ENDED_CODE,
  USER_DEACTIVATED_CODE,
} from '@/auth/deactivation'
import { facilityToday, userAccessEnd } from '@/auth/accessEnd'
import { isIdleHere } from '@/auth/idleAccount'

export class FacilityLoginError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'FacilityLoginError'
  }
}

/** The two problem codes that mean "the password stood; a second factor is owed". */
export const MFA_CHALLENGE_CODES: ReadonlySet<string> = new Set([
  'auth.mfa_required',
  'auth.mfa_enrollment_required',
])

/**
 * Codes after which the ticket in hand is dead: the sign-in starts again from the password.
 * Anything else (a wrong code) keeps the ticket and lets the person type again.
 */
export const MFA_RESTART_CODES: ReadonlySet<string> = new Set([
  'auth.mfa_ticket_invalid',
  'auth.mfa_attempts_exhausted',
  'auth.mfa_locked',
  'site.suspended',
  'site.not_found',
])

export class FacilityMfaChallenge extends Error {
  constructor(
    readonly code: string,
    readonly ticket: string,
    readonly otpauthUrl?: string,
    readonly totpSecret?: string,
    readonly webauthnAvailable?: boolean,
  ) {
    super(code)
    this.name = 'FacilityMfaChallenge'
  }
}

export interface FacilitySessionResult {
  site: SiteSingleton
  auth: AuthenticatedSession
  /** Shown once when recovery is enabled on first vault creation. */
  recoveryKey?: string
}

/** Why the local half of a remote sign-in failed; each door names it in its own words. */
export class LocalBootstrapError extends Error {
  constructor(readonly reason: 'bootstrap_failed' | 'password_mismatch' | 'key_not_shared') {
    super(reason)
    this.name = 'LocalBootstrapError'
  }
}

/**
 * The server's role for this person, refused when this build does not know it: an unvalidated cast
 * would let the workstation keep a device token and session for a role `permissionsFor` cannot
 * reason about, even though it would grant nothing. A role the PWA does not know is version skew.
 */
function mapFacilityRole(role: string): User['role'] {
  if (isRole(role)) return role
  logFailure(
    'facilitySession.unknownRole',
    new Error('The server returned a role this build does not know.'),
  )
  throw new LocalBootstrapError('bootstrap_failed')
}

/**
 * The tail every remote sign-in shares: store the device token, person session, and "remember this
 * workstation" secret the server handed out, then open (or create) the local sealed database and
 * sign in locally with the same password. One function, so the three doors cannot drift.
 */
export async function completeRemoteLogin(
  rt: AppRuntime,
  remote: FacilityLoginResponse,
  password: string,
): Promise<FacilitySessionResult> {
  // Before anything is stored: an unknown role ends the sign-in here.
  const role = mapFacilityRole(remote.user.role)
  // The server's statement of this person's role caps the local row's.
  rememberAttestedRole(remote.site.siteId, remote.user.userId, role)
  saveSyncToken(remote.deviceToken, remote.site.siteId, remote.user.userId)
  // The server accepted this person, so any remembered deactivation is forgotten.
  forgetDeactivated(remote.site.siteId, remote.user.userId)
  savePersonSession(remote.personSession, remote.site.siteId, remote.personSessionExpiresAt)
  if (remote.mfaTrustToken) saveMfaTrust(remote.site.siteId, remote.user.userId, remote.mfaTrustToken)
  await recordStationNumber(rt, remote.stationNo)

  let bootstrapped
  let auth
  try {
    bootstrapped = await ensureLocalWorkstation(rt, remote.site, remote.user, password, role)
    // Collapse a username collision before unlock: a passwordless pull duplicate must not keep the
    // login the server just granted to this person.
    const housekeeping = await syncHousekeepingContext(rt.db)
    await reconcileUsernames(rt.db, housekeeping ?? undefined)
    // After a collision rename, the wrap may still sit on the twin — mint before unlock.
    await ensureUserVaultWrap(rt.db, remote.user.userId, password)
    // Unlock the server's account id — not a username search that could still hit a twin row.
    // The server just admitted this person: its answer on the last day wins over a stale local day.
    auth = await authenticateByUserId(
      rt,
      bootstrapped.site,
      remote.user.userId,
      password,
      'server-admitted',
    )
  } catch (err) {
    logFailure('facilitySession.postLoginBootstrap', err)
    if (err instanceof KeyVaultError) throw new LocalBootstrapError('key_not_shared')
    throw new LocalBootstrapError('bootstrap_failed')
  }
  if (!auth) throw new LocalBootstrapError('password_mismatch')
  // Push this workstation's offline key-vault changes and pull others' wraps. Best effort: the
  // sign-in stands either way; awaited so no publication outlives the sign-in it belongs to.
  await publishKeyVault(rt.db, remote.site.siteId, { userId: remote.user.userId, password }).catch(
    (err) => logFailure('facilitySession.publishKeyVault', err),
  )
  return { site: bootstrapped.site, auth, recoveryKey: bootstrapped.recoveryKey }
}

/**
 * Keep the number the server gave this workstation: from now on its receipts are numbered
 * in its own series. Written once; a later sign-in returns the same number.
 */
async function recordStationNumber(rt: AppRuntime, stationNo: number | undefined): Promise<void> {
  if (typeof stationNo !== 'number' || rt.device.stationNo === stationNo) return
  const device = { ...rt.device, stationNo }
  await rt.db.singletons.put(device)
  rt.device.stationNo = stationNo
}

/** The facility door names every local failure `local_login_failed`. */
async function finishAsFacility(
  rt: AppRuntime,
  remote: FacilityLoginResponse,
  password: string,
): Promise<FacilitySessionResult> {
  try {
    return await completeRemoteLogin(rt, remote, password)
  } catch (err) {
    if (err instanceof LocalBootstrapError) {
      throw new FacilityLoginError(
        err.reason === 'key_not_shared' ? 'key_not_shared' : 'local_login_failed',
      )
    }
    throw err
  }
}

/**
 * Login path for production: local-first when possible, server facility login when
 * bootstrap or device not enrolled.
 */
export async function loginWithFacility(
  rt: AppRuntime,
  site: SiteSingleton | null,
  input: {
    username: string
    password: string
    installationKey?: string
  },
): Promise<FacilitySessionResult> {
  const normalized = input.username.trim().toLowerCase()
  const localUser = site ? await findUserByUsername(rt, normalized) : null
  // Remembered from the server's own refusal. Online, the server is asked again below and
  // answers for itself; offline, this is the only voice, and it must not read as a wrong password.
  const deactivatedHere = site && localUser ? isDeactivatedHere(site.siteId, localUser.id) : false
  // Past the person's last day as this workstation knows it. The same rule: the server answers for
  // itself when asked (an administrator may have moved the day on another workstation since this
  // one pulled), so this refuses only where the workstation decides alone.
  const endedHere = site && localUser ? userAccessEnd(localUser, facilityToday(site)) === 'ended' : false
  // Unused here for longer than the facility allows. The same rule again: online the server counts
  // the person's sign-ins on every workstation. Offline it must not read as a wrong password.
  const idleHere = site && localUser ? isIdleHere(localUser, site) : false

  // Local shortcut: only for the user the device token already belongs to, and who still holds a
  // person-session JWT — without it, mutating sync would fail closed on the server. On a shared
  // workstation, the token's mere presence is not enough: a next user taking it would inherit the
  // server identity bound to `devices.user_id`, so sync and the access log would act under the
  // departed user's role. Otherwise the server path below re-links `devices.user_id`; offline,
  // local login stays possible further down without inheriting someone else's identity.
  if (
    site &&
    localUser?.passwordHash &&
    !endedHere &&
    syncTokenBelongsTo(site.siteId, localUser.id) &&
    loadPersonSession(site.siteId)
  ) {
    const auth = await authenticate(rt, site, normalized, input.password)
    if (auth) {
      return { site, auth }
    }
  }

  if (!requiresPlatformProvisioning()) {
    if (!site || !localUser?.passwordHash) {
      throw new FacilityLoginError('offline_login_unavailable')
    }
    if (endedHere) throw new FacilityLoginError(USER_ACCESS_ENDED_CODE)
    if (idleHere) throw new FacilityLoginError(ACCOUNT_INACTIVE_CODE)
    const auth = await authenticate(rt, site, normalized, input.password)
    if (!auth) throw new FacilityLoginError('invalid_credentials')
    return { site, auth }
  }

  const signInWithoutServer = async (): Promise<FacilitySessionResult> => {
    if (endedHere) throw new FacilityLoginError(USER_ACCESS_ENDED_CODE)
    if (idleHere) throw new FacilityLoginError(ACCOUNT_INACTIVE_CODE)
    if (deactivatedHere) throw new FacilityLoginError(USER_DEACTIVATED_CODE)
    if (site && localUser?.passwordHash) {
      const auth = await authenticate(rt, site, normalized, input.password)
      if (auth) return { site, auth }
    }
    throw new FacilityLoginError('server_offline')
  }

  if (!(await checkSyncHealth())) return signInWithoutServer()

  // A successful password proof on the server decides whether this workstation may enrol. The
  // installation key is optional — it still names a site via `findSiteByInstallationKey` — but
  // identifier + password alone must be enough, or a first visit to a hosted URL dead-ends.
  let remote
  try {
    remote = await facilityLogin({
      siteId: site?.siteId,
      username: normalized,
      password: input.password,
      deviceId: rt.device.deviceId,
      deviceLabel: rt.device.label,
      installationKey: input.installationKey?.trim(),
      // The secret is keyed by the person this workstation knows under that username. A first
      // visit, or someone this workstation never signed in, has none — and is challenged.
      mfaTrustToken: loadMfaTrust(site?.siteId, localUser?.id),
    })
  } catch (err) {
    if (err instanceof FacilityHttpError && MFA_CHALLENGE_CODES.has(err.code) && err.mfaTicket) {
      throw new FacilityMfaChallenge(
        err.code,
        err.mfaTicket,
        err.otpauthUrl,
        err.totpSecret,
        err.webauthnAvailable,
      )
    }
    // The health answer is a few seconds old: the server lost its database since. It judged
    // nothing, so this is the same as being offline.
    if (err instanceof FacilityHttpError && err.code === 'database.unavailable') {
      return signInWithoutServer()
    }
    if (err instanceof FacilityHttpError) {
      // The server says an account is closed only to someone who proved its password. Remembered,
      // so that unplugging the network does not open what the server just refused.
      if (site && localUser && ACCOUNT_CLOSED_CODES.has(err.code)) {
        rememberDeactivated(site.siteId, localUser.id)
      }
      throw new FacilityLoginError(err.code)
    }
    throw err
  }
  return finishAsFacility(rt, remote, input.password)
}

/**
 * Second step of a challenged facility sign-in: the code, then the same tail as an unchallenged
 * one. The password is the one typed at the first step — the screen keeps it read-only meanwhile,
 * because it is what seals the local database.
 */
export async function finishFacilityMfa(
  rt: AppRuntime,
  password: string,
  ticket: string,
  code: string,
): Promise<FacilitySessionResult> {
  let remote
  try {
    remote = await completeFacilityMfa({ ticket, code: code.trim() })
  } catch (err) {
    if (err instanceof FacilityHttpError) throw new FacilityLoginError(err.code)
    throw err
  }
  return finishAsFacility(rt, remote, password)
}

/**
 * Second step of a challenged facility sign-in via passkey (WebAuthn).
 * Begins assertion with the open ticket, prompts the authenticator, then completes.
 */
export async function finishFacilityMfaWithPasskey(
  rt: AppRuntime,
  password: string,
  ticket: string,
): Promise<FacilitySessionResult> {
  let remote
  try {
    const began = await beginFacilityMfaWebAuthn(ticket)
    const assertion = await startAuthentication({ optionsJSON: began.options })
    remote = await completeFacilityMfa({
      ticket,
      webauthn: {
        challenge: began.options.challenge,
        response: assertion as unknown as Record<string, unknown>,
      },
    })
  } catch (err) {
    if (err instanceof FacilityHttpError) throw new FacilityLoginError(err.code)
    throw err
  }
  return finishAsFacility(rt, remote, password)
}
