import { S } from '@/i18n'
import { logFailure } from '@/telemetry/consoleSafe'

/**
 * Turns a thrown error into a string a caregiver can actually read.
 *
 * Never render `err.message` straight into the UI: it bypasses `packages/i18n` (the throw site's
 * language, not the UI locale), it can leak internals (ids, version numbers) to whoever stands at
 * the workstation, and it is not a stable contract — rewording it for clarity would silently change
 * what the screen shows with no test noticing. The mapping instead goes through the error's stable
 * `code`; the raw error still reaches the console for debugging, never the screen.
 */

/** Errors this project throws deliberately, carrying a stable `code` discriminant. */
interface CodedError {
  code: string
}

function codeOf(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null
  const code = (err as Partial<CodedError>).code
  return typeof code === 'string' ? code : null
}

/**
 * Known codes → localized sentence. Deliberately NOT exhaustive over every thrown error: an
 * unmapped code is a generic message, never a crash and never a raw internal string. Add a case
 * here when a screen genuinely needs to tell the user something actionable about that failure.
 */
function localize(code: string): string | null {
  switch (code) {
    case 'STALE_WRITE':
      return S.errors.staleWrite
    case 'NOT_FOUND':
      return S.errors.notFound
    case 'REPORT_NO_RECIPIENT':
      return S.reports.letters.recipientMissing
    case 'SEALED_RECORD_LOCKED':
      return S.errors.sealedRecordLocked
    case 'BILLING_INVALID':
      return S.errors.billingInvalid
    case 'PATIENT_MERGE':
      return S.errors.patientMerge
    case 'INSUFFICIENT_STOCK':
      return S.errors.insufficientStock
    case 'EXPIRED_STOCK':
      return S.errors.expiredStock
    case 'FORBIDDEN':
      return S.errors.forbidden
    case 'PRACTITIONER_UNAVAILABLE':
      return S.errors.practitionerUnavailable
    case 'APPOINTMENT_NOT_RESCHEDULABLE':
      return S.errors.appointmentNotReschedulable
    case 'APPOINTMENT_NO_SHOW_REFUSED':
      return S.errors.appointmentNoShowRefused
    case 'DB_OPEN_TIMEOUT':
      return S.errors.dbOpenTimeout
    case 'CONTENT_PACK_UNAPPROVED':
      return S.errors.contentPackUnapproved
    case 'CONTENT_PACK_DEV_ANCHOR':
      return S.errors.contentPackDevAnchor
    case 'INVALID_CERTIFICATE_FIELDS':
      return S.certificates.invalidFields
    case 'CERTIFICATE_NOT_DRAFT':
      return S.certificates.alreadyIssued
    case 'ENCOUNTER_CLOSED':
      return S.encounter.closedElsewhere
    case 'IMAGING_REPORT_NOT_SIGNED':
      return S.imaging.toRead.notSigned
    default:
      return null
  }
}

/**
 * The single entry point screens should use in a `catch`.
 *
 * `fallback` lets a screen keep the context-specific sentence it already had ("synchronisation
 * failed", "merge failed") instead of the generic one — that wording is better than the generic
 * line, and dropping it while removing raw messages would have been a downgrade wearing the
 * costume of a fix.
 *
 * Never returns an empty string: a blank error banner reads as "nothing went wrong", which is the
 * failure mode this whole helper exists to prevent.
 */
export function userFacingError(err: unknown, fallback: string = S.errors.generic): string {
  const code = codeOf(err)
  const known = code ? localize(code) : null
  if (known) return known
  // Not user-facing, but not lost either: development gets the real thing, production gets scope
  // plus the bucketed exception name. Shared workstations must not dump stacks that may quote
  // identifiers — `logFailure` is where that line is drawn.
  logFailure('errorMessage.unhandled', err)
  return fallback
}
