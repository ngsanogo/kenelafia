/**
 * userManagement.ts — account administration for a facility (several staff accounts).
 *
 * The vault wraps the same site DEK under each user's password (`perUser`): adding an account or
 * resetting a password re-wraps that DEK, never re-encrypts the database. The session DEK is a
 * non-extractable key, so its bytes are re-derived via the administrator's password
 * (re-authentication).
 */

import { loadSite, loadVault, type AppRuntime } from '@/app/runtime'
import type { User } from '@kenelafia/domain/entities'
import { SINGLETON, type VaultSingleton } from '@kenelafia/domain/identity'
import { writeLocalVault } from './keyVaultSync'
import type { WriteContext } from '@/repo/repository'
import {
  assertPermission,
  can,
  hashPassword,
  isAcceptableUsername,
  isIsoDate,
  isRole,
} from '@kenelafia/api-contract'
import { recordSuccess } from './lockout'
import type { Session } from './session'
import { unwrapDekBytes, wrapDek } from '@/core/keyvault'
import { newUuid } from '@/core/ids'
import { reconcileUsernames } from './usernameCollision'
import { FacilityHttpError, upsertFacilityUserOnServer } from '@/api/facility'
import { loadSyncToken } from '@/sync/config'
import { reprovePersonSession } from '@/sync/personSessionRenewal'
import { requestPromptSync } from '@/sync/promptSync'
import { reportEvent } from '@/core/observability'

/**
 * Push a credential change to the server without failing the local write.
 * Same contract as `accountSelfService.syncUserToServer`: offline-first forbids aborting the
 * local change, but silence is forbidden too — count `auth.credential_push_failed`.
 *
 * The administrator already typed their password for the local vault unwrap; re-prove the person
 * session with that same password so `requireFreshAuth` on `POST /facility/users` does not leave
 * the server on the old hash while the local row moved.
 */
async function pushFacilityUserCredentials(
  siteId: string,
  admin: { username?: string; password: string },
  payload: Parameters<typeof upsertFacilityUserOnServer>[1],
): Promise<'pushed' | 'username-taken' | 'failed'> {
  try {
    const username = admin.username?.trim()
    if (username) {
      await reprovePersonSession(siteId, { username, password: admin.password })
    }
    await upsertFacilityUserOnServer(siteId, payload)
    return 'pushed'
  } catch (e: unknown) {
    // Another account of the facility holds the identifier — created on another workstation. A
    // named answer the caller acts on, not a failure to count.
    if (e instanceof FacilityHttpError && e.code === 'user.username_taken') return 'username-taken'
    reportEvent('auth.credential_push_failed', {
      errorName: e instanceof Error ? e.name : 'Other',
    })
    return 'failed'
  }
}

export type UserAdminResult =
  | { ok: true; user: User }
  | {
      ok: false
      reason:
        | 'wrong-password'
        | 'username-taken'
        | 'not-found'
        | 'last-administrator'
        | 'self'
        | 'unknown-role'
        | 'invalid-date'
    }

