/**
 * Sync API base URL — injected at build (`VITE_SYNC_API_URL`).
 * Paths in the client are always rooted at `/api/v1/...`.
 * - Native dev: `http://localhost:3100` → `http://localhost:3100/api/v1/...`
 * - Docker/Traefik same-origin: build sets `/api` → use empty base so paths stay `/api/v1/...`
 */
import { SYNC_FETCH_TIMEOUT_MS } from './constants'
import { syncApiBase } from '@/api/publicHttp'

export { normalizeSyncApiBase, readProblem, syncApiBase, type ApiProblem } from '@/api/publicHttp'

const TOKEN_KEY = 'kenelafia.sync.token'

/** Fallback when sessionStorage is blocked (private browsing, strict policies). */
const memoryTokens = new Map<string, string>()

/**
 * The person session lives here and nowhere else: module memory, never web storage.
 *
 * It is the credential that opens the clinical pull, so it must stay out of reach of anything that
 * can read `sessionStorage` on a shared machine. Losing it on reload costs nothing: reload already
 * drops the DEK, so the password is re-typed and a fresh session minted. `expiresAt` (epoch ms,
 * `null` when unknown) lets the engine renew before it lapses.
 */
const memoryPersonSessions = new Map<string, { token: string; expiresAt: number | null }>()

function tokenStorageKey(siteId: string): string {
  return `${TOKEN_KEY}.${siteId}`
}

/** Sync bearer token — sessionStorage with in-memory fallback, scoped per site. */
export function loadSyncToken(siteId?: string): string | null {
  if (!siteId) return null
  const key = tokenStorageKey(siteId)
  try {
    const stored = sessionStorage.getItem(key)
    if (stored) return stored
  } catch {
    /* sessionStorage unavailable */
  }
  return memoryTokens.get(key) ?? null
}

function ownerStorageKey(siteId: string): string {
  return `${tokenStorageKey(siteId)}.owner`
}

/**
 * WHO is this device token bound to, server side?
 *
 * The token identifies the device, and the server resolves the role through the join
 * `devices.user_id → facility_users`, i.e. the user of the last `facility/login`. A purely local
 * login (offline, or the shortcut taken when a token already exists) does not update that link, so
 * on a shared workstation sync could otherwise keep running under a previous user's role.
 *
 * `null` = no known owner (a token minted without a signed-in person) → treated as "not mine".
 */
export function syncTokenOwner(siteId?: string): string | null {
  if (!siteId) return null
  const key = ownerStorageKey(siteId)
  try {
    const stored = sessionStorage.getItem(key)
    if (stored) return stored
  } catch {
    /* sessionStorage unavailable */
  }
  return memoryTokens.get(key) ?? null
}

/** Does the token belong to this user? Fail-closed: with no known owner, no. */
export function syncTokenBelongsTo(siteId: string | undefined, userId: string | undefined): boolean {
  if (!siteId || !userId) return false
  return syncTokenOwner(siteId) === userId
}

export function saveSyncToken(token: string, siteId: string, userId?: string): void {
  const key = tokenStorageKey(siteId)
  memoryTokens.set(key, token)
  const ownerKey = ownerStorageKey(siteId)
  if (userId) memoryTokens.set(ownerKey, userId)
  else memoryTokens.delete(ownerKey)
  try {
    sessionStorage.setItem(key, token)
    if (userId) sessionStorage.setItem(ownerKey, userId)
    else sessionStorage.removeItem(ownerKey)
  } catch {
    /* memory fallback keeps the token for this tab */
  }
}

export function clearSyncToken(siteId: string): void {
  memoryTokens.delete(tokenStorageKey(siteId))
  memoryTokens.delete(ownerStorageKey(siteId))
  memoryPersonSessions.delete(siteId)
  try {
    sessionStorage.removeItem(tokenStorageKey(siteId))
    sessionStorage.removeItem(ownerStorageKey(siteId))
  } catch {
    /* ignore */
  }
}

/**
 * How far ahead the workstation clock may run before a person session is dropped locally.
 *
 * The server is the authority on expiry; this only skips a round trip that would 401. A strict
 * `expiresAt <= Date.now()` would misfire on a tablet with a wrong RTC, or an e2e test that pins
 * the page clock away from the JWT's real mint time.
 */
export const PERSON_SESSION_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000

/**
 * Person-session JWT, scoped per site, from memory only. A session whose known
 * expiry has passed (beyond {@link PERSON_SESSION_CLOCK_SKEW_MS}) is dropped and reported absent:
 * sending it would only earn a refusal, and "absent" is the state the engine and the login shortcut
 * already know how to handle.
 */
export function loadPersonSession(siteId?: string): string | null {
  if (!siteId) return null
  const entry = memoryPersonSessions.get(siteId)
  if (!entry) return null
  if (entry.expiresAt !== null && entry.expiresAt + PERSON_SESSION_CLOCK_SKEW_MS <= Date.now()) {
    memoryPersonSessions.delete(siteId)
    return null
  }
  return entry.token
}

/** Epoch ms at which this site's person session expires, or `null` when there is none / unknown. */
export function personSessionExpiresAt(siteId: string): number | null {
  return loadPersonSession(siteId) === null
    ? null
    : (memoryPersonSessions.get(siteId)?.expiresAt ?? null)
}

