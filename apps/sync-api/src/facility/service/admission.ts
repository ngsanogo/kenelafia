import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type {
  FacilityJoinResponse,
  FacilityLoginResponse,
  FacilitySessionResponse,
  FacilityUserInfo,
} from '@kenelafia/api-contract'
import { InvalidSiteSecurityError, parseSiteSecuritySettings } from '@kenelafia/api-contract'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../../auth/loginLockout.js'
import { deviceTokenExpiry, hashToken, newToken } from '../../auth/auth.js'
import { mintPersonSession } from '../../auth/personSession.js'
import { withTenant, withTransaction } from '../../db/db.js'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'
import {
  auditCompletedEntry,
  discardChallenge,
  findOpenChallenge,
  gateSecondFactor,
  recordProvenSignIn,
  redeemChallenge,
  redeemChallengeWithWebAuthn,
  rememberWorkstation,
  type MfaDoor,
} from '../../mfa/service.js'
import type { AuthenticationResponseJSON } from '../../mfa/webauthn.js'
import { markBootstrapActivated } from '../../platform/service.js'
import type { ProblemCode } from '@kenelafia/api-contract'
import {
  findSiteByInstallationKey,
  loadLoginSiteRow,
  siteInfoOrCorrupt,
  type LoginSiteRow,
} from './siteInfo.js'
import {
  deviceIsUnknown,
  facilityUserClosure,
  resolveSiteIdForLogin,
  verifyFacilityUser,
} from './credentials.js'
import { readFacilitySessionEpoch, recordSignIn } from './users.js'

export async function facilityJoin(
  pool: pg.Pool,
  installationKey: string,
): Promise<{ ok: true; body: FacilityJoinResponse } | { ok: false; code: ProblemCode }> {
  const key = installationKey.trim()
  if (!key) return { ok: false, code: 'enroll.installation_key_required' }

  const site = await findSiteByInstallationKey(pool, key)
  if (!site) return { ok: false, code: 'enroll.invalid_installation_key' }
  if (site.status === 'suspended') return { ok: false, code: 'site.suspended' }

  const info = siteInfoOrCorrupt(site)
  if (!info.ok) return info

  return {
    ok: true,
    body: {
      site: info.site,
      serverTime: new Date().toISOString(),
    },
  }
}

/** A refusal on the way in, carrying the challenge extensions when the refusal IS a challenge. */
export type FacilityAdmissionRefusal = {
  ok: false
  code: ProblemCode
  mfaTicket?: string
  otpauthUrl?: string
  totpSecret?: string
  webauthnAvailable?: boolean
}

