import { isAccountIdle } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { siteSecurity } from '@/auth/enrollment'

/**
 * Whether this workstation, deciding alone, refuses `user` for going unused (ADR 0004). It counts
 * from their last sign-in or unlock here, the only use it witnesses; online, the server counts
 * every workstation's and its answer wins.
 */
export function isIdleHere(
  user: Pick<User, 'role' | 'lastSuccessfulLoginAt'>,
  site: SiteSingleton | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const lastActiveMs = Date.parse(user.lastSuccessfulLoginAt ?? '')
  return isAccountIdle(
    { role: user.role, lastActiveMs: Number.isNaN(lastActiveMs) ? null : lastActiveMs },
    siteSecurity(site).inactiveAccountDays,
    nowMs,
  )
}
