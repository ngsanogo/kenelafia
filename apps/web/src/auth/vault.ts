/** Key vault lifecycle beyond login (encryption at rest). */

import { loadVault, type AppRuntime } from '@/app/runtime'
import type { AuthenticatedSession } from './session'
import { recordSuccess } from './lockout'
import { SINGLETON, type SiteSingleton, type VaultSingleton } from '@kenelafia/domain/identity'
import { writeLocalVault } from './keyVaultSync'
import type { WriteContext } from '@/repo/repository'
import { hashPassword } from '@kenelafia/api-contract'
import {
  deriveSessionKeys,
  generateRecoveryKey,
  normalizeRecoveryKey,
  unwrapDekBytes,
  wrapDek,
} from '@/core/keyvault'

async function readVaultInTx(rt: AppRuntime): Promise<VaultSingleton | undefined> {
  return (await rt.db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
}

export async function recoverWithKeyAuth(
  rt: AppRuntime,
  site: SiteSingleton,
  userId: string,
  recoveryKey: string,
  newPassword: string,
): Promise<AuthenticatedSession | null> {
  if (site.security?.recoveryKeyEnabled !== true) return null
  const user = await rt.repos.users.get(userId)
  if (!user) return null
  const vault = await loadVault(rt.db)
  if (!vault?.data.recovery) return null
  const dekBytes = await unwrapDekBytes(vault.data.recovery, normalizeRecoveryKey(recoveryKey))
  if (!dekBytes) return null

  const passwordHash = await hashPassword(newPassword)
  const newWrap = await wrapDek(dekBytes, newPassword)
  const ctx: WriteContext = {
    siteId: site.siteId,
    deviceId: rt.device.deviceId,
    userId,
    role: user.role,
  }
  await rt.db.transaction('rw', ['users', 'changeLog', 'singletons'], async () => {
    await rt.repos.users.update(userId, { passwordHash }, ctx)
    const fresh = (await readVaultInTx(rt))?.data ?? vault.data
    await writeLocalVault(rt.db, { ...fresh, perUser: { ...fresh.perUser, [userId]: newWrap } }, [
      userId,
    ])
    await recordSuccess(rt.db, userId)
  })

  const refreshed = (await rt.repos.users.get(userId)) ?? user
  return {
    session: { user: refreshed, ctx, ...(await deriveSessionKeys(dekBytes)) },
    dekBytes,
  }
}

export async function regenerateRecoveryKey(
  rt: AppRuntime,
  userId: string,
  password: string,
): Promise<string | null> {
  const vault = await loadVault(rt.db)
  if (!vault) return null
  const userWrap = vault.data.perUser[userId]
  const dekBytes = userWrap ? await unwrapDekBytes(userWrap, password) : null
  if (!dekBytes) return null

  const recoveryKey = generateRecoveryKey()
  const recovery = await wrapDek(dekBytes, normalizeRecoveryKey(recoveryKey))
  await rt.db.transaction('rw', ['singletons'], async () => {
    const fresh = (await readVaultInTx(rt))?.data ?? vault.data
    await writeLocalVault(rt.db, { ...fresh, recovery }, ['recovery'])
  })
  return recoveryKey
}
