import { reportEvent } from '@/core/observability'
import { warnFailure } from '@/telemetry/consoleSafe'

/**
 * Contexts allowed to swallow a failure into telemetry only (no user-visible error).
 *
 * Clinical / cash / queue **panels** must NOT appear here — a failed read there must surface
 * an i18n alert (loading ≠ empty ≠ error). Soft chrome may stay quiet:
 * - workspace list / touch (shell housekeeping)
 * - sync status refresh (banner has its own path)
 * - settings foundations HLC probe (non-clinical chrome)
 * - patient **header badges** only (allergy / billing counts) — soft-fail
 *   counters, never invent a second error surface on the chart header. The pregnancy flag is
 *   NOT quiet: its read shares the obstetric tab decision (`present` / `absent` / `unreadable`).
 *
 * Enforced by `quietCatch.allowlist.test.ts` (source scan). Adding a call site requires adding
 * the context string here with a review comment, or fixing the caller to surface UI state.
 */
export const QUIET_CATCH_ALLOWLIST = [
  'listWorkspaces',
  'touchWorkspace',
  'sync.refreshStatus',
  'settings.foundations.hlc',
  'patient.billingBadge',
  'patient.allergyBadge',
] as const

export type QuietCatchContext = (typeof QUIET_CATCH_ALLOWLIST)[number]

/**
 * Best-effort catch for fire-and-forget housekeeping (workspace list refresh, touch last-used…).
 * Never empty: empty `.catch(() => {})` made operator actions look like "nothing happened".
 * Telemetry is PHI-safe (error name only). Callers that can update UI should prefer
 * `setError(userFacingError(e))` instead.
 */
export function quietCatch(context: QuietCatchContext): (err: unknown) => void {
  return (err) => {
    reportEvent('error.rejection', {
      errorName: err instanceof Error ? err.name : 'Error',
    })
    // `context` comes from the closed allowlist above, so the production line is scope + bucketed
    // error name and nothing else. Two of those contexts are patient badges: an exception raised
    // while reading a chart can quote it, and this console is shared.
    warnFailure(`quiet.${context}`, err)
  }
}
