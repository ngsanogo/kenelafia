// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enrollDevice } from './enroll'
import { SyncTimeoutError } from './config'

describe('enrollDevice', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('surfaces SyncTimeoutError when the fetch never completes (AbortController path)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }),
    )

    await expect(
      enrollDevice(
        {
          siteId: '00000000-0000-4000-8000-000000000001',
          siteName: 'Test',
          codePrefix: 'TST',
          deviceId: '00000000-0000-4000-8000-000000000002',
        },
        {
          baseUrl: 'http://localhost:3999',
          siteEnrollToken: 'test-token',
          timeoutMs: 20,
        },
      ),
    ).rejects.toBeInstanceOf(SyncTimeoutError)
  })
})
