import type { AccessEvent } from '@/repo/accessLog'

/**
 * Print is an exfiltration channel: audit before opening the browser dialog. Module-level sink
 * (not props on every print shell) so presentational views stay free of session/DB; registered
 * with the session and torn down with it. No sink → print still works, records nothing.
 */

/** Closed vocabulary: the journal says what was printed, in words that quote no patient data. */
export type PrintKind = 'booklet' | 'register' | 'document' | 'receipt'

/** The record a print is about, by id alone: the journal names no patient (`accessLogPatients.ts`). */
export interface PrintTarget {
  patientId?: string
}

/** The journal entry of a print: what was printed and, when it is about one, whose record. */
export function printAccessEvent(
  kind: PrintKind,
  target?: PrintTarget,
): Pick<AccessEvent, 'action' | 'targetType' | 'targetId'> {
  return { action: 'print', targetType: kind, targetId: target?.patientId }
}

type PrintSink = (kind: PrintKind, target?: PrintTarget) => void

let sink: PrintSink | null = null

export function setPrintAuditSink(next: PrintSink | null): void {
  sink = next
}

/**
 * Audit first, then `window.print()`. The dialog blocks the main thread and the tab can close from
 * it — an audit written afterwards may never run.
 */
export function printAndAudit(kind: PrintKind, target?: PrintTarget): void {
  sink?.(kind, target)
  window.print()
}
