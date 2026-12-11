// @vitest-environment jsdom
/**
 * `useLoadable` is the one place a chart panel turns a local read into render state. Every rule
 * below is pinned here, against the hook itself, with a render log where "never, not even for one
 * frame" is the claim.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { S } from '@/i18n'
import { ReadGuard, SIGN_IN_SCOPE } from '@/auth/readGuard'
import { WorkspaceActivityProvider } from './workspaceActivity'

const userFacingError = vi.hoisted(() => vi.fn())
vi.mock('@/ui/common/errorMessage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ui/common/errorMessage')>()
  userFacingError.mockImplementation(actual.userFacingError)
  return { ...actual, userFacingError }
})

import { useLoadable } from './useLoadable'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Settle a deferred inside `act`, so the hook's continuation and the re-render both flush. */
async function settle(run: () => void, promise: Promise<unknown>) {
  await act(async () => {
    run()
    await promise.catch(() => {})
  })
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('useLoadable — the read-state contract of chart panels (#30)', () => {
  it('is loading (data null, no error) until the first read settles, then holds the rows', async () => {
    const read = deferred<string[]>()
    const load = vi.fn(() => read.promise)
    const { result } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: load },
    })
    expect(result.current).toMatchObject({ data: null, loadError: null })
    await settle(() => read.resolve(['a']), read.promise)
    expect(result.current).toMatchObject({ data: ['a'], loadError: null })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('a failed read sets loadError and leaves data as it was — never an invented []', async () => {
    const load = vi.fn<() => Promise<string[]>>().mockResolvedValueOnce(['kept'])
    const { result } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: load },
    })
    await waitFor(() => expect(result.current.data).toEqual(['kept']))

    load.mockRejectedValueOnce(new Error('unreadable'))
    await act(() => result.current.reload())
    expect(result.current.loadError).toBe(S.common.listLoadFailed)
    expect(result.current.data).toEqual(['kept'])
  })

  it('a failed FIRST read is an error, not an empty list', async () => {
    const load = vi.fn<() => Promise<string[]>>().mockRejectedValue(new Error('unreadable'))
    const { result } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: load },
    })
    await waitFor(() => expect(result.current.loadError).toBe(S.common.listLoadFailed))
    expect(result.current.data).toBeNull()
  })

  it('uses the caller fallback message for an error it cannot localise', async () => {
    const load = vi.fn<() => Promise<string[]>>().mockRejectedValue(new Error('unreadable'))
    const { result } = renderHook(
      ({ source }) => useLoadable(source, { fallbackMessage: S.history.loadError }),
      { initialProps: { source: load } },
    )
    await waitFor(() => expect(result.current.loadError).toBe(S.history.loadError))
  })

  it('lets a caller name WHICH failure it is, and then does not fall back to the generic line', async () => {
    const forbidden = Object.assign(new Error('refused'), { status: 403 })
    const load = vi.fn<() => Promise<string[]>>().mockRejectedValue(forbidden)
    const refusedLine = 'This account may not read it.'
    const describeError = vi.fn((err: unknown) =>
      (err as { status?: number }).status === 403 ? refusedLine : S.history.loadError,
    )
    const { result } = renderHook(({ source }) => useLoadable(source, { describeError }), {
      initialProps: { source: load },
    })
    await waitFor(() => expect(result.current.loadError).toBe(refusedLine))
    expect(describeError).toHaveBeenCalledWith(forbidden)
    // The describer REPLACES the default mapping; it does not run beside it.
    expect(userFacingError).not.toHaveBeenCalled()
  })

  it('reload after a failure keeps the alert up WHILE the retry runs, and clears it on success', async () => {
    const load = vi.fn<() => Promise<string[]>>().mockRejectedValueOnce(new Error('unreadable'))
    const { result } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: load },
    })
    await waitFor(() => expect(result.current.loadError).toBe(S.common.listLoadFailed))

    const retry = deferred<string[]>()
    load.mockReturnValueOnce(retry.promise)
    let reloading!: Promise<void>
    act(() => {
      reloading = result.current.reload()
    })
    // The retry is in flight. Clearing the error here is exactly the regression: the panel would
    // render its EMPTY copy ("no lab results") for as long as the retry takes.
    expect(result.current.loadError).toBe(S.common.listLoadFailed)
    expect(result.current.data).toBeNull()

    await settle(() => retry.resolve([]), reloading)
    expect(result.current).toMatchObject({ data: [], loadError: null })
  })

  it('a new source resets to loading IN THE SAME RENDER — the previous rows never paint under it', async () => {
    const renders: { source: unknown; data: string[] | null }[] = []
    const loadA = vi.fn(() => Promise.resolve(['patient A']))
    const readB = deferred<string[]>()
    const loadB = vi.fn(() => readB.promise)
    const { result, rerender } = renderHook(
      ({ source }) => {
        const state = useLoadable(source)
        renders.push({ source, data: state.data })
        return state
      },
      { initialProps: { source: loadA } },
    )
    await waitFor(() => expect(result.current.data).toEqual(['patient A']))

    rerender({ source: loadB })
    expect(result.current).toMatchObject({ data: null, loadError: null })
    // The claim is "not even for one frame": no render ever paired source B with A's rows.
    expect(renders.filter((r) => r.source === loadB).map((r) => r.data)).not.toContainEqual([
      'patient A',
    ])

    await settle(() => readB.resolve(['patient B']), readB.promise)
    expect(result.current.data).toEqual(['patient B'])
  })

  it('a slow read for the PREVIOUS source that settles after the new one is ignored', async () => {
    const readA = deferred<string[]>()
    const readB = deferred<string[]>()
    const loadA = () => readA.promise
    const loadB = () => readB.promise
    const { result, rerender } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: loadA },
    })
    rerender({ source: loadB })
    await settle(() => readB.resolve(['patient B']), readB.promise)
    expect(result.current.data).toEqual(['patient B'])

    await settle(() => readA.resolve(['patient A']), readA.promise)
    expect(result.current.data).toEqual(['patient B'])
  })

  it('within one source, only the LATEST read may settle — an older, slower one is dropped', async () => {
    const first = deferred<string[]>()
    const second = deferred<string[]>()
    const load = vi
      .fn<() => Promise<string[]>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const { result } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: load },
    })
    let reloading!: Promise<void>
    act(() => {
      reloading = result.current.reload()
    })
    await settle(() => second.resolve(['after the write']), reloading)
    expect(result.current.data).toEqual(['after the write'])

    // The mount read was started BEFORE the write and returns the pre-write rows: it must not win.
    await settle(() => first.resolve(['before the write']), first.promise)
    expect(result.current.data).toEqual(['after the write'])
  })

  it('a read settling after unmount is dropped — not even turned into an error message', async () => {
    const read = deferred<string[]>()
    const { unmount } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: () => read.promise },
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    unmount()
    // The classic teardown race: the database closes under a read the screen no longer needs.
    const closed = Object.assign(new Error('closed'), { name: 'DatabaseClosedError' })
    await settle(() => read.reject(closed), read.promise)
    expect(userFacingError).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('reload never rejects: a failure lands in loadError, so `void reload()` is safe', async () => {
    const load = vi.fn<() => Promise<string[]>>().mockRejectedValue(new Error('unreadable'))
    const { result } = renderHook(({ source }) => useLoadable(source), {
      initialProps: { source: load },
    })
    await waitFor(() => expect(result.current.loadError).not.toBeNull())
    await act(async () => {
      await expect(result.current.reload()).resolves.toBeUndefined()
    })
  })

  it('a changed signal re-reads the SAME source without resetting to loading', async () => {
    const next = deferred<string[]>()
    const load = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(['v1'])
      .mockReturnValueOnce(next.promise)
    const { result, rerender } = renderHook(
      ({ source, tick }) => useLoadable(source, { signals: [tick] }),
      { initialProps: { source: load, tick: 0 } },
    )
    await waitFor(() => expect(result.current.data).toEqual(['v1']))

    rerender({ source: load, tick: 1 })
    expect(load).toHaveBeenCalledTimes(2)
    // No skeleton flash: the current rows stay until the re-read answers.
    expect(result.current.data).toEqual(['v1'])

    await settle(() => next.resolve(['v2']), next.promise)
    expect(result.current.data).toEqual(['v2'])
  })
})

