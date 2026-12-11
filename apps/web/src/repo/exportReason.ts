/**
 * Shared justification gate for every sensitive export that leaves the workstation.
 *
 * The UI collects the reason, but the service layer re-checks it fail-closed: an empty reason
 * would turn a traced export into an unaccountable one.
 */

export const EXPORT_REASON_MAX_LEN = 500

export class ExportReasonRequiredError extends Error {
  readonly code = 'EXPORT_REASON_REQUIRED'
  constructor() {
    super('Export denied: a justification is mandatory (sensitive data leaving the facility).')
    this.name = 'ExportReasonRequiredError'
  }
}

export class ExportReasonTooLongError extends Error {
  readonly code = 'EXPORT_REASON_TOO_LONG'
  constructor(readonly max: number = EXPORT_REASON_MAX_LEN) {
    super(`Export denied: justification exceeds ${max} characters.`)
    this.name = 'ExportReasonTooLongError'
  }
}

/** Trim + non-empty + length-capped. Throws rather than silently exporting. */
export function requireExportReason(reason: string): string {
  const trimmed = reason.trim()
  if (!trimmed) throw new ExportReasonRequiredError()
  if (trimmed.length > EXPORT_REASON_MAX_LEN) throw new ExportReasonTooLongError()
  return trimmed
}
