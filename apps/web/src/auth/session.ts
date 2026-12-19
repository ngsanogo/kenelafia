import { loadSite, loadVault, type AppRuntime } from '@/app/runtime'
import type { User } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { WriteContext } from '@/repo/repository'
import type { AccessActor } from '@/repo/accessLog'
import {
  verifyPassword,
  canWithOverrides,
  permissionsOfModulesOff,
  resolveModuleFlags,
  type ModuleFlagContext,
  type Permission,
  type PermissionOverrides,
  type PersonRights,
} from '@kenelafia/api-contract'
import { deriveSessionKeys, unlockDekBytes, type SessionKeys } from '@/core/keyvault'
import { loadUserPolicy } from '@/auth/userPolicy'
import type { ReadScope } from '@/auth/readGuard'
import { isDeactivatedHere } from '@/auth/deactivation'
import { facilityToday, userAccessEnd } from '@/auth/accessEnd'
import { attestedRole, resolveSessionAccess } from '@/auth/attestedRole'
import { pickUsernameMatch } from '@/auth/usernameCollision'
import { ensureUserVaultWrap } from '@/auth/keyVaultSync'
import { isIdleHere } from '@/auth/idleAccount'
import { logFailure } from '@/telemetry/consoleSafe'

/**
 * Local session (username + password auth, offline-first).
 * CryptoKeys and raw DEK live in React / JS memory only while unlocked — never in web storage.
 * F5 restores identity then LockOverlay; inactivity lock / logout purge keys.
 * Never log dekBytes. `ctx` is the ambient write context passed to every repository mutation.
 */
export interface AuthenticatedSession {
  session: Session
  /**
   * Raw DEK bytes when the vault was just unlocked — for in-memory key derivation only.
   * Never persist to web storage. Callers must drop the reference after unlocking.
   */
  dekBytes?: Uint8Array
}
export interface Session {
  user: User
  ctx: WriteContext
  /** Per-user RBAC overrides (UserPolicy), loaded at login. */
  permissionOverrides?: Partial<PermissionOverrides> | null
  /**
   * Data encryption key unlocked by the password at login.
   * Non-extractable CryptoKey in memory only. Absent on an unencrypted workstation.
   */
  dek?: CryptoKey
  /**
   * Pseudonymization key (Research module), derived from the DEK at unlock.
   * Non-extractable; present iff the DEK is. Used for stable irreversible cohort pseudonyms.
   */
  pseudonymKey?: CryptoKey
}

/** True when the profile exists but has no local password configured on this workstation. */
export function userNeedsPasswordSetup(user: User): boolean {
  return !user.passwordHash
}

export async function listActiveUsers(rt: AppRuntime): Promise<User[]> {
  return rt.repos.users.listActive()
}

/** Deactivated accounts (tombstones), for the admin reactivation UI. */
export async function listInactiveUsers(rt: AppRuntime): Promise<User[]> {
  return rt.repos.users.listDeleted()
}

/** Finds an active user by login username (case-insensitive). */
export async function findUserByUsername(rt: AppRuntime, username: string): Promise<User | null> {
  const normalized = username.trim().toLowerCase()
  if (!normalized) return null
  const users = await listActiveUsers(rt)
  // `username?.`: a legacy (pre-v13) or server-synced account may lack `username`; without the
  // guard, `.toLowerCase()` would throw and block login for every user on the workstation.
  //
  // After a sync, two rows can briefly share a login: prefer the one holding a local password, or
  // a passwordless pull duplicate wins `Array.find` and refuses a sign-in that should succeed.
  const matches = users.filter((u) => u.username?.toLowerCase() === normalized)
  return pickUsernameMatch(matches)
}

/** Access actor derived from the session — for the access log (§7.2). */
export function sessionActor(session: Session): AccessActor {
  return {
    siteId: session.ctx.siteId,
    deviceId: session.ctx.deviceId,
    userId: session.user.id,
    userName: session.user.name,
    role: session.user.role,
  }
}

/** The signed-in user's rights, for a service that checks them itself. */
export function sessionRights(session: Session): PersonRights {
  return { role: session.user.role, permissionOverrides: session.permissionOverrides ?? null }
}

/** True if the signed-in user may perform `permission` (role + UserPolicy overrides). */
export function sessionCan(session: Session, permission: Permission): boolean {
  return canWithOverrides(session.user.role, session.permissionOverrides, permission)
}

/**
 * The session as the facility's modules leave it: a permission that acts in a module the facility
 * does not run is revoked. Every screen asks {@link sessionCan}, so none offers an act the server
 * would park. The same object comes back when the modules take nothing away.
 */
export function sessionWithinModules(session: Session, site: ModuleFlagContext): Session {
  const revoked = new Set(session.permissionOverrides?.revoke ?? [])
  const off = permissionsOfModulesOff(resolveModuleFlags(site)).filter((p) => !revoked.has(p))
  if (off.length === 0) return session
  const permissionOverrides = {
    grant: session.permissionOverrides?.grant ?? [],
    revoke: [...revoked, ...off],
  }
  return { ...session, permissionOverrides, ctx: { ...session.ctx, permissionOverrides } }
}

