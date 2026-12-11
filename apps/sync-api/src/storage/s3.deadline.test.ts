import { describe, expect, it, vi } from 'vitest'
import { classifyS3Error, S3TimeoutError, withS3Deadline, type S3FailureReason } from './s3.js'

/** Wall-clock deadline and error classification without a live store. */
describe('withS3Deadline', () => {
  it('rejects on time even when the call ignores the abort signal entirely', async () => {
    // Handler may ignore abortSignal; wall-clock race still bounds the call.
    const deaf = () => new Promise<never>(() => {})
    const startedAt = Date.now()
    await expect(withS3Deadline(60, deaf)).rejects.toBeInstanceOf(S3TimeoutError)
    expect(Date.now() - startedAt).toBeLessThan(2_000)
  })

  it('aborts the signal it handed out, so a cooperative call can release its socket', async () => {
    let seen: AbortSignal | undefined
    await expect(
      withS3Deadline(30, (signal) => {
        seen = signal
        return new Promise<never>(() => {})
      }),
    ).rejects.toBeInstanceOf(S3TimeoutError)
    expect(seen?.aborted).toBe(true)
  })

  it('returns the value untouched when the call beats the budget', async () => {
    await expect(withS3Deadline(5_000, () => Promise.resolve('ok'))).resolves.toBe('ok')
  })

  it('propagates the call’s own rejection rather than masking it as a timeout', async () => {
    const boom = new Error('connection refused')
    await expect(withS3Deadline(5_000, () => Promise.reject(boom))).rejects.toBe(boom)
  })

  it('never lets the losing branch escape as an unhandled rejection', async () => {
    // Loser promise must not become unhandledRejection (fatal in `index.ts`).
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      let rejectLate: ((err: Error) => void) | undefined
      const late = withS3Deadline(20, () => new Promise<never>((_, reject) => (rejectLate = reject)))
      await expect(late).rejects.toBeInstanceOf(S3TimeoutError)
      rejectLate?.(new Error('the store finally answered, badly'))
      // Two turns so late rejection is observable.
      await new Promise((resolve) => setTimeout(resolve, 20))
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('classifyS3Error', () => {
  const cases: ReadonlyArray<readonly [string, unknown, S3FailureReason]> = [
    ['our own deadline', new S3TimeoutError(20_000), 'timeout'],
    ['an SDK abort', Object.assign(new Error('aborted'), { name: 'AbortError' }), 'timeout'],
    [
      'the SDK socket timeout',
      Object.assign(new Error('socket timed out'), { name: 'TimeoutError' }),
      'timeout',
    ],
    ['a 403', Object.assign(new Error('x'), { $metadata: { httpStatusCode: 403 } }), 'forbidden'],
    ['a 401', Object.assign(new Error('x'), { $metadata: { httpStatusCode: 401 } }), 'forbidden'],
    ['a 404', Object.assign(new Error('x'), { $metadata: { httpStatusCode: 404 } }), 'not_found'],
    [
      'a modelled NotFound with no status',
      Object.assign(new Error('x'), { name: 'NotFound' }),
      'not_found',
    ],
    [
      'a modelled AccessDenied with no status',
      Object.assign(new Error('x'), { name: 'AccessDenied' }),
      'forbidden',
    ],
    ['a refused connection', Object.assign(new Error('ECONNREFUSED'), { name: 'Error' }), 'network'],
    [
      'a 500 from the store',
      Object.assign(new Error('x'), { $metadata: { httpStatusCode: 500 } }),
      'network',
    ],
    ['something that is not an Error at all', 'a string', 'network'],
    ['null', null, 'network'],
  ]

  for (const [label, err, expected] of cases) {
    it(`maps ${label} to ${expected}`, () => {
      expect(classifyS3Error(err)).toBe(expected)
    })
  }

  it('never invents success: every unrecognised failure is still a failure', () => {
    // Unknown SDK errors map to actionable `network`, never success.
    const reason = classifyS3Error(Object.assign(new Error('?'), { name: 'SomeFutureSdkError' }))
    expect(['timeout', 'forbidden', 'not_found', 'network', 'disabled']).toContain(reason)
  })
})
