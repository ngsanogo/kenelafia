import { Lock } from 'lucide-react'
import { S, fmt } from '@/i18n'

/**
 * Non-blocking pre-lock notice: inactivity detected, lock in `remainingMs`.
 * Activity anywhere dismisses it (timer reset in `useInactivityLock`). It floats just under the top
 * bar, because the person may be scrolled anywhere when it matters.
 */
export function InactivityWarningBanner({
  visible,
  remainingMs,
}: {
  visible: boolean
  remainingMs: number
}) {
  if (!visible) return null
  const sec = Math.max(1, Math.ceil(remainingMs / 1000))
  return (
    <div className="pointer-events-none fixed inset-x-0 top-16 z-overlay mx-auto flex max-w-xl justify-center px-4">
      <p
        role="status"
        className="flex items-center gap-2 rounded-md bg-surface px-4 py-3 text-sm text-ink tabular-nums shadow-overlay"
      >
        <Lock size={16} className="shrink-0 text-warn" aria-hidden />
        {fmt(S.lock.inactivityWarning, { sec })}
      </p>
    </div>
  )
}