/** Normalizes stored UserPolicy into session override shape (undefined = no policy row). */
export function permissionOverridesFromPolicy(
  policy: Awaited<ReturnType<typeof loadUserPolicy>>,
): Partial<PermissionOverrides> | undefined {
  if (!policy) return undefined
  return { grant: policy.grant, revoke: policy.revoke }
}

/** Deep equality for grant/revoke override lists (order-insensitive). */
export function permissionOverridesEqual(
  a?: Partial<PermissionOverrides> | null,
  b?: Partial<PermissionOverrides> | null,
): boolean {
  const key = (list: readonly Permission[] | undefined) =>
    [...(list ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('\0')
  return key(a?.grant) === key(b?.grant) && key(a?.revoke) === key(b?.revoke)
}

/** The signed-in person's own account row, read or stamped whatever their role. */
const OWN_ACCOUNT_SCOPE = {
  kind: 'system',
  reason: "session: the signed-in person's own account row",
  permits: ['admin:users'],
} as const satisfies ReadScope

/**
 * The password just opened this account here: the idle delay starts again (ADR 0004). Local only,
 * so written outside the repository: it must not travel, nor count as an edit of the record. A
 * failed stamp is reported and never refuses the session.
 */
async function recordSignInHere(rt: AppRuntime, userId: string): Promise<void> {
  const lastSuccessfulLoginAt = new Date().toISOString()
  await rt.readGuard
    .runAsSystem(OWN_ACCOUNT_SCOPE, async () => {
      await rt.db.users.update(userId, { lastSuccessfulLoginAt })
    })
    .catch((err: unknown) => logFailure('session.recordSignIn', err))
}

/**
 * Reloads UserPolicy from local DB into the in-memory session (hot refresh after sync or admin edit).
 * Returns `changed: true` when grant/revoke differ from the current session.
 */
export async function reloadSessionPolicy(
  rt: AppRuntime,
  session: Session,
): Promise<{ session: Session; changed: boolean }> {
  // The local row may have moved (a pull, an administrator's edit): re-resolve the role with the
  // same cap as at sign-in, so a demotion applies now and a promotion still cannot. `admin:users`
  // requires this elevation since an ordinary session cannot read account rows at all.
  const { user, permissionOverrides } = await rt.readGuard.runAsSystem(OWN_ACCOUNT_SCOPE, async () => {
    const row = (await rt.repos.users.get(session.user.id)) ?? session.user
    return sessionAccessFor(rt, session.ctx.siteId, row)
  })
  if (
    user.role === session.user.role &&
    permissionOverridesEqual(session.permissionOverrides, permissionOverrides)
  ) {
    return { session, changed: false }
  }
  return {
    session: {
      ...session,
      user: { ...session.user, role: user.role },
      permissionOverrides,
      ctx: { ...session.ctx, userName: user.name, role: user.role, permissionOverrides },
    },
    changed: true,
  }
}

function withExtraRevoke(
  overrides: Partial<PermissionOverrides> | undefined,
  revoke: readonly Permission[],
): Partial<PermissionOverrides> | undefined {
  if (revoke.length === 0) return overrides
  return {
    grant: overrides?.grant ?? [],
    revoke: [...new Set([...(overrides?.revoke ?? []), ...revoke])],
  }
}

/**
 * The account a session acts as, and its overrides: the stored row's role capped by the role the
 * server last attested for this person (`attestedRole.ts`), plus the person's
 * UserPolicy. A row whose role a pull widened cannot widen the session.
 */
async function sessionAccessFor(
  rt: AppRuntime,
  siteId: string,
  row: User,
): Promise<{ user: User; permissionOverrides: Partial<PermissionOverrides> | undefined }> {
  const policy = await loadUserPolicy(rt, row.id)
  const access = resolveSessionAccess(row.role, attestedRole(siteId, row.id))
  return {
    user: access.role === row.role ? row : { ...row, role: access.role },
    permissionOverrides: withExtraRevoke(permissionOverridesFromPolicy(policy), access.revoke),
  }
}

/**
 * How a local unlock after a password check decides the last-day and idle doors. After a
 * successful server admission the server has already answered them; a stale local `accessEndsOn`,
 * or a workstation this person rarely uses, must not undo it (ADR 0001, ADR 0004).
 */
export type LocalDoorMode = 'workstation' | 'server-admitted'

async function sessionFromVerifiedUser(
  rt: AppRuntime,
  site: SiteSingleton,
  row: User,
  password: string,
  doors: LocalDoorMode = 'workstation',
): Promise<AuthenticatedSession | null> {
  if (!row.passwordHash) return null
  const ok = await verifyPassword(password, row.passwordHash)
  if (!ok) return null
  // The server cut this person and this workstation heard it: every local door — the
  // offline sign-in, the unlock, the shortcut of a remembered session — goes through here.
  if (isDeactivatedHere(site.siteId, row.id)) return null
  // Past the last day as this workstation knows it (ADR 0001): same door as deactivation,
  // unless the server just admitted this person and its answer wins over a stale local day.
  if (doors === 'workstation' && userAccessEnd(row, facilityToday(site)) === 'ended') return null
  if (doors === 'workstation' && isIdleHere(row, site)) return null
  const { user, permissionOverrides } = await sessionAccessFor(rt, site.siteId, row)
  const { keys, dekBytes } = await unlockSessionKeys(rt, user.id, password)
  const session: Session = {
    user,
    permissionOverrides,
    ctx: {
      siteId: site.siteId,
      deviceId: rt.device.deviceId,
      userId: user.id,
      userName: user.name,
      role: user.role,
      permissionOverrides,
    },
    ...keys,
  }
  await recordSignInHere(rt, user.id)
  return { session, dekBytes }
}

export async function authenticate(
  rt: AppRuntime,
  site: SiteSingleton,
  username: string,
  password: string,
): Promise<AuthenticatedSession | null> {
  const row = await findUserByUsername(rt, username)
  if (!row) return null
  return sessionFromVerifiedUser(rt, site, row, password)
}

/**
 * Unlock the local account the server just accepted — by its id, not by username.
 *
 * A sync collision can leave two rows under one login; looking up by username alone could pick
 * the passwordless duplicate and refuse a sign-in the server already approved.
 *
 * `doors: 'server-admitted'` after a successful facility login: the server already refused or
 * allowed the last day, so a stale local copy must not block the sealed unlock.
 */
export async function authenticateByUserId(
  rt: AppRuntime,
  site: SiteSingleton,
  userId: string,
  password: string,
  doors: LocalDoorMode = 'workstation',
): Promise<AuthenticatedSession | null> {
  const row = await rt.repos.users.get(userId)
  if (!row) return null
  return sessionFromVerifiedUser(rt, site, row, password, doors)
}

export async function login(
  rt: AppRuntime,
  site: SiteSingleton,
  username: string,
  password: string,
): Promise<Session | null> {
  const auth = await authenticate(rt, site, username, password)
  return auth?.session ?? null
}

/**
 * Unlocks session keys from the vault with the password (DEK + pseudonym key).
 * Returns empty keys when no vault exists (unencrypted workstation) — login still succeeds.
 * `dekBytes` is returned so callers can keep keys in memory for the tab lifetime; never persist
 * them to web storage. Callers must not log it.
 */
export async function unlockSessionKeys(
  rt: AppRuntime,
  userId: string,
  password: string,
): Promise<{ keys: Partial<SessionKeys>; dekBytes?: Uint8Array }> {
  const vault = await loadVault(rt.db)
  if (!vault) return { keys: {} }
  let bytes = await unlockDekBytes(vault.data, userId, password)
  if (!bytes) {
    // Collision twin still holds the wrap: mint ours, then unlock (ensureUserVaultWrap).
    if (await ensureUserVaultWrap(rt.db, userId, password)) {
      const refreshed = await loadVault(rt.db)
      bytes = refreshed ? await unlockDekBytes(refreshed.data, userId, password) : null
    }
  }
  if (!bytes) return { keys: {} }
  return { keys: await deriveSessionKeys(bytes), dekBytes: bytes }
}

/**
 * Why the lock overlay must not open the screen. `bad-password` counts toward lockout;
 * the others close the session — the person may not sit behind this record any longer.
 */
export type UnlockOutcome =
  | { ok: true; auth: AuthenticatedSession }
  | { ok: false; reason: 'bad-password' | 'access-ended' | 'deactivated' | 'idle' }

/** Re-unlocks DEK/pseudonym keys for an existing session (after screen lock). */
export async function unlockSessionWithPassword(
  rt: AppRuntime,
  session: Session,
  password: string,
): Promise<UnlockOutcome> {
  // The stored row, not the session's copy: a last day, a deactivation or a new password may have
  // reached this workstation since the sign-in, and the copy would never show it.
  const row = await rt.readGuard.runAsSystem(OWN_ACCOUNT_SCOPE, () =>
    rt.repos.users.get(session.user.id),
  )
  const passwordHash = row?.passwordHash ?? session.user.passwordHash
  if (!passwordHash || !(await verifyPassword(password, passwordHash))) {
    return { ok: false, reason: 'bad-password' }
  }
  // Same doors as {@link sessionFromVerifiedUser}: a lock must not reopen what sign-in refuses.
  // No stored row means its tombstone arrived: the account was deactivated.
  if (!row || isDeactivatedHere(session.ctx.siteId, session.user.id)) {
    return { ok: false, reason: 'deactivated' }
  }
  const site = await loadSite(rt.db)
  if (userAccessEnd(row, facilityToday(site)) === 'ended') {
    return { ok: false, reason: 'access-ended' }
  }
  if (isIdleHere(row, site)) return { ok: false, reason: 'idle' }
  const { keys, dekBytes } = await unlockSessionKeys(rt, session.user.id, password)
  // Someone who only ever unlocks their screen would otherwise read as idle here.
  await recordSignInHere(rt, session.user.id)
  return { ok: true, auth: { session: { ...session, ...keys }, dekBytes } }
}
