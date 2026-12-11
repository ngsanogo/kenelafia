import { useEffect, useRef, useState } from 'react'
import { createInactivityTimer } from '@/core/inactivityTimer'

/** Events that count as activity and postpone the lock. */
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const

/**
 * Ceiling on how long {@link InactivityLockOptions.holdWhile} may postpone the lock, in total.
 *
 * Sized to clear a slow foreground operation, like seeding demo data, with margin, while keeping
 * the worst case for an unattended machine bounded and short.
 */
const DEFAULT_MAX_HOLD_MS = 10 * 60_000

export interface InactivityLockOptions {
  warnAfterMs: number
  lockAfterMs: number
  onLock: () => void
  /**
   * True while the app is preparing a screen the user is waiting for and cannot yet interact
   * with — e.g. the demo seed running behind the splash.
   *
   * Locking purges the DEK (`App.tsx`), so firing it inside such an operation destroys the key
   * that operation is using, corrupting whatever it was writing.
   *
   * The hold is bounded by {@link InactivityLockOptions.maxHoldMs}: an operation that hangs must not
   * keep an unattended workstation unlocked forever. Nothing else changes — the clock stays armed the
   * whole time, real user activity still resets it, and the lock still fires the moment the operation
   * finishes if the machine is genuinely idle.
   */
  holdWhile?: boolean
  /** Longest the lock may be postponed past its deadline by `holdWhile`. Default 10 min. */
  maxHoldMs?: number
}

export interface InactivityLockState {
  /** True while the pre-lock warning banner should show. */
  warning: boolean
  /** Milliseconds until lock while warning is active; 0 otherwise. */
  remainingMs: number
}

/**
 * Arms a two-phase inactivity lock (warn then lock). Active only when `enabled`
 * (open session and not already locked). Callbacks are read via refs so the effect depends
 * only on `enabled` / delays (otherwise a parent re-render would reset the timer forever).
 */
export function useInactivityLock(
  enabled: boolean,
  options: InactivityLockOptions,
): InactivityLockState {
  const {
    warnAfterMs,
    lockAfterMs,
    onLock,
    holdWhile = false,
    maxHoldMs = DEFAULT_MAX_HOLD_MS,
  } = options
  const onLockRef = useRef(onLock)
  onLockRef.current = onLock
  // Read through refs so a change of either does not restart the timer (see the effect's deps).
  const holdRef = useRef(holdWhile)
  holdRef.current = holdWhile
  const maxHoldRef = useRef(maxHoldMs)
  maxHoldRef.current = maxHoldMs

  const [warning, setWarning] = useState(false)
  const [remainingMs, setRemainingMs] = useState(0)
  const graceMs = lockAfterMs - warnAfterMs

  useEffect(() => {
    if (!enabled) {
      setWarning(false)
      setRemainingMs(0)
      return
    }

    let tickHandle: ReturnType<typeof setInterval> | null = null
    let warnStartedAt = 0
    /**
     * When the first hold began, so the total hold can be capped. Null when not holding.
     *
     * Refilled by user activity only (see `onActivity`), never by our own postponement — postponing
     * calls `timer.bump()`, and treating that as activity would restart the budget on every hold, so
     * the cap could never elapse and the fail-closed ceiling would become fail-open. Nor by `onReset`,
     * which fires only when a warning happened to be showing: activity outside that window is still
     * activity.
     */
    let holdingSince: number | null = null

    const clearTick = () => {
      if (tickHandle !== null) {
        clearInterval(tickHandle)
        tickHandle = null
      }
    }

    const startCountdown = () => {
      clearTick()
      warnStartedAt = Date.now()
      setRemainingMs(graceMs)
      tickHandle = setInterval(() => {
        const left = Math.max(0, graceMs - (Date.now() - warnStartedAt))
        setRemainingMs(left)
      }, 250)
    }

    const timer = createInactivityTimer({
      warnAfterMs,
      lockAfterMs,
      onWarn: () => {
        setWarning(true)
        startCountdown()
      },
      onLock: () => {
        // Hold, never skip: postpone while a foreground operation holds the key, and only up to
        // `maxHoldMs` in total. Past that the lock fires regardless — an operation that never finishes
        // must not leave an unattended workstation unlocked.
        if (holdRef.current) {
          holdingSince ??= Date.now()
          if (Date.now() - holdingSince < maxHoldRef.current) {
            timer.bump()
            return
          }
        }
        holdingSince = null
        clearTick()
        setWarning(false)
        setRemainingMs(0)
        onLockRef.current()
      },
      onReset: () => {
        clearTick()
        setWarning(false)
        setRemainingMs(0)
      },
    })

    // Any user input means the machine is attended: refill the hold budget and push the deadlines.
    const onActivity = () => {
      holdingSince = null
      timer.bump()
    }
    timer.bump()
    for (const ev of ACTIVITY_EVENTS) {
      window.addEventListener(ev, onActivity, { passive: true })
    }
    return () => {
      timer.stop()
      clearTick()
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity)
    }
  }, [enabled, warnAfterMs, lockAfterMs, graceMs])

  return { warning, remainingMs }
}
