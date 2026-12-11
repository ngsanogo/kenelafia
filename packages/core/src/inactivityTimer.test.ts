import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInactivityTimer } from './inactivityTimer'

describe('createInactivityTimer (warn then lock)', () => {
  afterEach(() => vi.useRealTimers())

  it('fires onWarn then onLock at the configured delays', () => {
    vi.useFakeTimers()
    const onWarn = vi.fn()
    const onLock = vi.fn()
    createInactivityTimer({
      warnAfterMs: 3000,
      lockAfterMs: 5000,
      onWarn,
      onLock,
    }).bump()

    vi.advanceTimersByTime(2999)
    expect(onWarn).not.toHaveBeenCalled()
    expect(onLock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onWarn).toHaveBeenCalledOnce()
    expect(onLock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1999)
    expect(onLock).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onLock).toHaveBeenCalledOnce()
  })

  it('bump() after warn calls onReset and postpones lock', () => {
    vi.useFakeTimers()
    const onWarn = vi.fn()
    const onLock = vi.fn()
    const onReset = vi.fn()
    const timer = createInactivityTimer({
      warnAfterMs: 3000,
      lockAfterMs: 5000,
      onWarn,
      onLock,
      onReset,
    })
    timer.bump()
    vi.advanceTimersByTime(3000)
    expect(onWarn).toHaveBeenCalledOnce()

    timer.bump()
    expect(onReset).toHaveBeenCalledOnce()
    expect(onLock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(2999)
    expect(onWarn).toHaveBeenCalledTimes(1)
    expect(onLock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onWarn).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(1999)
    expect(onLock).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onLock).toHaveBeenCalledOnce()
  })

  it('stop() cancels pending warn and lock', () => {
    vi.useFakeTimers()
    const onWarn = vi.fn()
    const onLock = vi.fn()
    const timer = createInactivityTimer({
      warnAfterMs: 3000,
      lockAfterMs: 5000,
      onWarn,
      onLock,
    })
    timer.bump()
    timer.stop()
    vi.advanceTimersByTime(10_000)
    expect(onWarn).not.toHaveBeenCalled()
    expect(onLock).not.toHaveBeenCalled()
  })

  it('rejects lockAfterMs < warnAfterMs, before wiring anything', () => {
    // Spies prove nothing was armed before the throw.
    vi.useFakeTimers()
    const onWarn = vi.fn()
    const onLock = vi.fn()
    expect(() =>
      createInactivityTimer({ warnAfterMs: 5000, lockAfterMs: 3000, onWarn, onLock }),
    ).toThrow(/lockAfterMs/)
    vi.advanceTimersByTime(60_000)
    expect(onWarn).not.toHaveBeenCalled()
    expect(onLock).not.toHaveBeenCalled()
  })
})
