/**
 * Inactivity timer (no DOM): `onWarn` / `onLock` from last `bump()`; `bump` resets and may
 * `onReset` if a warning was showing. Wire in `ui/useInactivityLock`.
 */
export interface InactivityTimerOptions {
  warnAfterMs: number
  lockAfterMs: number
  onWarn: () => void
  onLock: () => void
  /** Called when activity clears an active warning (hide the banner). */
  onReset?: () => void
}

export interface InactivityTimer {
  /** Pushes back both deadlines (call on each activity, and once at startup). */
  bump(): void
  /** Cancels pending warn/lock (unmount / already locked). */
  stop(): void
}

export function createInactivityTimer(options: InactivityTimerOptions): InactivityTimer {
  const { warnAfterMs, lockAfterMs, onWarn, onLock, onReset } = options
  if (lockAfterMs < warnAfterMs) {
    throw new Error('createInactivityTimer: lockAfterMs must be >= warnAfterMs')
  }

  let warnHandle: ReturnType<typeof setTimeout> | null = null
  let lockHandle: ReturnType<typeof setTimeout> | null = null
  let warned = false

  const clear = () => {
    if (warnHandle !== null) {
      clearTimeout(warnHandle)
      warnHandle = null
    }
    if (lockHandle !== null) {
      clearTimeout(lockHandle)
      lockHandle = null
    }
  }

  return {
    bump() {
      const wasWarned = warned
      clear()
      warned = false
      if (wasWarned) onReset?.()
      warnHandle = setTimeout(() => {
        warned = true
        warnHandle = null
        onWarn()
      }, warnAfterMs)
      lockHandle = setTimeout(() => {
        lockHandle = null
        onLock()
      }, lockAfterMs)
    },
    stop() {
      clear()
      warned = false
    },
  }
}