export async function facilityLogin(
  pool: pg.Pool,
  input: {
    siteId?: string
    username: string
    password: string
    deviceId: string
    deviceLabel?: string
    installationKey?: string
    mfaTrustToken?: string
  },
): Promise<{ ok: true; body: FacilityLoginResponse } | FacilityAdmissionRefusal> {
  const resolved = await resolveSiteIdForLogin(pool, input)
  if (!resolved.ok) return resolved
  const siteId = resolved.siteId

  const loaded = await loadLoginSiteRow(pool, siteId)
  if (!loaded.ok) return loaded

  // Server-side brute-force lockout: a backstop when the PWA's own lockout is bypassed by a direct
  // API call. Same shared policy; on lockout we return the ordinary invalid_credentials so a
  // direct attacker gets no "when to retry" oracle.
  const lockKey = input.username.trim().toLowerCase()
  if (await isLoginLocked(pool, 'facility', siteId, lockKey)) {
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  const user = await verifyFacilityUser(pool, siteId, input.username, input.password)
  if (!user) {
    await recordLoginFailure(pool, 'facility', siteId, lockKey)
    await journalFacilityLoginFailure(pool, {
      siteId,
      deviceId: input.deviceId,
      username: lockKey,
    })
    return { ok: false, code: 'auth.invalid_credentials' }
  }

  const admitted = await admitToFacility(pool, {
    siteRow: loaded.siteRow,
    user,
    deviceId: input.deviceId,
    deviceLabel: input.deviceLabel,
    mfaTrustToken: input.mfaTrustToken,
    door: 'facility',
  })
  // The counter clears only once the WHOLE proof stood. Clearing it on the password
  // alone let anyone holding the password reset the lockout before every guess of the code.
  if (admitted.ok) await recordLoginSuccess(pool, 'facility', siteId, lockKey)
  return admitted
}

/**
 * Everything between "this person is proven" and "this workstation holds a session": the second
 * factor, then the session itself. Both doors come through here — the facility password
 * (`facilityLogin`) and the account entering one of its establishments (* `enterEstablishment`) — so the gate cannot be present on one and missing on the other.
 */
export async function admitToFacility(
  pool: pg.Pool,
  input: {
    siteRow: LoginSiteRow
    user: FacilityUserInfo
    deviceId: string
    deviceLabel?: string
    mfaTrustToken?: string
    door: MfaDoor
  },
): Promise<{ ok: true; body: FacilityLoginResponse } | FacilityAdmissionRefusal> {
  const siteId = input.siteRow.id
  // Before the second factor: a closed account is refused outright, never asked for a code.
  const closed = await facilityUserClosure(pool, siteId, input.user.userId)
  if (closed) return { ok: false, code: closed }
  let siteEnabled = false
  let mandatory = false
  try {
    const security = parseSiteSecuritySettings(input.siteRow.security_settings)
    siteEnabled = security.mfaNewDeviceEnabled
    mandatory = security.mfaMandatory
  } catch (err) {
    if (err instanceof InvalidSiteSecurityError) return { ok: false, code: 'site.security_corrupt' }
    throw err
  }

  const gate = await gateSecondFactor(pool, {
    siteId,
    user: input.user,
    deviceId: input.deviceId,
    deviceLabel: input.deviceLabel,
    siteEnabled,
    mandatory,
    trustToken: input.mfaTrustToken,
    door: input.door,
  })
  if (!gate.ok) return gate

  return issueFacilitySession(pool, {
    siteRow: input.siteRow,
    user: input.user,
    deviceId: input.deviceId,
    deviceLabel: input.deviceLabel,
    isNewDevice: await deviceIsUnknown(pool, siteId, input.deviceId),
  })
}

/**
 * Second step of a challenged sign-in (`POST /facility/mfa/complete`), whichever door opened it.
 *
 * The site is re-read with the same status rule as the first step: a facility suspended while
 * the code was being typed gets no session. On success the workstation is remembered for this
 * person — the response carries the secret once — and the door's own bookkeeping happens here:
 * the facility password's lockout clears, the account door's entry is journaled.
 *
 * Exactly one of `code` (TOTP) or `webauthn` (passkey) must be supplied.
 */
export async function completeFacilityMfa(
  pool: pg.Pool,
  input: {
    ticket: string
    code?: string
    webauthn?: { challenge: string; response: AuthenticationResponseJSON }
  },
): Promise<{ ok: true; body: FacilityLoginResponse } | { ok: false; code: ProblemCode }> {
  const hasCode = typeof input.code === 'string' && input.code.length > 0
  const hasWebauthn = input.webauthn != null
  if (hasCode === hasWebauthn) {
    // Both or neither — the route validates this too; refuse closed here for direct callers.
    return { ok: false, code: 'auth.mfa_invalid' }
  }

  const challenge = await findOpenChallenge(pool, input.ticket)
  if (!challenge) return { ok: false, code: 'auth.mfa_ticket_invalid' }

  const loaded = await loadLoginSiteRow(pool, challenge.siteId)
  if (!loaded.ok) {
    await discardChallenge(pool, challenge)
    return loaded
  }

  const redeemed = hasWebauthn
    ? await redeemChallengeWithWebAuthn(pool, challenge, input.webauthn!)
    : await redeemChallenge(pool, challenge, input.code!)
  if (!redeemed.ok) return redeemed

  const issued = await issueFacilitySession(pool, {
    siteRow: loaded.siteRow,
    user: redeemed.user,
    deviceId: challenge.deviceId,
    deviceLabel: challenge.deviceLabel,
    isNewDevice: await deviceIsUnknown(pool, challenge.siteId, challenge.deviceId),
  })
  if (!issued.ok) return issued

  const mfaTrustToken = await rememberWorkstation(
    pool,
    challenge.siteId,
    challenge.deviceId,
    redeemed.user.userId,
  )
  if (challenge.door === 'facility') {
    await recordProvenSignIn(pool, challenge.siteId, redeemed.user.username)
  } else {
    await auditCompletedEntry(pool, {
      siteId: challenge.siteId,
      userId: redeemed.user.userId,
      deviceId: challenge.deviceId,
    })
  }
  return { ok: true, body: { ...issued.body, mfaTrustToken } }
}

/**
 * Server-side journal of a failed facility password step — no password, no PHI.
 * `user_id` is unbound (the password did not prove a person); the username is not stored.
 */
async function journalFacilityLoginFailure(
  pool: pg.Pool,
  input: { siteId: string; deviceId: string; username: string },
): Promise<void> {
  try {
    await withTenant(pool, input.siteId, async (client) => {
      await insertAccessAuditRow(client, {
        id: randomUUID(),
        siteId: input.siteId,
        deviceId: input.deviceId,
        userId: '00000000-0000-4000-8000-000000000000',
        userIdAttested: 'unbound',
        authoritativeUserId: null,
        action: 'auth.login-failed',
        targetType: 'Session',
        targetId: input.deviceId,
        emergency: false,
        reason: null,
        at: new Date(),
        actorKind: 'user',
      })
    })
  } catch {
    // Journal failure must not change the login refusal the client already earned.
  }
}

/**
 * What a login does once the person is proven: enrol (or re-bind) the workstation and mint the
 * session pair. Two doors reach it — the facility password (`facilityLogin`) and the single
 * account entering one of its establishments (`enterEstablishment`). The proof differs;
 * what the workstation receives must not, or the two paths drift apart on the next change.
 */
async function issueFacilitySession(
  pool: pg.Pool,
  input: {
    siteRow: LoginSiteRow
    user: FacilityUserInfo
    deviceId: string
    deviceLabel?: string
    isNewDevice: boolean
  },
): Promise<{ ok: true; body: FacilityLoginResponse } | { ok: false; code: ProblemCode }> {
  const siteId = input.siteRow.id
  // Every session is minted here, whichever door proved the person — the facility password, the
  // account entering its establishment, a completed second factor. Checked again at this last
  // step so a deactivation that lands while a code is being typed still wins.
  const closed = await facilityUserClosure(pool, siteId, input.user.userId)
  if (closed) return { ok: false, code: closed }
  const deviceToken = newToken()
  const tokenHash = hashToken(deviceToken)
  // Bind the token to the user we JUST authenticated (`devices.user_id`): without this the server
  // knows which workstation calls, never which person — and no route can check a role.
  //
  // `WHERE devices.site_id = EXCLUDED.site_id`: `devices.id` is a GLOBAL key and a device id is
  // not a secret (it travels in every synced payload). Without the predicate, a person proven at
  // one site who names a workstation of ANOTHER site re-minted that workstation's bearer — the
  // takeover the `/enroll` upsert already guards against, still open on this path.
  const bound = await withTransaction(pool, async (client) => {
    const upserted = await client.query<{ station_no: number | null }>(
      `INSERT INTO devices (id, site_id, label, token_hash, user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label,
                                      token_hash = EXCLUDED.token_hash,
                                      user_id = EXCLUDED.user_id,
                                      expires_at = EXCLUDED.expires_at
       WHERE devices.site_id = EXCLUDED.site_id
       RETURNING station_no`,
      [
        input.deviceId,
        siteId,
        input.deviceLabel ?? null,
        tokenHash,
        input.user.userId,
        deviceTokenExpiry(),
      ],
    )
    if (upserted.rowCount === 0) return null
    const held = upserted.rows[0]?.station_no
    if (held != null) return held
    // First sign-in of this workstation: its station number, never handed out before at this
    // facility. The counter row is locked by the upsert until COMMIT.
    const allocated = await client.query<{ station_no: number }>(
      `INSERT INTO site_station_counters (site_id, next_no) VALUES ($1, 2)
       ON CONFLICT (site_id) DO UPDATE SET next_no = site_station_counters.next_no + 1
       RETURNING next_no - 1 AS station_no`,
      [siteId],
    )
    const stationNo = allocated.rows[0].station_no
    await client.query('UPDATE devices SET station_no = $2 WHERE id = $1', [input.deviceId, stationNo])
    return stationNo
  })
  if (bound === null) return { ok: false, code: 'enroll.device_conflict' }

  if (input.isNewDevice) {
    await markBootstrapActivated(pool, siteId)
  }

  const info = siteInfoOrCorrupt(input.siteRow)
  if (!info.ok) return info

  const sessionEpoch = await readFacilitySessionEpoch(pool, siteId, input.user.userId)
  const person = await mintPersonSession({
    userId: input.user.userId,
    siteId,
    deviceId: input.deviceId,
    sessionEpoch,
  })

  await recordSignIn(pool, siteId, input.user.userId)

  const body: FacilityLoginResponse = {
    user: input.user,
    site: info.site,
    deviceToken,
    personSession: person.token,
    personSessionExpiresAt: person.expiresAt.toISOString(),
    deviceEnrolled: true,
    stationNo: bound,
    serverTime: new Date().toISOString(),
  }
  return { ok: true, body }
}

/**
 * Mint a fresh person-session JWT without rotating the device bearer.
 *
 * Device must already be enrolled and bound to the authenticated user — the bearer proves the
 * workstation; username+password prove the person. Used when the ~20 min person JWT expires while
 * the longer-lived device token is still valid.
 */
export async function facilityRefreshPersonSession(
  pool: pg.Pool,
  auth: { siteId: string; deviceId: string; userId: string | null },
  input: { username: string; password: string },
): Promise<{ ok: true; body: FacilitySessionResponse } | { ok: false; code: ProblemCode }> {
  const lockKey = input.username.trim().toLowerCase()
  if (await isLoginLocked(pool, 'facility', auth.siteId, lockKey)) {
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  const user = await verifyFacilityUser(pool, auth.siteId, input.username, input.password)
  if (!user) {
    await recordLoginFailure(pool, 'facility', auth.siteId, lockKey)
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  await recordLoginSuccess(pool, 'facility', auth.siteId, lockKey)

  // Fail-closed: the person proving themselves must be the LIVE owner of this device token.
  // Otherwise a stolen device bearer + any valid facility password would mint a session for the
  // password holder while the token still answers as someone else.
  if (auth.userId === null || auth.userId !== user.userId) {
    return { ok: false, code: 'auth.person_device_mismatch' }
  }
  // The bearer gate already refused a deactivated or ended account; an idle one is refused only
  // where a session is minted, so this door asks as well.
  const closed = await facilityUserClosure(pool, auth.siteId, user.userId)
  if (closed) return { ok: false, code: closed }

  // Keep devices.user_id aligned (no token rotation) — belt and braces if a prior path left it null.
  await pool.query('UPDATE devices SET user_id = $1 WHERE id = $2 AND site_id = $3', [
    user.userId,
    auth.deviceId,
    auth.siteId,
  ])

  const person = await mintPersonSession({
    userId: user.userId,
    siteId: auth.siteId,
    deviceId: auth.deviceId,
    sessionEpoch: await readFacilitySessionEpoch(pool, auth.siteId, user.userId),
  })
  // Someone who only ever unlocks their screen signs in through here alone: without this stamp
  // they would read as idle while working every day.
  await recordSignIn(pool, auth.siteId, user.userId)

  return {
    ok: true,
    body: {
      user,
      personSession: person.token,
      personSessionExpiresAt: person.expiresAt.toISOString(),
      serverTime: new Date().toISOString(),
    },
  }
}
