// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllSyncTokens,
  createSyncFetch,
  detachSyncTokens,
  loadPersonSession,
  loadSyncToken,
  normalizeSyncApiBase,
  personSessionExpiresAt,
  reattachSyncTokens,
  readProblem,
  savePersonSession,
  saveSyncToken,
  syncApiBase,
  syncTokenBelongsTo,
  syncTokenOwner,
  SyncTimeoutError,
} from './config'
import { SYNC_FETCH_TIMEOUT_MS } from './constants'

describe('syncApiBase', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('defaults to localhost:3100 when unset', () => {
    vi.stubEnv('VITE_SYNC_API_URL', undefined)
    expect(syncApiBase()).toBe('http://localhost:3100')
  })

  it('maps Docker same-origin /api to empty base (paths already include /api)', () => {
    vi.stubEnv('VITE_SYNC_API_URL', '/api')
    expect(syncApiBase()).toBe('')
  })

  it('strips trailing slash from explicit base', () => {
    vi.stubEnv('VITE_SYNC_API_URL', 'http://localhost:3000/')
    expect(syncApiBase()).toBe('http://localhost:3000')
  })

  it('strips Traefik /api suffix for CLI-style URLs', () => {
    expect(normalizeSyncApiBase('https://demo.kenelafia.localhost/api')).toBe(
      'https://demo.kenelafia.localhost',
    )
  })
})

describe('createSyncFetch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not double /api when base is empty (Docker prod)', async () => {
    const fetchFn = vi.fn((_input: RequestInfo | URL) =>
      Promise.resolve(new Response('{}', { status: 200 })),
    )
    const syncFetch = createSyncFetch({ baseUrl: '', fetchFn })
    await syncFetch('/api/v1/health')
    expect(fetchFn).toHaveBeenCalledWith('/api/v1/health', expect.any(Object))
  })

  it('prefixes native dev base before /api/v1 paths', async () => {
    const fetchFn = vi.fn((_input: RequestInfo | URL) =>
      Promise.resolve(new Response('{}', { status: 200 })),
    )
    const syncFetch = createSyncFetch({ baseUrl: 'http://localhost:3000', fetchFn })
    await syncFetch('/api/v1/health')
    expect(fetchFn).toHaveBeenCalledWith('http://localhost:3000/api/v1/health', expect.any(Object))
  })

  it('throws SyncTimeoutError when fetch hangs', async () => {
    const fetchFn = vi.fn(
      () =>
        new Promise<Response>(() => {
          /* never resolves */
        }),
    )
    const syncFetch = createSyncFetch({ baseUrl: '', fetchFn, timeoutMs: 50 })
    await expect(syncFetch('/api/v1/health')).rejects.toBeInstanceOf(SyncTimeoutError)
  }, 10_000)

  it('uses SSOT default timeout constant', () => {
    expect(SYNC_FETCH_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000)
  })
  it('attaches X-Person-Session when a person JWT is stored for the site', async () => {
    const {
      savePersonSession,
      clearPersonSession,
      createSyncFetch: createFetch,
    } = await import('./config')
    savePersonSession('jwt-person-abc', 'site-ps')
    const fetchFn = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(headers.get('X-Person-Session')).toBe('jwt-person-abc')
      return Promise.resolve(new Response('{}', { status: 200 }))
    })
    const syncFetch = createFetch({ baseUrl: '', fetchFn, siteId: 'site-ps', token: 'dev-tok' })
    await syncFetch('/api/v1/sync/push', { method: 'POST' })
    clearPersonSession('site-ps')
  })
})

describe('readProblem', () => {
  const json = (body: unknown, status = 400) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/problem+json' },
    })

  it('reads the code of a problem document', async () => {
    await expect(readProblem(json({ code: 'attachment.deleted' }, 410))).resolves.toEqual({
      code: 'attachment.deleted',
      mfaTicket: undefined,
      otpauthUrl: undefined,
      totpSecret: undefined,
      webauthnAvailable: false,
    })
  })

  it('reads the MFA challenge members of a login refusal', async () => {
    const problem = await readProblem(
      json({
        code: 'auth.mfa_enrollment_required',
        mfaTicket: 'ticket-1',
        otpauthUrl: 'otpauth://totp/x',
        totpSecret: 'SECRET',
        webauthnAvailable: true,
      }),
    )
    expect(problem).toEqual({
      code: 'auth.mfa_enrollment_required',
      mfaTicket: 'ticket-1',
      otpauthUrl: 'otpauth://totp/x',
      totpSecret: 'SECRET',
      webauthnAvailable: true,
    })
  })

  it.each([
    ['an HTML page from a proxy', new Response('<html>Bad gateway</html>', { status: 502 })],
    ['an empty body', new Response(null, { status: 500 })],
    ['a JSON null', json(null, 500)],
    ['a JSON array', json(['x'], 500)],
    ['a code that is not a string', json({ code: 42 }, 500)],
  ])('falls back to request_failed on %s', async (_label, res) => {
    const problem = await readProblem(res)
    expect(problem.code).toBe('request_failed')
    expect(problem.webauthnAvailable).toBe(false)
  })

  it('ignores challenge members of the wrong type', async () => {
    const problem = await readProblem(
      json({ code: 'auth.mfa_required', mfaTicket: 7, webauthnAvailable: 'yes' }),
    )
    expect(problem.mfaTicket).toBeUndefined()
    expect(problem.webauthnAvailable).toBe(false)
  })
})

