// @vitest-environment jsdom
/**
 * The inactivity lock purges the DEK, so when it fires is a data-security decision and a
 * data-integrity one at the same time.
 *
 * These tests exist because the lock can fire inside an operation that is still using the key,
 * destroying it mid-operation and leaving a partial write behind.
 *
 * The fix must not weaken the control, so both directions are asserted: the hold postpones the lock
 * while such an operation runs, and it is bounded, so an operation that never finishes still locks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { useInactivityLock, type InactivityLockOptions } from './useInactivityLock'

const WARN = 3 * 60_000
const LOCK = 5 * 60_000

function Harness(props: Partial<InactivityLockOptions> & { onLock: () => void }) {
  useInactivityLock(true, {
    warnAfterMs: WARN,
    lockAfterMs: LOCK,
    ...props,
  })
  return null
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useInactivityLock', () => {
  it('locks after the deadline when nothing is held', () => {
    const onLock = vi.fn()
    render(<Harness onLock={onLock} />)
    vi.advanceTimersByTime(LOCK - 1)
    expect(onLock).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onLock).toHaveBeenCalledTimes(1)
  })

  /**
   * Production is unaffected: `holdWhile` defaults to false, and in the app it is
   * `demoBootstrap && !demoReady`, where `demoReady` starts at `!demoBootstrap` — so outside a demo
   * bundle the hold can never engage. A change here that silently disabled the lock in production
   * would be far worse than the bug it fixes, which is why this is asserted rather than assumed.
   */
  it('does not hold by default', () => {
    const onLock = vi.fn()
    render(<Harness onLock={onLock} holdWhile={undefined} />)
    vi.advanceTimersByTime(LOCK)
    expect(onLock).toHaveBeenCalledTimes(1)
  })

  it('postpones the lock while a foreground operation holds the key', () => {
    const onLock = vi.fn()
    // A budget wide enough to isolate the postponement property; the ceiling has its own test below.
    render(<Harness onLock={onLock} holdWhile maxHoldMs={60 * 60_000} />)
    // Four deadlines' worth of idleness: without the hold this would have locked four times over.
    vi.advanceTimersByTime(4 * LOCK)
    expect(onLock).not.toHaveBeenCalled()
  })

  /** Fail-closed: a hung operation must not keep an unattended workstation unlocked. */
  it('locks anyway once the hold budget is spent', () => {
    const onLock = vi.fn()
    render(<Harness onLock={onLock} holdWhile maxHoldMs={2 * 60_000} />)
    vi.advanceTimersByTime(LOCK) // first deadline: held
    expect(onLock).not.toHaveBeenCalled()
    // Deadlines keep coming; the hold expires 2 min after the first one was postponed.
    vi.advanceTimersByTime(LOCK)
    expect(onLock).toHaveBeenCalledTimes(1)
  })

  it('locks as soon as the operation finishes, without waiting for a fresh deadline', () => {
    const onLock = vi.fn()
    const { rerender } = render(<Harness onLock={onLock} holdWhile />)
    vi.advanceTimersByTime(LOCK)
    expect(onLock).not.toHaveBeenCalled()

    // Operation done, machine still idle → the next deadline locks.
    rerender(<Harness onLock={onLock} holdWhile={false} />)
    vi.advanceTimersByTime(LOCK)
    expect(onLock).toHaveBeenCalledTimes(1)
  })

  /**
   * The budget must be refilled by activity, and by nothing else: hanging it off `onReset` instead
   * would miss a keypress outside the window where a warning happens to be showing, and the session
   * would lock mid-operation anyway. Activity is activity whether or not a banner is up.
   */
  it('real user activity resets both the clock and the hold budget', () => {
    const onLock = vi.fn()
    render(<Harness onLock={onLock} holdWhile maxHoldMs={2 * 60_000} />)
    vi.advanceTimersByTime(LOCK) // first deadline: held, budget now running
    window.dispatchEvent(new Event('keydown'))
    // Budget refilled → the next deadline is held again instead of locking.
    vi.advanceTimersByTime(LOCK)
    expect(onLock).not.toHaveBeenCalled()
    // …and it is still only a 2 min budget, so the deadline after that locks.
    vi.advanceTimersByTime(LOCK)
    expect(onLock).toHaveBeenCalledTimes(1)
  })
})