/**
 * Behind the inactivity lock (`workspaceActivity.tsx`). The lock narrows the read guard to the
 * sign-in screen's scope and changes the session, so every panel's `load` changed identity and read
 * again — under a scope that refuses the record. The refusals stayed on screen after the unlock.
 */
describe('useLoadable — behind the inactivity lock', () => {
  const guard = new ReadGuard()
  /** What a panel's read does: the guard first, then the rows. */
  const readRows = async () => {
    guard.assert('patient:read')
    return ['row']
  }
  const desk = { kind: 'session', ctx: { role: 'MedicalSecretary' } } as const

  /** What the panel shows: its rows, its error, or nothing yet. */
  function Panel({ load }: { load: () => Promise<string[]> }) {
    const { data, loadError } = useLoadable(load)
    return <p data-testid="panel">{loadError ?? (data ? data.join(',') : 'loading')}</p>
  }
  const shown = () => screen.getByTestId('panel').textContent

  function screenAt(locked: boolean, resumed: number, load: () => Promise<string[]>) {
    return (
      <WorkspaceActivityProvider value={{ locked, resumed }}>
        <Panel load={load} />
      </WorkspaceActivityProvider>
    )
  }

  it('reads nothing while the screen is locked, then reads once it is unlocked', async () => {
    guard.set(desk)
    const atDesk = vi.fn(readRows)
    const { rerender } = render(screenAt(false, 0, atDesk))
    await waitFor(() => expect(shown()).toBe('row'))

    // The lock: the guard narrows to the sign-in screen and the session, so the load, changes.
    guard.set(SIGN_IN_SCOPE)
    const whileLocked = vi.fn(readRows)
    rerender(screenAt(true, 0, whileLocked))
    await act(async () => {})
    expect(whileLocked).not.toHaveBeenCalled()
    expect(shown()).toBe('loading')

    // The unlock: the session's scope is back, and the panel reads.
    guard.set(desk)
    const afterUnlock = vi.fn(readRows)
    rerender(screenAt(false, 0, afterUnlock))
    await waitFor(() => expect(shown()).toBe('row'))
    expect(afterUnlock).toHaveBeenCalledTimes(1)
  })

  it('reads again once the unlock has proven the person to the server', async () => {
    guard.set(desk)
    const load = vi.fn(readRows)
    const { rerender } = render(screenAt(false, 0, load))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    rerender(screenAt(false, 1, load))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(shown()).toBe('row')
  })
})
