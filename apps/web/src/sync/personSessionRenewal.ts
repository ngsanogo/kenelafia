/**
 * Keeping the person session alive while its person is present.
 *
 * The server gates the clinical pull, push and attachment routes on a ~20-minute person JWT. Two
 * paths keep it alive, both deliberately bound to the person being there:
 *
 * - **Renewal** (`POST /facility/session/renew`) slides a still-valid session — no password, same
 *   `auth_time`, bounded server-side by a ceiling counted from the last password proof. The sync
 *   engine asks for it at the start of a cycle. A locked tab has no session to renew (the lock
 *   detaches it), so renewal only ever happens for an unlocked screen.
 * - **Re-proof** (`POST /facility/session`, the password) restarts the session and its ceiling. The
 *   unlock screen calls it with the password it has just verified locally.
 */
import type {
  FacilitySessionRenewResponse,
  FacilitySessionRequest,
  FacilitySessionResponse,
} from '@kenelafia/api-contract'
import {
  clearPersonSession,
  createSyncFetch,
  loadPersonSession,
  loadSyncToken,
  personSessionExpiresAt,
  readProblem,
  savePersonSession,
  type SyncClientOptions,
} from './config'
import { rememberAttestedRole } from '@/auth/attestedRole'

/** Renew once less than half of the 20-minute TTL remains, so one missed cycle cannot lapse it. */
export const PERSON_SESSION_RENEW_WINDOW_MS = 10 * 60_000

/**
 * Every refusal that means "a person must prove themselves again". Re-enrolling the device cannot
 * fix any of them, so callers must not treat them like a lapsed device token.
 */
export const PERSON_SESSION_REFUSALS: ReadonlySet<string> = new Set([
  'auth.person_session_required',
  'auth.person_session_invalid',
  'auth.person_device_mismatch',
  'auth.reauthentication_required',
])

export type PersonSessionRenewal =
  /** Nothing to do: no session held, or plenty of time left. */
  | { outcome: 'absent' | 'not-due' }
  | { outcome: 'renewed'; expiresAt: number }
  /** The server refused; the session is cleared and only the password can continue. */
  | { outcome: 'refused'; code: string }
  /** Network, timeout or server fault: the session is kept, it may still be valid. */
  | { outcome: 'unreachable' }

/** Renews this site's person session when it is due. Never throws. */
export async function renewPersonSessionIfDue(
  siteId: string,
  opts: SyncClientOptions = {},
  nowMs: number = Date.now(),
): Promise<PersonSessionRenewal> {
  if (!loadPersonSession(siteId)) return { outcome: 'absent' }
  const expiresAt = personSessionExpiresAt(siteId)
  // An unknown expiry is renewed: that is also how the engine learns it.
  if (expiresAt !== null && expiresAt - nowMs > PERSON_SESSION_RENEW_WINDOW_MS) {
    return { outcome: 'not-due' }
  }
  try {
    const res = await createSyncFetch({ ...opts, siteId, personSession: undefined })(
      '/api/v1/facility/session/renew',
      { method: 'POST' },
    )
    if (res.ok) {
      const body = (await res.json()) as FacilitySessionRenewResponse
      savePersonSession(body.personSession, siteId, body.personSessionExpiresAt)
      return { outcome: 'renewed', expiresAt: Date.parse(body.personSessionExpiresAt) }
    }
    const { code } = await readProblem(res)
    if (PERSON_SESSION_REFUSALS.has(code)) {
      clearPersonSession(siteId)
      return { outcome: 'refused', code }
    }
    return { outcome: 'unreachable' }
  } catch {
    return { outcome: 'unreachable' }
  }
}

/**
 * Mints a fresh person session from a password the caller has just verified (the unlock screen).
 * Best effort and silent: offline, or without a device bearer, the unlock still succeeds locally
 * and sync resumes with whatever session it had. Returns whether a session was minted.
 */
export async function reprovePersonSession(
  siteId: string,
  credentials: FacilitySessionRequest,
  opts: SyncClientOptions = {},
): Promise<boolean> {
  if (!loadSyncToken(siteId)) return false
  try {
    const res = await createSyncFetch({ ...opts, siteId, personSession: null })(
      '/api/v1/facility/session',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      },
    )
    if (!res.ok) return false
    const body = (await res.json()) as FacilitySessionResponse
    savePersonSession(body.personSession, siteId, body.personSessionExpiresAt)
    // The re-proof states the person's role as the server holds it today.
    if (body.user) rememberAttestedRole(siteId, body.user.userId, body.user.role)
    return true
  } catch {
    return false
  }
}