describe('sync token storage', () => {
  afterEach(() => {
    sessionStorage.clear()
  })

  it('stores tokens scoped per siteId', async () => {
    const { saveSyncToken, loadSyncToken, clearSyncToken, clearAllSyncTokens } = await import('./config')
    saveSyncToken('token-a', 'site-a')
    saveSyncToken('token-b', 'site-b')
    expect(loadSyncToken('site-a')).toBe('token-a')
    expect(loadSyncToken('site-b')).toBe('token-b')
    clearSyncToken('site-a')
    expect(loadSyncToken('site-a')).toBeNull()
    expect(loadSyncToken('site-b')).toBe('token-b')
    clearAllSyncTokens()
    expect(loadSyncToken('site-b')).toBeNull()
  })

  it('never writes the person session to sessionStorage — memory only', () => {
    savePersonSession('ps-secret', 'site-mem', Date.now() + 60_000)
    expect(loadPersonSession('site-mem')).toBe('ps-secret')
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)!
      expect(sessionStorage.getItem(key), `found in sessionStorage under ${key}`).not.toContain(
        'ps-secret',
      )
    }
    clearAllSyncTokens()
  })

  it('reports a person session whose expiry has passed as absent, and forgets it', async () => {
    const { PERSON_SESSION_CLOCK_SKEW_MS } = await import('./config')
    // Still inside the skew window: a bad RTC or a pinned e2e clock must not drop a live JWT.
    savePersonSession('ps-skew', 'site-stale', Date.now() - PERSON_SESSION_CLOCK_SKEW_MS + 60_000)
    expect(loadPersonSession('site-stale')).toBe('ps-skew')
    savePersonSession('ps-stale', 'site-stale', Date.now() - PERSON_SESSION_CLOCK_SKEW_MS - 1)
    expect(loadPersonSession('site-stale')).toBeNull()
    expect(personSessionExpiresAt('site-stale')).toBeNull()
    savePersonSession('ps-live', 'site-stale', Date.now() + 60_000)
    expect(loadPersonSession('site-stale')).toBe('ps-live')
  })

  it('stores and clears person sessions per site', async () => {
    const { savePersonSession, loadPersonSession, clearPersonSession, clearAllSyncTokens } =
      await import('./config')
    savePersonSession('ps-a', 'site-a')
    savePersonSession('ps-b', 'site-b')
    expect(loadPersonSession('site-a')).toBe('ps-a')
    clearPersonSession('site-a')
    expect(loadPersonSession('site-a')).toBeNull()
    expect(loadPersonSession('site-b')).toBe('ps-b')
    clearAllSyncTokens()
    expect(loadPersonSession('site-b')).toBeNull()
  })
})

describe('detach / reattach sync credentials on screen lock (#348)', () => {
  afterEach(() => {
    clearAllSyncTokens()
    sessionStorage.clear()
  })

  it('detach snapshots the credentials and clears every store — nothing usable is left in a locked tab', () => {
    saveSyncToken('tok-lock', 'site-lock', 'user-lock')
    savePersonSession('ps-lock', 'site-lock')

    const snap = detachSyncTokens('site-lock')

    expect(snap).toEqual({
      siteId: 'site-lock',
      token: 'tok-lock',
      owner: 'user-lock',
      personSession: 'ps-lock',
      personSessionExpiresAt: null,
    })
    // The loader answers null: both sessionStorage and the in-memory fallback are cleared.
    expect(loadSyncToken('site-lock')).toBeNull()
    expect(loadPersonSession('site-lock')).toBeNull()
    expect(syncTokenOwner('site-lock')).toBeNull()
    // And the raw sessionStorage keys are gone, not merely masked by the loader.
    expect(sessionStorage.getItem('kenelafia.sync.token.site-lock')).toBeNull()
  })

  it('reattach restores exactly what detach captured, owner included (same-tab unlock)', () => {
    saveSyncToken('tok-lock', 'site-lock', 'user-lock')
    savePersonSession('ps-lock', 'site-lock')

    reattachSyncTokens(detachSyncTokens('site-lock'))

    expect(loadSyncToken('site-lock')).toBe('tok-lock')
    expect(loadPersonSession('site-lock')).toBe('ps-lock')
    // Owner survives the round trip: the server-side attribution and the local-login shortcut
    // both key off it (`syncTokenBelongsTo`), so losing it would silently change behaviour.
    expect(syncTokenBelongsTo('site-lock', 'user-lock')).toBe(true)
  })

  it('a restored person session keeps its real expiry, so renewal still happens on time', () => {
    const expiresAt = Date.now() + 7 * 60_000
    saveSyncToken('tok-lock', 'site-lock', 'user-lock')
    savePersonSession('ps-lock', 'site-lock', new Date(expiresAt).toISOString())

    const snap = detachSyncTokens('site-lock')
    expect(snap.personSessionExpiresAt).toBe(expiresAt)
    reattachSyncTokens(snap)
    expect(personSessionExpiresAt('site-lock')).toBe(expiresAt)
  })

  it('a snapshot carrying no credentials restores nothing (no leak, no crash)', () => {
    reattachSyncTokens({
      siteId: 'site-empty',
      token: null,
      owner: null,
      personSession: null,
      personSessionExpiresAt: null,
    })
    expect(loadSyncToken('site-empty')).toBeNull()
    expect(loadPersonSession('site-empty')).toBeNull()
  })
})
