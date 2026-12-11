// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSyncFetch } from './config'
import { resolveEnrollSecret } from './enrollSecret'

/**
 * Every call to the sync API is timed. The timeout itself is proven once, in `config.test.ts`;
 * this pins that the lookup goes through it, without a stale credential.
 */
vi.mock('./config', () => ({ createSyncFetch: vi.fn() }))

const createFetchMock = vi.mocked(createSyncFetch)

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
})

describe('resolveEnrollSecret', () => {
  it('asks the dev endpoint through the timed sync fetch, with no bearer and no person session', async () => {
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ secret: ' dev-secret ' }), { status: 200 }),
    )
    createFetchMock.mockReturnValue(fetchSpy)

    await expect(resolveEnrollSecret()).resolves.toBe('dev-secret')
    expect(createFetchMock).toHaveBeenCalledWith({ token: null, personSession: null })
    expect(fetchSpy).toHaveBeenCalledWith('/api/v1/dev/enroll-secret')
  })

  it('answers null — never throws — when the lookup fails or times out', async () => {
    createFetchMock.mockReturnValue(
      vi.fn(async () => Promise.reject(new Error('Sync request timed out'))),
    )
    await expect(resolveEnrollSecret()).resolves.toBeNull()
  })

  it('prefers the secret the admin typed this session, without touching the network', async () => {
    sessionStorage.setItem('kenelafia.sync.enrollSecret', 'typed-secret')
    await expect(resolveEnrollSecret()).resolves.toBe('typed-secret')
    expect(createFetchMock).not.toHaveBeenCalled()
  })
})