async function readVaultInTx(rt: AppRuntime): Promise<VaultSingleton | undefined> {
  return (await rt.db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
}

async function adminDekBytes(
  rt: AppRuntime,
  adminUserId: string,
  adminPassword: string,
): Promise<{ hasVault: boolean; dekBytes: Uint8Array | null }> {
  const vault = await loadVault(rt.db)
  if (!vault) return { hasVault: false, dekBytes: null }
  const wrap = vault.data.perUser[adminUserId]
  const dekBytes = wrap ? await unwrapDekBytes(wrap, adminPassword) : null
  return { hasVault: true, dekBytes }
}

async function isUsernameTaken(
  rt: AppRuntime,
  username: string,
  exceptUserId?: string,
): Promise<boolean> {
  const normalized = username.trim().toLowerCase()
  const users = await rt.repos.users.listActive()
  return users.some((u) => u.username?.toLowerCase() === normalized && u.id !== exceptUserId)
}

export async function addUser(
  rt: AppRuntime,
  admin: Session,
  adminPassword: string,
  input: {
    name: string
    username: string
    role: User['role']
    password: string
    /**
     * An id the caller derived, the same on every workstation (the demo's staff accounts): two
     * workstations creating the same account then write one row, not twins. A new id otherwise.
     */
    id?: string
  },
): Promise<UserAdminResult> {
  if (!can(admin.user.role, 'admin:users')) assertPermission(admin.user.role, 'user:manage')
  // The role comes from a <select> cast to `Role`: refuse a forged value before it lands in a row.
  if (!isRole(input.role)) return { ok: false, reason: 'unknown-role' }
  const username = input.username.trim().toLowerCase()
  if (!isAcceptableUsername(username)) return { ok: false, reason: 'username-taken' }
  if (await isUsernameTaken(rt, username)) return { ok: false, reason: 'username-taken' }

  const { hasVault, dekBytes } = await adminDekBytes(rt, admin.user.id, adminPassword)
  if (hasVault && !dekBytes) return { ok: false, reason: 'wrong-password' }

  const newUserId = input.id ?? newUuid()
  const passwordHash = await hashPassword(input.password)
  const newWrap = dekBytes ? await wrapDek(dekBytes, input.password) : null
  const ctx: WriteContext = { ...admin.ctx }

  // The server first, when this workstation reaches it: it alone sees every workstation's accounts,
  // and an identifier another desk already gave must be refused before a local account exists that
  // could never sign in anywhere else. Offline, the account is created here and pushed later.
  const site = await loadSite(rt.db)
  const online = site !== undefined && site !== null && Boolean(loadSyncToken(site.siteId))
  if (online) {
    const pushed = await pushFacilityUserCredentials(
      site.siteId,
      { username: admin.user.username, password: adminPassword },
      { userId: newUserId, username, name: input.name.trim(), role: input.role, passwordHash },
    )
    if (pushed === 'username-taken') return { ok: false, reason: 'username-taken' }
  }

  const user = await rt.db.transaction('rw', ['users', 'changeLog', 'singletons'], async () => {
    const created = await rt.repos.users.create(
      {
        id: newUserId,
        name: input.name.trim(),
        username,
        role: input.role,
        passwordHash,
      },
      ctx,
    )
    if (newWrap) {
      const fresh = (await readVaultInTx(rt))?.data
      if (fresh) {
        await writeLocalVault(rt.db, { ...fresh, perUser: { ...fresh.perUser, [newUserId]: newWrap } }, [
          newUserId,
        ])
      }
    }
    return created
  })
  await reconcileUsernames(rt.db, admin.ctx)
  const fresh = await rt.repos.users.get(user.id)
  return { ok: true, user: fresh ?? user }
}

export async function resetUserPassword(
  rt: AppRuntime,
  admin: Session,
  adminPassword: string,
  targetUserId: string,
  newPassword: string,
): Promise<UserAdminResult> {
  if (!can(admin.user.role, 'admin:users')) assertPermission(admin.user.role, 'user:manage')
  const target = await rt.repos.users.get(targetUserId)
  if (!target) return { ok: false, reason: 'not-found' }
  const { hasVault, dekBytes } = await adminDekBytes(rt, admin.user.id, adminPassword)
  if (hasVault && !dekBytes) return { ok: false, reason: 'wrong-password' }

  const passwordHash = await hashPassword(newPassword)
  const newWrap = dekBytes ? await wrapDek(dekBytes, newPassword) : null
  const ctx: WriteContext = { ...admin.ctx }

  const user = await rt.db.transaction('rw', ['users', 'changeLog', 'singletons'], async () => {
    const updated = await rt.repos.users.update(targetUserId, { passwordHash }, ctx)
    if (newWrap) {
      const fresh = (await readVaultInTx(rt))?.data
      if (fresh) {
        await writeLocalVault(
          rt.db,
          { ...fresh, perUser: { ...fresh.perUser, [targetUserId]: newWrap } },
          [targetUserId],
        )
      }
    }
    await recordSuccess(rt.db, targetUserId)
    return updated
  })
  const site = await loadSite(rt.db)
  if (site && loadSyncToken(site.siteId)) {
    await pushFacilityUserCredentials(
      site.siteId,
      { username: admin.user.username, password: adminPassword },
      {
        userId: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
        passwordHash,
      },
    )
  }
  return { ok: true, user }
}

export async function changeUserRole(
  rt: AppRuntime,
  admin: Session,
  targetUserId: string,
  role: User['role'],
): Promise<UserAdminResult> {
  if (!can(admin.user.role, 'admin:access')) assertPermission(admin.user.role, 'user:manage')
  const target = await rt.repos.users.get(targetUserId)
  if (!target) return { ok: false, reason: 'not-found' }
  if (!isRole(role)) return { ok: false, reason: 'unknown-role' }
  if (can(target.role, 'admin:users') && !can(role, 'admin:users') && (await isLastAdministrator(rt))) {
    return { ok: false, reason: 'last-administrator' }
  }
  const user = await rt.repos.users.update(targetUserId, { role }, admin.ctx)
  return { ok: true, user }
}

/**
 * Set, move or clear the last day `targetUserId` may sign in (`User.accessEndsOn`). The account
 * stays whole: past the day the server and every workstation refuse the person, and moving the day
 * ahead gives the access back with the same password. `user:manage` only, as the server polices it;
 * never on one's own account, as for a deactivation.
 */
export async function setAccessEnd(
  rt: AppRuntime,
  admin: Session,
  targetUserId: string,
  accessEndsOn: string | null,
): Promise<UserAdminResult> {
  assertPermission(admin.user.role, 'user:manage')
  if (targetUserId === admin.user.id) return { ok: false, reason: 'self' }
  if (accessEndsOn !== null && !isIsoDate(accessEndsOn)) return { ok: false, reason: 'invalid-date' }
  const target = await rt.repos.users.get(targetUserId)
  if (!target) return { ok: false, reason: 'not-found' }
  const user = await rt.repos.users.update(targetUserId, { accessEndsOn }, admin.ctx)
  // A day already past cuts the person on the server at the next sync: send it now.
  requestPromptSync()
  return { ok: true, user }
}

/**
 * Set or clear the number the profession gave `targetUserId` (`User.professionalNumber`). Unlike the
 * last day, an administrator may write their own: in a small practice they also prescribe.
 */
export async function setProfessionalNumber(
  rt: AppRuntime,
  admin: Session,
  targetUserId: string,
  typed: string,
): Promise<UserAdminResult> {
  assertPermission(admin.user.role, 'user:manage')
  const target = await rt.repos.users.get(targetUserId)
  if (!target) return { ok: false, reason: 'not-found' }
  const professionalNumber = typed.trim().replace(/\s+/g, ' ') || null
  const user = await rt.repos.users.update(targetUserId, { professionalNumber }, admin.ctx)
  return { ok: true, user }
}

export async function deactivateUser(
  rt: AppRuntime,
  admin: Session,
  targetUserId: string,
): Promise<UserAdminResult> {
  if (!can(admin.user.role, 'admin:users')) assertPermission(admin.user.role, 'user:manage')
  if (targetUserId === admin.user.id) return { ok: false, reason: 'self' }
  const target = await rt.repos.users.get(targetUserId)
  if (!target) return { ok: false, reason: 'not-found' }
  if (can(target.role, 'admin:users') && (await isLastAdministrator(rt))) {
    return { ok: false, reason: 'last-administrator' }
  }

  const user = await rt.repos.users.softDelete(
    targetUserId,
    'Account deactivated by an administrator',
    admin.ctx,
  )
  const vault = await loadVault(rt.db)
  if (vault?.data.perUser[targetUserId]) {
    await rt.db.transaction('rw', ['singletons'], async () => {
      const fresh = (await readVaultInTx(rt))?.data
      if (!fresh) return
      const rest = { ...fresh.perUser }
      delete rest[targetUserId]
      await writeLocalVault(rt.db, { ...fresh, perUser: rest }, [targetUserId])
    })
  }
  // The tombstone is what cuts the person on the server and on every workstation: send it
  // now rather than at the next sync interval.
  requestPromptSync()
  return { ok: true, user }
}

/**
 * Reactivate a deactivated account. Deactivation destroyed this user's DEK wrap, so reactivation
 * must set a fresh password and re-wrap the DEK — exactly like `addUser`. The tombstone is cleared
 * through `undelete` (op `'update'`; replicates as a field-aware LWW resurrection).
 */
export async function reactivateUser(
  rt: AppRuntime,
  admin: Session,
  adminPassword: string,
  targetUserId: string,
  newPassword: string,
): Promise<UserAdminResult> {
  if (!can(admin.user.role, 'admin:users')) assertPermission(admin.user.role, 'user:manage')
  const target = await rt.repos.users.getIncludingDeleted(targetUserId)
  if (!target) return { ok: false, reason: 'not-found' }
  if (target.deletedAt == null) return { ok: true, user: target } // already active: no-op
  // The username freed up on deactivation may since have been reused by another active account.
  if (target.username && (await isUsernameTaken(rt, target.username, targetUserId))) {
    return { ok: false, reason: 'username-taken' }
  }

  const { hasVault, dekBytes } = await adminDekBytes(rt, admin.user.id, adminPassword)
  if (hasVault && !dekBytes) return { ok: false, reason: 'wrong-password' }

  const passwordHash = await hashPassword(newPassword)
  const newWrap = dekBytes ? await wrapDek(dekBytes, newPassword) : null
  const ctx: WriteContext = { ...admin.ctx }

  const user = await rt.db.transaction('rw', ['users', 'changeLog', 'singletons'], async () => {
    // Clear the tombstone first so the subsequent password update (which refuses deleted rows) passes.
    await rt.repos.users.undelete(targetUserId, ctx)
    const updated = await rt.repos.users.update(targetUserId, { passwordHash }, ctx)
    if (newWrap) {
      const fresh = (await readVaultInTx(rt))?.data
      if (fresh) {
        await writeLocalVault(
          rt.db,
          { ...fresh, perUser: { ...fresh.perUser, [targetUserId]: newWrap } },
          [targetUserId],
        )
      }
    }
    await recordSuccess(rt.db, targetUserId)
    return updated
  })
  await reconcileUsernames(rt.db, admin.ctx)
  const site = await loadSite(rt.db)
  if (site && loadSyncToken(site.siteId)) {
    await pushFacilityUserCredentials(
      site.siteId,
      { username: admin.user.username, password: adminPassword },
      {
        userId: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
        passwordHash,
      },
    )
  }
  // Same urgency as the deactivation: the server lets the person back in only once this lands.
  requestPromptSync()
  const fresh = await rt.repos.users.get(user.id)
  return { ok: true, user: fresh ?? user }
}

async function isLastAdministrator(rt: AppRuntime): Promise<boolean> {
  const admins = (await rt.repos.users.listActive()).filter((u) => can(u.role, 'admin:users'))
  return admins.length <= 1
}
