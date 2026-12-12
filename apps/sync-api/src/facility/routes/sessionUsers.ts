import { Hono } from 'hono'
import type pg from 'pg'
import {
  type FacilitySessionRenewResponse,
  type FacilityUpsertUserRequest,
} from '@kenelafia/api-contract'
import { isRole, isUuidV4, parsePasswordHash } from '@kenelafia/api-contract'
import { accessAuditSessionId } from '../../audit/accessAuditDigest.js'
import { getAuth, holdsPermission, requirePermission } from '../../auth/auth.js'
import {
  facilityRefreshPersonSession,
  facilityLogoutPerson,
  readFacilityUserRole,
  reopenIdleAccount,
  upsertFacilityUser,
} from '../service.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import { clientIpFromRequest, loginRateLimiter } from '../../runtime/rateLimit.js'
import { getPersonSession } from '../../auth/personSessionScope.js'
import { renewPersonSession, requireFreshAuth } from '../../auth/personSession.js'
import { BODY_REQUIRED, isPlainObject, requiredFields } from '../../runtime/body.js'

export function createFacilitySessionUsersRoutes(pool: pg.Pool): Hono {
  const authed = new Hono()

  /**
   * Refresh person-session JWT without rotating the device bearer.
   * Device bearer required; body is username+password. Does NOT require an existing person JWT
   * (that is what we are minting) — the one exemption of this group in `personSessionScope.ts`.
   */
  authed.post('/session', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = loginRateLimiter.take(`facility-session:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const username = typeof raw.username === 'string' ? raw.username : ''
    const password = typeof raw.password === 'string' ? raw.password : ''
    const missing = requiredFields({ username, password })
    if (missing.length > 0) return validationProblem(c, missing)
    const result = await facilityRefreshPersonSession(pool, auth, { username, password })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  /**
   * Slide a live person session: no password, a fresh TTL, the same `auth_time`.
   *
   * Reachable only with a VALID person JWT bound to this device and its live user — the group
   * middleware refused everything else before this line — so a lapsed session cannot be revived
   * here: that takes `POST /session` and the password. Past the ceiling counted from the last
   * password proof the answer is `auth.reauthentication_required`, which the PWA surfaces as
   * "sign in again".
   */
  authed.post('/session/renew', async (c) => {
    const renewed = await renewPersonSession(getPersonSession(c))
    if (!renewed.ok) return problem(c, renewed.code)
    const body: FacilitySessionRenewResponse = {
      personSession: renewed.session.token,
      personSessionExpiresAt: renewed.session.expiresAt.toISOString(),
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  /**
   * Invalidate every person JWT for the signed-in facility user. Requires a live
   * person session — that is the credential being cut. The device bearer stays enrolled.
   */
  authed.post('/logout', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.person_device_mismatch')
    await facilityLogoutPerson(pool, auth.siteId, auth.userId)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  authed.post('/users', async (c) => {
    const auth = getAuth(c)
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const body = raw as unknown as FacilityUpsertUserRequest
    const missingUserFields = requiredFields({
      userId: body.userId,
      username: body.username,
      name: body.name,
      role: body.role,
      'passwordHash.hash': body.passwordHash?.hash,
      'passwordHash.salt': body.passwordHash?.salt,
    })
    if (missingUserFields.length > 0) return validationProblem(c, missingUserFields)

    // The role must be one of the known ones BEFORE it lands in the free-text column. Downstream
    // is already fail-closed (an unknown role resolves to zero permissions), but that failure is
    // silent: the account exists, looks provisioned, and can do nothing — a support case instead
    // of a 422 at the write boundary. `isRole` derives from ROLE_PERMISSIONS, so no second list.
    if (!isRole(body.role)) {
      return validationProblem(c, [{ field: 'role', code: 'validation.invalid_format' }])
    }

    const storedRole = await readFacilityUserRole(pool, auth.siteId, body.userId)

    // KDF parameter floor: refuse client-supplied `{iterations: 1}` / short salts before
    // they can land in facility_users. Shape presence above is not enough — parse is the gate.
    const passwordHash = parsePasswordHash(body.passwordHash)
    if (!passwordHash) {
      return validationProblem(c, [{ field: 'passwordHash', code: 'validation.invalid_format' }])
    }
    // Plaintext password is not on this wire (client sends the hash). Breach refusal for the
    // offline deny-list already ran in the browser; the online HIBP check needs the plaintext and
    // runs on paths that still see it (platform bootstrap, ecosystem register). Argon2id params
    // below the floor are already refused by parsePasswordHash.

    /**
     * Server-side RBAC: the client's check is not a check. A role guard that lives only in the
     * browser (`userManagement.ts`) lets anything holding a device token POST role:'ItAdmin' and
     * mint an administrator, so this route enforces it again server-side.
     *
     * This route mirrors browser-created accounts (offline-first: the PWA owns the accounts, the
     * server follows). Two legitimate callers, two rules:
     *  - Self-service (`accountSelfService.ts`): a user pushes their own record after changing
     *    their password. Allowed without any role — but they may not change their own role, which
     *    would be self-promotion by the back door.
     *  - Administration (`userManagement.ts`): pushing someone else's record requires the
     *    `user:manage` permission, resolved from the database via the signed-in user (never from
     *    the request body).
     *
     * Devices enrolled with the shared secret carry no user: role is null, so every branch below
     * refuses.
     */
    const isSelf = auth.userId !== null && auth.userId === body.userId
    // Managing ANOTHER user's account (arbitrary role) is the `user:manage` act — reserved to the
    // facility administrator by the SSOT.
    const callerIsAdmin = await holdsPermission(c, 'user:manage')

    if (!isSelf && !callerIsAdmin) {
      return problem(c, 'auth.role_required')
    }
    if (isSelf && !callerIsAdmin) {
      // Self-service may not touch its own role: compare against the STORED role, not the body.
      if (storedRole !== undefined && storedRole !== body.role) {
        return problem(c, 'auth.role_change_forbidden')
      }
      // A non-admin cannot create an account that does not exist yet, even under their own id.
      if (storedRole === undefined) return problem(c, 'auth.role_required')
    }

    const saved = await upsertFacilityUser(pool, auth.siteId, {
      userId: body.userId,
      username: body.username,
      name: body.name,
      role: body.role,
      passwordHash,
      bySelf: isSelf,
    })
    if (!saved.ok) return problem(c, saved.code)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  /** An account manager gives a colleague closed for inactivity their access back. Audited. */
  authed.post('/users/:userId/reopen', async (c) => {
    const denied = await requirePermission(c, 'user:manage')
    if (denied) return denied
    const person = getPersonSession(c)
    const stepUp = requireFreshAuth(c, person)
    if (stepUp) return stepUp
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const userId = c.req.param('userId').trim()
    if (!isUuidV4(userId)) {
      return validationProblem(c, [{ field: 'userId', code: 'validation.invalid_uuid_v4' }])
    }
    const reopened = await reopenIdleAccount(pool, {
      siteId: auth.siteId,
      actorUserId: auth.userId,
      deviceId: auth.deviceId,
      sessionId: accessAuditSessionId(person.sub, person.authTime),
      userId,
    })
    if (!reopened.ok) return problem(c, reopened.code)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  return authed
}
