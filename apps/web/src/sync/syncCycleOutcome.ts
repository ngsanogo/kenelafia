import type { SyncReport } from './syncNow'

/**
 * Partial clinical/attachment/audit failures must not count as `lastSuccessAt` green — transport
 * alone can succeed while those fail.
 */
export type SyncCycleOutcome = 'full_success' | 'partial_failure'

export function syncCycleOutcome(
  report: Pick<SyncReport, 'push' | 'attachments' | 'auditFailed'>,
): SyncCycleOutcome {
  if (report.push.errors > 0 || report.attachments.errors > 0 || report.auditFailed) {
    return 'partial_failure'
  }
  return 'full_success'
}
