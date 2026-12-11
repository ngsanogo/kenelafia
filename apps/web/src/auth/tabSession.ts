import { loadVault, type AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { loadUserPolicy } from '@/auth/userPolicy'
import { permissionOverridesFromPolicy, type Session } from '@/auth/session'

const STORAGE_KEY = 'kenelafia.tabSession.v1'
const WORKSPACE_KEY = 'kenelafia.tabWorkspace.v1'

/**
 * Tab-scoped session payload (sessionStorage — survives F5, cleared on tab close).
 *
 * Identity only: cryptographic material (DEK) must never live in web storage, or any XSS in the
 * tab could decrypt IndexedDB PHI for the unlocked session. F5 restores identity and shows
 * LockOverlay until the password re-derives keys; refresh is not workstation abandonment, but
 * extractable key material in sessionStorage is not an acceptable trade for that convenience.
 */
interface TabSessionPayload {
  v: 4
  dbName: string
  siteId: string
  userId: string
}

function readPayload(): TabSessionPayload | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as TabSessionPayload
    if (parsed.v !== 4 || !parsed.dbName || !parsed.siteId || !parsed.userId) return null
    return parsed
  } catch {
    return null
  }
}

function writePayload(payload: TabSessionPayload): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
}

/**
 * Persists signed-in identity for this tab (refresh-safe). Cryptographic keys stay in memory only
 * for the lifetime of the JS heap — never written to sessionStorage.
 *
 * Takes `userId` (not a Session) so callers cannot accidentally persist unlock/login return
 * material. Identity only.
 */
export function persistTabSession(dbName: string, siteId: string, userId: string): void {
  writePayload({
    v: 4,
    dbName,
    siteId,
    userId,
  })
  persistTabWorkspace(dbName)
}

export function persistTabWorkspace(dbName: string): void {
  sessionStorage.setItem(WORKSPACE_KEY, dbName)
}

export function readPersistedTabWorkspace(): string | null {
  return sessionStorage.getItem(WORKSPACE_KEY)
}

export function clearTabWorkspace(): void {
  sessionStorage.removeItem(WORKSPACE_KEY)
}

export function clearTabSession(): void {
  sessionStorage.removeItem(STORAGE_KEY)
}

/**
 * Restores tab identity after refresh. Never restores cryptographic keys — caller must show
 * LockOverlay when the site has a vault.
 */
export async function restoreTabSession(
  rt: AppRuntime,
  site: SiteSingleton,
  dbName: string,
): Promise<Session | null> {
  const payload = readPayload()
  if (!payload) return null
  if (payload.dbName !== dbName) return null
  if (payload.siteId !== site.siteId) {
    clearTabSession()
    return null
  }

  const user = await rt.repos.users.get(payload.userId)
  if (!user?.passwordHash) {
    clearTabSession()
    return null
  }

  const policy = await loadUserPolicy(rt, user.id)
  const permissionOverrides = permissionOverridesFromPolicy(policy)

  return {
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
  }
}

/** True when the site has an encrypted vault (may need unlock if DEK was not restored). */
export async function siteRequiresUnlock(rt: AppRuntime): Promise<boolean> {
  const vault = await loadVault(rt.db)
  return vault != null
}
