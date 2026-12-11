import { AlertTriangle } from 'lucide-react'
import { S } from '@/i18n'

/**
 * Confined fallback for the app's SECONDARY chrome — the install banner, the PWA update notice, the
 * inactivity warning and the database notice. Each of these is wrapped in its own `ErrorBoundary`;
 * a crash there must not bring down the shell, but it must not vanish silently either. This shows a
 * small, unobtrusive corner note so the failure is visible to the user — the record, the bar and
 * the screen stay fully usable behind it.
 *
 * Deliberately minimal and non-interactive: there is nothing for the user to retry on a crashed
 * banner, so it only informs.
 */
export function ChromeErrorFallback({ message = S.errors.secondaryUnavailable }: { message?: string }) {
  return (
    <p
      role="status"
      className="fixed bottom-4 left-4 z-overlay flex max-w-sm items-start gap-2 rounded-md bg-surface px-4 py-3 text-sm text-ink shadow-overlay"
    >
      <span className="flex h-5 shrink-0 items-center">
        <AlertTriangle size={16} className="text-warn" aria-hidden />
      </span>
      {message}
    </p>
  )
}
