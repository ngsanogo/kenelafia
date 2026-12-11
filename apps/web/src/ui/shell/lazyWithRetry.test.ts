import { describe, expect, it, vi } from 'vitest'
import { retryImport } from './lazyWithRetry'

/**
 * The testable core of resilient lazy loading: the retry strategy. We test `retryImport` in
 * isolation (without React) — base delay at 0 so the suite stays instant and deterministic (no
 * dependency on wall-clock time).
 */
describe('retryImport (chunk-loading retries — §6)', () => {
  it('succeeds on the first attempt without retrying (nominal path)', async () => {
    const factory = vi.fn().mockResolvedValue({ default: 'ok' })
    await expect(retryImport(factory, { baseDelayMs: 0 })).resolves.toEqual({ default: 'ok' })
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('absorbs transient failures then succeeds (momentary 2G dropout)', async () => {
    const factory = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue({ default: 'ok' })
    await expect(retryImport(factory, { retries: 3, baseDelayMs: 0 })).resolves.toEqual({
      default: 'ok',
    })
    expect(factory).toHaveBeenCalledTimes(3) // 2 failures + 1 success
  })

  it('gives up once the attempts are exhausted, rethrowing the LAST error (nothing is swallowed)', async () => {
    const factory = vi.fn().mockRejectedValue(new Error('offline'))
    await expect(retryImport(factory, { retries: 2, baseDelayMs: 0 })).rejects.toThrow('offline')
    expect(factory).toHaveBeenCalledTimes(3) // 1st attempt + 2 retries
  })
})
