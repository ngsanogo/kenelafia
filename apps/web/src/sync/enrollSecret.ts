import { createSyncFetch } from './config'

const ENROLL_SECRET_KEY = 'kenelafia.sync.enrollSecret'

function loadEnrollSecret(): string | null {
  try {
    return sessionStorage.getItem(ENROLL_SECRET_KEY)
  } catch {
    return null
  }
}

/**
 * Resolves the server enrollment secret: session override first, then dev-only same-origin endpoint.
 * Production: admin must enter the secret once per session (Sync panel).
 */
export async function resolveEnrollSecret(): Promise<string | null> {
  const fromSession = loadEnrollSecret()
  if (fromSession) return fromSession

  try {
    // Timed like every other sync-api call: enrollment awaits this before anything else, so a
    // half-open link must not hang forever. No bearer and no person session: this runs before the
    // workstation has either.
    const res = await createSyncFetch({ token: null, personSession: null })('/api/v1/dev/enroll-secret')
    if (!res.ok) return null
    const body = (await res.json()) as { secret?: string }
    return body.secret?.trim() ?? null
  } catch {
    return null
  }
}
