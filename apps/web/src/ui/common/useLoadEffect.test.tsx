// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import Dexie from 'dexie'
import { ForbiddenError } from '@kenelafia/api-contract'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'
import { ReadForbiddenError, ReadGuard, SIGN_IN_SCOPE } from '@/auth/readGuard'
import { isBenignPostUnmountRejection, useLoadEffect } from './useLoadEffect'
import { WorkspaceActivityProvider } from './workspaceActivity'

/**
 * What this file proves, and how it can go red.
 *
 * The hook filters only a read whose database or session ended after unmount. The wiring tests
 * observe the real unhandled-rejection channel through a listener registered on `process`:
 * rejections the hook rethrows MUST reach it (the loud tests), the benign one must NOT (the quiet
 * test). Registering our own listener also keeps the run green while a rejection fires — without
 * it, Vitest fails the whole run on the first unhandled rejection, which is precisely the CI
 * symptom this hook removes.
 *
 * Sabotage both ways: widen the filter (swallow everything) and the loud tests fail on an empty
 * capture; remove the filter (bare `void load()`) and the quiet test fails on a captured
 * `DatabaseClosedError`.
 */

function Probe({ load }: { load: () => Promise<void> }) {
  useLoadEffect(load)
  return null
}

/** Capture unhandled rejections for the duration of `run`, then detach. */
async function captureUnhandled(run: () => void): Promise<unknown[]> {
  const seen: unknown[] = []
  const listener = (reason: unknown) => {
    seen.push(reason)
  }
  process.on('unhandledRejection', listener)
  try {
    run()
    // Node surfaces an unhandled rejection on a later tick, not at rejection time: give it two
    // macrotasks. Tick-based, not duration-based — machine load cannot reopen this window.
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
  } finally {
    process.off('unhandledRejection', listener)
  }
  return seen
}

describe('isBenignPostUnmountRejection', () => {
  const ended: [string, Error][] = [
    ['the database closed', new Dexie.DatabaseClosedError('Database has been closed')],
    ['nobody is signed in any more', new ReadForbiddenError('billing:read', 'no session open')],
    ['the next person may read less', new ForbiddenError('clinical:read', 'Cashier')],
    ['the key is gone', new SealedRecordLockedError('Invoice', 'inv-1')],
  ]

  it.each(ended)('ignores a read that ended because %s, once its screen is gone', (_why, err) => {
    expect(isBenignPostUnmountRejection(err, true)).toBe(true)
  })

  it.each(ended)('keeps it loud while still mounted (%s): that screen is broken', (_why, err) => {
    expect(isBenignPostUnmountRejection(err, false)).toBe(false)
  })

  it('keeps any other post-unmount error loud', () => {
    expect(isBenignPostUnmountRejection(new TypeError('boom'), true)).toBe(false)
    // A non-Error reason can never match the name check; stays loud.
    expect(isBenignPostUnmountRejection('DatabaseClosedError', true)).toBe(false)
  })
})

describe('useLoadEffect', () => {
  it('silences a DatabaseClosedError that lands after unmount (the teardown race)', async () => {
    let reject!: (e: unknown) => void
    const load = () =>
      new Promise<void>((_, rej) => {
        reject = rej
      })
    const seen = await captureUnhandled(() => {
      render(<Probe load={load} />)
      cleanup()
      reject(new Dexie.DatabaseClosedError('Database has been closed'))
    })
    expect(seen).toEqual([])
  })

  it('silences a read the guard refuses after sign-out (the next person saw an error banner)', async () => {
    const guard = new ReadGuard()
    let signOut!: () => void
    const load = () =>
      new Promise<void>((resolve, reject) => {
        signOut = () => {
          guard.set(SIGN_IN_SCOPE)
          try {
            guard.assert('billing:read')
            resolve()
          } catch (err) {
            reject(err)
          }
        }
      })
    const seen = await captureUnhandled(() => {
      render(<Probe load={load} />)
      cleanup()
      signOut()
    })
    expect(seen).toEqual([])
  })

  it('rethrows a failure while mounted — the screen is broken and the global channel must hear it', async () => {
    const failure = new Error('load exploded')
    const seen = await captureUnhandled(() => {
      render(<Probe load={() => Promise.reject(failure)} />)
    })
    expect(seen).toEqual([failure])
    cleanup()
  })

  it('rethrows a post-unmount failure that is NOT the close race', async () => {
    let reject!: (e: unknown) => void
    const load = () =>
      new Promise<void>((_, rej) => {
        reject = rej
      })
    const failure = new TypeError('stale read path')
    const seen = await captureUnhandled(() => {
      render(<Probe load={load} />)
      cleanup()
      reject(failure)
    })
    expect(seen).toEqual([failure])
  })

  it('re-runs the load when a signal changes, without needing a new load identity', () => {
    const calls: number[] = []
    const load = () => {
      calls.push(1)
      return Promise.resolve()
    }
    function Host({ tick }: { tick: number }) {
      useLoadEffect(load, [tick])
      return null
    }
    const { rerender } = render(<Host tick={1} />)
    rerender(<Host tick={1} />)
    expect(calls.length).toBe(1)
    rerender(<Host tick={2} />)
    expect(calls.length).toBe(2)
    cleanup()
  })
})

/**
 * A screen's own loader behind the inactivity lock (`workspaceActivity.tsx`): it reran on the lock's
 * session change and its refusal reached the global channel — the "unexpected error" note over a
 * screen the person had just unlocked.
 */
describe('useLoadEffect — behind the inactivity lock', () => {
  function Host({
    load,
    locked,
    resumed,
  }: {
    load: () => Promise<void>
    locked: boolean
    resumed: number
  }) {
    return (
      <WorkspaceActivityProvider value={{ locked, resumed }}>
        <Probe load={load} />
      </WorkspaceActivityProvider>
    )
  }

  it('runs nothing while the screen is locked, and runs once it is unlocked', async () => {
    const guard = new ReadGuard()
    guard.set(SIGN_IN_SCOPE)
    const badges = vi.fn(async () => {
      guard.assert('billing:read')
    })
    let view!: ReturnType<typeof render>
    const seen = await captureUnhandled(() => {
      view = render(<Host load={badges} locked resumed={0} />)
    })
    expect(badges).not.toHaveBeenCalled()
    expect(seen).toEqual([])

    guard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    view.rerender(<Host load={badges} locked={false} resumed={0} />)
    expect(badges).toHaveBeenCalledTimes(1)
    // And again once the person session is proven to the server after the unlock.
    view.rerender(<Host load={badges} locked={false} resumed={1} />)
    expect(badges).toHaveBeenCalledTimes(2)
    cleanup()
  })
})
