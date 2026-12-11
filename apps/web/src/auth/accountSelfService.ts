/**
 * Self-service account updates — display name and password for the signed-in user.
 */

import { loadSite, loadVault, type AppRuntime } from '@/app/runtime'
import type { User } from '@kenelafia/domain/entities'
import { SINGLETON, type VaultSingleton } from '@kenelafia/domain/identity'
import { writeLocalVault } from './keyVaultSync'
import { hashPassword, verifyPassword } from '@kenelafia/api-contract'
import { unwrapDekBytes, wrapDek } from '@/core/keyvault'
import { recordSuccess } from './lockout'
import type { Session } from './session'
import { unlockSessionKeys } from './session'
import { upsertFacilityUserOnServer } from '@/api/facility'
import { loadSyncToken } from '@/sync/config'
import { reprovePersonSession } from '@/sync/personSessionRenewal'
import { reportEvent } from '@/core/observability'

/**
 * Did the change reach the establishment server?
 *
 * `offline` — no server configured, or no sync token. `synced` — the server acknowledged it.
 * `failed` — it should have but did not.
 *
 * This matters on a password change: credentials never cross the sync wire, so the direct
 * facility push is the only delivery path, with no retry. On `failed`, the server still holds the
 * previous hash — the old password keeps working elsewhere, so the caregiver must be told.
 */
type ServerSyncStatus = 'synced' | 'offline' | 'failed'

export type AccountUpdateResult =
  | { ok: true; user: User; session: Session; serverSync: ServerSyncStatus }
  | { ok: false; reason: 'wrong-password' | 'not-found' | 'no-password' }

async function readVaultInTx(rt: AppRuntime): Promise<VaultSingleton | undefined> {
  return (await rt.db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
}

async function syncUserToServer(
  rt: AppRuntime,
  user: User,
  passwordHash?: User['passwordHash'],
  /** Current password when the caller just proved it — refreshes step-up before the POST. */
  freshPassword?: string,
): Promise<ServerSyncStatus> {
  const site = await loadSite(rt.db)
  if (!site || !loadSyncToken(site.siteId)) return 'offline'
  const hash = passwordHash ?? user.passwordHash
  if (!hash) return 'offline'
  try {
    // Awaited, not fire-and-forget: the caller needs the outcome to tell the caregiver whether
    // their old password is still live somewhere. Offline-first forbids failing the change, so
    // failure is reported, never raised. Re-prove when the person just typed their password, so
    // step-up cannot leave the server on the previous hash.
    const username = user.username?.trim()
    if (freshPassword && username) {
      await reprovePersonSession(site.siteId, { username, password: freshPassword })
    }
    await upsertFacilityUserOnServer(site.siteId, {
      userId: user.id,
      username: user.username,
      name: user.name,
      role: user.role,
      passwordHash: hash,
    })
    return 'synced'
  } catch (e: unknown) {
    reportEvent('auth.credential_push_failed', {
      errorName: e instanceof Error ? e.name : 'Other',
    })
    return 'failed'
  }
}

function sessionWithUser(session: Session, user: User): Session {
  return {
    ...session,
    user,
    ctx: { ...session.ctx, userId: user.id, userName: user.name, role: user.role },
  }
}

/** Updates the signed-in user's display name (login username stays unchanged). */
export async function updateOwnDisplayName(
  rt: AppRuntime,
  session: Session,
  name: string,
): Promise<AccountUpdateResult> {
  const trimmed = name.trim()
  if (!trimmed) return { ok: false, reason: 'not-found' }

  const user = await rt.repos.users.update(session.user.id, { name: trimmed }, session.ctx)
  const serverSync = await syncUserToServer(rt, user)
  return { ok: true, user, session: sessionWithUser(session, user), serverSync }
}

/**
 * Changes the signed-in user's password and re-wraps their vault entry when encryption is enabled.
 * When no local password exists yet, only the new password is required (first setup on this workstation).
 */
export async function changeOwnPassword(
  rt: AppRuntime,
  session: Session,
  currentPassword: string,
  newPassword: string,
): Promise<AccountUpdateResult> {
  const target = await rt.repos.users.get(session.user.id)
  if (!target) return { ok: false, reason: 'not-found' }

  const hasPassword = !!target.passwordHash
  if (hasPassword) {
    const ok = await verifyPassword(currentPassword, target.passwordHash!)
    if (!ok) return { ok: false, reason: 'wrong-password' }
  } else if (currentPassword.trim()) {
    return { ok: false, reason: 'no-password' }
  }

  const vault = await loadVault(rt.db)
  let dekBytes: Uint8Array | null = null
  if (vault && hasPassword) {
    const wrap = vault.data.perUser[target.id]
    dekBytes = wrap ? await unwrapDekBytes(wrap, currentPassword) : null
    if (wrap && !dekBytes) return { ok: false, reason: 'wrong-password' }
  }

  const passwordHash = await hashPassword(newPassword)
  const newWrap = dekBytes ? await wrapDek(dekBytes, newPassword) : null

  const user = await rt.db.transaction('rw', ['users', 'changeLog', 'singletons'], async () => {
    const updated = await rt.repos.users.update(target.id, { passwordHash }, session.ctx)
    if (newWrap) {
      const fresh = (await readVaultInTx(rt))?.data
      if (fresh) {
        await writeLocalVault(rt.db, { ...fresh, perUser: { ...fresh.perUser, [target.id]: newWrap } }, [
          target.id,
        ])
      }
    }
    await recordSuccess(rt.db, target.id)
    return updated
  })

  const { keys } = await unlockSessionKeys(rt, user.id, newPassword)
  const nextSession: Session = { ...sessionWithUser(session, user), ...keys }
  // Re-prove with the password the server still holds (the old one, or the new one on first setup).
  const serverSync = await syncUserToServer(
    rt,
    user,
    passwordHash,
    hasPassword ? currentPassword : newPassword,
  )
  return { ok: true, user, session: nextSession, serverSync }
}
