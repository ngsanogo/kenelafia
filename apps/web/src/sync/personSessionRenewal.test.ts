// @vitest-environment jsdom
/** Person-session renewal and re-proof: asserts outbound requests and persisted session state. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllSyncTokens,
  loadPersonSession,
  personSessionExpiresAt,
  savePersonSession,
  saveSyncToken,
} from './config'
import {
  PERSON_SESSION_RENEW_WINDOW_MS,
  renewPersonSessionIfDue,
  reprovePersonSession,
} from './personSessionRenewal'
import { attestedRole } from '@/auth/attestedRole'

const SITE = 'site-renew'
const NOW = Date.UTC(2026, 8, 14, 10, 0, 0)

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function recordingFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; method: string; headers: Headers; body?: string }[] = []
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : undefined,
    })
    return respond()
  })
  return { calls, fetchFn: fetchFn as unknown as typeof fetch }
}

afterEach(() => {
  clearAllSyncTokens()
  vi.useRealTimers()
})

describe('renewPersonSessionIfDue', () => {
  it('does nothing without a session, and nothing while more than the window remains', async () => {
    const { calls, fetchFn } = recordingFetch(() => json(500, {}))
    expect(await renewPersonSessionIfDue(SITE, { baseUrl: '', fetchFn }, NOW)).toEqual({
      outcome: 'absent',
    })

    vi.useFakeTimers({ now: NOW })
    saveSyncToken('bearer', SITE)
    savePersonSession('jwt-fresh', SITE, NOW + PERSON_SESSION_RENEW_WINDOW_MS + 60_000)
    expect(await renewPersonSessionIfDue(SITE, { baseUrl: '', fetchFn }, NOW)).toEqual({
      outcome: 'not-due',
    })
    expect(calls).toHaveLength(0)
  })

  it('renews a session inside the window with both credentials, and keeps the new expiry', async () => {
    vi.useFakeTimers({ now: NOW })
    saveSyncToken('bearer', SITE)
    savePersonSession('jwt-old', SITE, NOW + 4 * 60_000)
    const renewedAt = new Date(NOW + 20 * 60_000).toISOString()
    const { calls, fetchFn } = recordingFetch(() =>
      json(200, { personSession: 'jwt-new', personSessionExpiresAt: renewedAt, serverTime: '' }),
    )

    const result = await renewPersonSessionIfDue(SITE, { baseUrl: '', fetchFn }, NOW)

    expect(result).toEqual({ outcome: 'renewed', expiresAt: Date.parse(renewedAt) })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: '/api/v1/facility/session/renew', method: 'POST' })
    expect(calls[0].headers.get('Authorization')).toBe('Bearer bearer')
    expect(calls[0].headers.get('X-Person-Session')).toBe('jwt-old')
    expect(loadPersonSession(SITE)).toBe('jwt-new')
    expect(personSessionExpiresAt(SITE)).toBe(Date.parse(renewedAt))
  })

  it.each([
    'auth.reauthentication_required',
    'auth.person_session_invalid',
    'auth.person_device_mismatch',
  ])('clears the session when the server refuses it (%s)', async (code) => {
    vi.useFakeTimers({ now: NOW })
    saveSyncToken('bearer', SITE)
    savePersonSession('jwt-old', SITE, NOW + 60_000)
    const { fetchFn } = recordingFetch(() =>
      json(code === 'auth.person_device_mismatch' ? 403 : 401, { code }),
    )

    expect(await renewPersonSessionIfDue(SITE, { baseUrl: '', fetchFn }, NOW)).toEqual({
      outcome: 'refused',
      code,
    })
    expect(loadPersonSession(SITE)).toBeNull()
  })

  it('keeps the session on a network failure or a server fault — it may still be valid', async () => {
    vi.useFakeTimers({ now: NOW })
    saveSyncToken('bearer', SITE)
    savePersonSession('jwt-old', SITE, NOW + 60_000)

    const down = recordingFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    expect(await renewPersonSessionIfDue(SITE, { baseUrl: '', fetchFn: down.fetchFn }, NOW)).toEqual({
      outcome: 'unreachable',
    })
    const fault = recordingFetch(() => json(500, { code: 'internal.unexpected_error' }))
    expect(await renewPersonSessionIfDue(SITE, { baseUrl: '', fetchFn: fault.fetchFn }, NOW)).toEqual({
      outcome: 'unreachable',
    })
    expect(loadPersonSession(SITE)).toBe('jwt-old')
  })
})

describe('reprovePersonSession', () => {
  it('does not call the server without a device bearer (an offline-only workstation)', async () => {
    const { calls, fetchFn } = recordingFetch(() => json(500, {}))
    expect(
      await reprovePersonSession(SITE, { username: 'awa', password: 'pw' }, { baseUrl: '', fetchFn }),
    ).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('mints a fresh session from the password, without sending a stale person JWT', async () => {
    saveSyncToken('bearer', SITE)
    savePersonSession('jwt-stale', SITE, Date.now() + 60_000)
    const expiresAt = new Date(Date.now() + 20 * 60_000).toISOString()
    const { calls, fetchFn } = recordingFetch(() =>
      json(200, { user: {}, personSession: 'jwt-proven', personSessionExpiresAt: expiresAt }),
    )

    expect(
      await reprovePersonSession(SITE, { username: 'awa', password: 'pw' }, { baseUrl: '', fetchFn }),
    ).toBe(true)
    expect(calls[0]).toMatchObject({ url: '/api/v1/facility/session', method: 'POST' })
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({ username: 'awa', password: 'pw' })
    expect(calls[0].headers.get('Authorization')).toBe('Bearer bearer')
    expect(calls[0].headers.get('X-Person-Session')).toBeNull()
    expect(loadPersonSession(SITE)).toBe('jwt-proven')
    expect(personSessionExpiresAt(SITE)).toBe(Date.parse(expiresAt))
  })

  it("keeps the role the re-proof states for the person, as the session's cap", async () => {
    saveSyncToken('bearer', SITE)
    const expiresAt = new Date(Date.now() + 20 * 60_000).toISOString()
    const { fetchFn } = recordingFetch(() =>
      json(200, {
        user: { userId: 'u-awa', name: 'Awa', username: 'awa', role: 'Nurse' },
        personSession: 'jwt-proven',
        personSessionExpiresAt: expiresAt,
      }),
    )
    await reprovePersonSession(SITE, { username: 'awa', password: 'pw' }, { baseUrl: '', fetchFn })
    expect(attestedRole(SITE, 'u-awa')).toBe('Nurse')
  })

  it('reports failure and leaves the current session alone when the server refuses', async () => {
    saveSyncToken('bearer', SITE)
    savePersonSession('jwt-current', SITE, Date.now() + 60_000)
    const { fetchFn } = recordingFetch(() => json(401, { code: 'auth.invalid_credentials' }))
    expect(
      await reprovePersonSession(SITE, { username: 'awa', password: 'nope' }, { baseUrl: '', fetchFn }),
    ).toBe(false)
    expect(loadPersonSession(SITE)).toBe('jwt-current')
  })
})
