import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POOL_END_BUDGET_MS, SHUTDOWN_DRAIN_MS, createShutdown, type ShutdownDeps } from './shutdown.js'

/**
 * Graceful shutdown is bounded at every step. Every path runs on fake timers against a fake
 * server and pool: what is under test is the ORDER and the BOUNDS, which a real SIGTERM cannot show
 * without waiting 35 seconds and killing the test runner.
 */

function harness(overrides: { closes?: boolean; poolEnds?: 'resolve' | 'hang' | 'reject' } = {}) {
  const calls: string[] = []
  let onClosed: (() => void) | undefined
  const deps: ShutdownDeps = {
    server: {
      close: vi.fn((cb: () => void) => {
        calls.push('server.close')
        onClosed = cb
        if (overrides.closes ?? true) cb()
      }),
      closeAllConnections: vi.fn(() => {
        calls.push('server.closeAllConnections')
      }),
    },
    pool: {
      end: vi.fn(() => {
        calls.push('pool.end')
        const mode = overrides.poolEnds ?? 'resolve'
        if (mode === 'hang') return new Promise<void>(() => {})
        return mode === 'reject' ? Promise.reject(new Error('pool refused')) : Promise.resolve()
      }),
    },
    stopJobs: vi.fn(() => {
      calls.push('stopJobs')
    }),
    exit: vi.fn((code: number) => {
      calls.push(`exit(${code})`)
    }),
  }
  return { deps, calls, finishDrain: () => onClosed?.() }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('createShutdown', () => {
  it('stops jobs, drains, closes the pool, then exits once — on the clean path', async () => {
    const { deps, calls } = harness()
    createShutdown(deps)('SIGTERM')
    await vi.runAllTimersAsync()

    expect(calls).toEqual(['stopJobs', 'server.close', 'pool.end', 'exit(0)'])
    expect(deps.server.closeAllConnections).not.toHaveBeenCalled()
  })

  it('destroys the remaining sockets when the drain budget runs out, then still exits', async () => {
    const { deps, calls } = harness({ closes: false })
    createShutdown(deps)('SIGTERM')

    await vi.advanceTimersByTimeAsync(SHUTDOWN_DRAIN_MS - 1)
    expect(deps.server.closeAllConnections).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(calls).toEqual([
      'stopJobs',
      'server.close',
      'server.closeAllConnections',
      'pool.end',
      'exit(0)',
    ])
  })

  it('exits after the pool budget when pool.end never resolves (a handler still holds its client)', async () => {
    const { deps } = harness({ poolEnds: 'hang' })
    createShutdown(deps)('SIGTERM')

    await vi.advanceTimersByTimeAsync(POOL_END_BUDGET_MS - 1)
    expect(deps.exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('exits cleanly, without an unhandled rejection, when pool.end rejects', async () => {
    const { deps } = harness({ poolEnds: 'reject' })
    createShutdown(deps)('SIGTERM')
    await vi.runAllTimersAsync()
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('calls exit once even when the late drain callback, the pool and the timers all finish', async () => {
    const { deps, finishDrain } = harness({ closes: false })
    createShutdown(deps)('SIGTERM')
    await vi.advanceTimersByTimeAsync(SHUTDOWN_DRAIN_MS)
    finishDrain() // the server reports closed after its sockets were destroyed
    await vi.runAllTimersAsync()

    expect(deps.pool.end).toHaveBeenCalledTimes(1)
    expect(deps.exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('ignores a second signal', async () => {
    const { deps } = harness()
    const shutdown = createShutdown(deps)
    shutdown('SIGTERM')
    shutdown('SIGINT')
    await vi.runAllTimersAsync()
    expect(deps.server.close).toHaveBeenCalledTimes(1)
    expect(deps.stopJobs).toHaveBeenCalledTimes(1)
  })
})

/**
 * The budgets only mean something if the orchestrator waits longer than their sum. That fact lives
 * in a deploy file a comment cannot keep in step, so it is read from it.
 */
describe('shutdown budgets fit inside the kill deadline', () => {
  const budgetSeconds = (SHUTDOWN_DRAIN_MS + POOL_END_BUDGET_MS) / 1000

  it('compose stop_grace_period (sync-api service)', () => {
    const compose = readFileSync(new URL('../../../../docker-compose.yml', import.meta.url), 'utf8')
    const service = compose.slice(compose.indexOf('\n  sync-api:'))
    const grace = /stop_grace_period:\s*(\d+)s/.exec(service)
    expect(grace, 'sync-api must declare stop_grace_period in seconds').not.toBeNull()
    expect(Number(grace![1])).toBeGreaterThan(budgetSeconds)
  })
})
