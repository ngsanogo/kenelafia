import type { KenelafiaDB } from '@/repo/db/schema'
import type { User } from '@kenelafia/domain/entities'
import { SINGLETON, type DeviceSingleton, type SiteSingleton } from '@kenelafia/domain/identity'
import { makeRepositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { disambiguateUsername } from '@kenelafia/api-contract'

export interface UsernameRename {
  userId: string
  name: string
  from: string
  to: string
}

/**
 * When two distinct users share the same login username (typical after offline creation on
 * different workstations), one keeps the base username and others receive a deterministic suffix
 * derived from their id. Idempotent and convergent across replicas after sync.
 *
 * The owner is the lexicographically smallest `id` among claimants holding a local password hash,
 * so a passwordless row left by a pull cannot steal the login from whoever can unlock this
 * workstation; when nobody holds a hash yet, the smallest id simply wins.
 */
export function canonicalUsernameOwnerId(
  claimants: readonly Pick<User, 'id' | 'passwordHash'>[],
): string {
  const withPassword = claimants.filter((u) => u.passwordHash)
  const pool = withPassword.length > 0 ? withPassword : claimants
  return [...pool].sort((a, b) => a.id.localeCompare(b.id))[0].id
}

/**
 * Which of several rows sharing a login this workstation should treat as that login: prefer a
 * row that can unlock (it holds `passwordHash`), then the canonical owner among those.
 */
export function pickUsernameMatch(matches: readonly User[]): User | null {
  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0]
  const withPassword = matches.filter((u) => u.passwordHash)
  const pool = withPassword.length > 0 ? withPassword : matches
  const ownerId = canonicalUsernameOwnerId(pool)
  return pool.find((u) => u.id === ownerId) ?? pool[0] ?? null
}

/** Username this user should carry after collision reconciliation. */
export function resolvedUsernameForUser(
  user: Pick<User, 'id' | 'username'>,
  claimants: readonly Pick<User, 'id' | 'username'>[],
): string | undefined {
  const base = user.username?.trim().toLowerCase()
  if (!base) return user.username
  const peers = claimants.filter((u) => u.username?.trim().toLowerCase() === base)
  if (peers.length <= 1) return base
  if (canonicalUsernameOwnerId(peers) === user.id) return base
  return disambiguateUsername(base, user.id)
}

/**
 * Renames non-owner claimants so each active username is unique locally. When `syncCtx` is
 * provided, updates go through the repository (changeLog + push). Returns the number of renames.
 */
export async function reconcileUsernames(
  db: KenelafiaDB,
  syncCtx?: WriteContext,
): Promise<UsernameRename[]> {
  const active = await db.users.where('del').equals(0).toArray()
  const byKey = new Map<string, User[]>()
  for (const u of active) {
    const key = u.username?.trim().toLowerCase()
    if (!key) continue
    const bucket = byKey.get(key) ?? []
    bucket.push(u)
    byKey.set(key, bucket)
  }

  const renames: UsernameRename[] = []
  const repos = syncCtx ? makeRepositories(db) : null
  for (const claimants of byKey.values()) {
    if (claimants.length <= 1) continue
    const ownerId = canonicalUsernameOwnerId(claimants)
    const owner = claimants.find((u) => u.id === ownerId)!
    for (const u of claimants) {
      if (u.id === ownerId) continue
      const next = disambiguateUsername(owner.username, u.id)
      if (u.username === next) continue
      if (repos && syncCtx) {
        await repos.users.update(u.id, { username: next }, syncCtx)
      } else {
        await db.users.update(u.id, { username: next })
      }
      renames.push({ userId: u.id, name: u.name, from: u.username, to: next })
    }
  }
  return renames
}

/** Write context for sync-time housekeeping (device actor, no interactive session). */
export async function syncHousekeepingContext(db: KenelafiaDB): Promise<WriteContext | null> {
  const [site, device] = await Promise.all([
    db.singletons.get(SINGLETON.site) as Promise<SiteSingleton | undefined>,
    db.singletons.get(SINGLETON.device) as Promise<DeviceSingleton | undefined>,
  ])
  if (!site || !device) return null
  return {
    siteId: site.siteId,
    deviceId: device.deviceId,
    userId: site.enrolledBy,
    role: 'ItAdmin',
  }
}
