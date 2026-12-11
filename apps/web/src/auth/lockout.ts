import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type AuthLockoutSingleton } from '@kenelafia/domain/identity'
import {
  LOGIN_FREE_ATTEMPTS,
  LOGIN_LOCK_BASE_MS,
  LOGIN_LOCK_MAX_MS,
  lockDurationMs,
  lockoutStatus,
  afterFailure,
  afterSuccess,
  type LockoutEntry,
  type LockoutStatus,
} from '@kenelafia/api-contract'

/**
 * Login brute-force protection — PWA persistence layer (§7.2 hardening).
 *
 * Offline-first login means an attacker holding the device can retry locally with no server to
 * rate-limit them: the lockout is the rate limit. State is persisted (Dexie singleton) so a lock
 * survives a page reload.
 *
 * The decision policy (thresholds, backoff) is shared with the server in `@kenelafia/api-contract`
 * so the two can never drift; this file keeps only the Dexie persistence around it.
 */

// Re-exported under the historical names so existing '@/auth/lockout' call sites keep working.
export const FREE_ATTEMPTS = LOGIN_FREE_ATTEMPTS
export const LOCK_BASE_MS = LOGIN_LOCK_BASE_MS
export const LOCK_MAX_MS = LOGIN_LOCK_MAX_MS
export { lockDurationMs, lockoutStatus, afterFailure, afterSuccess }
export type { LockoutEntry, LockoutStatus }

type LockoutMap = Record<string, LockoutEntry>

// ————————————————————————— Persistence (Dexie singleton) —————————————————————————

async function loadLockoutMap(db: KenelafiaDB): Promise<LockoutMap> {
  const rec = (await db.singletons.get(SINGLETON.authLockout)) as AuthLockoutSingleton | undefined
  return rec?.map ?? {}
}

export async function getLockout(db: KenelafiaDB, userId: string): Promise<LockoutEntry | undefined> {
  return (await loadLockoutMap(db))[userId]
}

async function putEntry(db: KenelafiaDB, userId: string, entry: LockoutEntry): Promise<void> {
  const map = await loadLockoutMap(db)
  map[userId] = entry
  const next: AuthLockoutSingleton = { key: SINGLETON.authLockout, map }
  await db.singletons.put(next)
}

/** Records a failure for `userId` and returns the resulting lock state. */
export async function recordFailure(
  db: KenelafiaDB,
  userId: string,
  nowMs: number,
): Promise<LockoutStatus> {
  const entry = afterFailure(await getLockout(db, userId), nowMs)
  await putEntry(db, userId, entry)
  return lockoutStatus(entry, nowMs)
}

/** Resets the counter for `userId` (after a success). */
export async function recordSuccess(db: KenelafiaDB, userId: string): Promise<void> {
  await putEntry(db, userId, afterSuccess())
}