/** `expiresAt`: the server's `personSessionExpiresAt` (ISO) or epoch ms; omitted = unknown. */
export function savePersonSession(
  token: string,
  siteId: string,
  expiresAt?: string | number | null,
): void {
  const ms = typeof expiresAt === 'string' ? Date.parse(expiresAt) : (expiresAt ?? null)
  memoryPersonSessions.set(siteId, {
    token,
    expiresAt: ms === null || Number.isNaN(ms) ? null : ms,
  })
}

export function clearPersonSession(siteId?: string): void {
  if (siteId) memoryPersonSessions.delete(siteId)
  else memoryPersonSessions.clear()
}

/**
 * Sync credentials for one site, captured so a screen lock can pull them out of every store and a
 * later unlock can put them back.
 */
export interface SyncTokenSnapshot {
  siteId: string
  token: string | null
  owner: string | null
  personSession: string | null
  /** Epoch ms, so a restored session keeps its real expiry and the engine renews it on time. */
  personSessionExpiresAt: number | null
}

/**
 * Screen lock: snapshot this site's sync credentials, then clear them from both `sessionStorage`
 * and the in-memory fallback, so nothing readable from devtools on an unattended machine stays
 * usable while the DEK itself is gone.
 *
 * Captured rather than just cleared because the offline unlock path never re-fetches the device
 * token (only an online `facility/login` mints one); {@link reattachSyncTokens} restores the
 * snapshot on a successful unlock. A reload while locked drops the snapshot (memory only), the same
 * as the DEK not surviving a reload — the local outbox is never at risk.
 */
export function detachSyncTokens(siteId: string): SyncTokenSnapshot {
  const snapshot: SyncTokenSnapshot = {
    siteId,
    token: loadSyncToken(siteId),
    owner: syncTokenOwner(siteId),
    personSession: loadPersonSession(siteId),
    personSessionExpiresAt: personSessionExpiresAt(siteId),
  }
  clearSyncToken(siteId)
  return snapshot
}

/** Restores credentials captured by {@link detachSyncTokens} on a successful unlock. */
export function reattachSyncTokens(snapshot: SyncTokenSnapshot): void {
  if (snapshot.token) saveSyncToken(snapshot.token, snapshot.siteId, snapshot.owner ?? undefined)
  if (snapshot.personSession) {
    savePersonSession(snapshot.personSession, snapshot.siteId, snapshot.personSessionExpiresAt)
  }
}

/** Clears every cached device token (workspace switch / logout). */
export function clearAllSyncTokens(): void {
  memoryTokens.clear()
  memoryPersonSessions.clear()
  try {
    const toRemove: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)
      if (key?.startsWith(`${TOKEN_KEY}.`)) toRemove.push(key)
    }
    for (const key of toRemove) sessionStorage.removeItem(key)
  } catch {
    /* private browsing */
  }
}

export class SyncHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Sync HTTP ${status}: ${code}`)
    this.name = 'SyncHttpError'
  }
}

export class SyncTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Sync request timed out after ${timeoutMs}ms`)
    this.name = 'SyncTimeoutError'
  }
}

export interface SyncClientOptions {
  baseUrl?: string
  fetchFn?: typeof fetch
  token?: string | null
  /** Override person-session JWT. `undefined` → the one held in memory for `siteId`. */
  personSession?: string | null
  siteId?: string
  /** Override default timeout (ms). */
  timeoutMs?: number
}

export type SyncFetch = (path: string, init?: RequestInit) => Promise<Response>

function mergeAbortSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([a, b])
  }
  const ctrl = new AbortController()
  const abort = () => ctrl.abort()
  if (a.aborted || b.aborted) {
    ctrl.abort()
    return ctrl.signal
  }
  a.addEventListener('abort', abort)
  b.addEventListener('abort', abort)
  return ctrl.signal
}

export function createSyncFetch(opts: SyncClientOptions = {}): SyncFetch {
  const base = (opts.baseUrl ?? syncApiBase()).replace(/\/$/, '')
  const token = opts.token !== undefined ? opts.token : loadSyncToken(opts.siteId)
  const personSession =
    opts.personSession !== undefined ? opts.personSession : loadPersonSession(opts.siteId)
  const fetchFn = opts.fetchFn ?? fetch
  const timeoutMs = opts.timeoutMs ?? SYNC_FETCH_TIMEOUT_MS

  return async (path: string, init: RequestInit = {}) => {
    const url = path.startsWith('http') ? path : `${base}${path}`
    const headers = new Headers(init.headers)
    if (token) headers.set('Authorization', `Bearer ${token}`)
    if (personSession) headers.set('X-Person-Session', personSession)

    const timeoutCtrl = new AbortController()
    const timer = setTimeout(() => timeoutCtrl.abort(), timeoutMs)
    const signal = init.signal ? mergeAbortSignals(init.signal, timeoutCtrl.signal) : timeoutCtrl.signal

    try {
      const res = await Promise.race([
        fetchFn(url, { ...init, headers, signal }),
        new Promise<Response>((_, reject) => {
          timeoutCtrl.signal.addEventListener('abort', () => {
            reject(new SyncTimeoutError(timeoutMs))
          })
        }),
      ])
      return res
    } catch (err) {
      // `fetch` often rejects with AbortError before the race's SyncTimeoutError settles.
      // Callers (login, enroll, engine) key off SyncTimeoutError — map our timeout aborts to it.
      if (timeoutCtrl.signal.aborted && !(err instanceof SyncTimeoutError)) {
        throw new SyncTimeoutError(timeoutMs)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
}
