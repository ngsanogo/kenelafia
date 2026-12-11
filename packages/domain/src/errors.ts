/** Typed domain errors (never a bare `throw new Error(string)` in the repository). */

import type { MotherLinkRefusalReason } from './motherLink'

/** Optimistic write rejected: expected base version no longer matches (stale edit). */
export class StaleWriteError extends Error {
  readonly code = 'STALE_WRITE'
  constructor(
    readonly entityId: string,
    readonly expectedVersion: number,
    readonly actualVersion: number,
  ) {
    super(
      `Stale write on ${entityId}: expected version ${expectedVersion}, current version ${actualVersion}.`,
    )
    this.name = 'StaleWriteError'
  }
}

/** Entity not found for a mutation (update/delete of a non-existent id). */
export class EntityNotFoundError extends Error {
  readonly code = 'NOT_FOUND'
  constructor(
    readonly kind: string,
    readonly entityId: string,
  ) {
    super(`${kind} not found: ${entityId}.`)
    this.name = 'EntityNotFoundError'
  }
}

/**
 * Durability invariant violated: post-write read-back (within the same transaction) does not find the
 * expected state. Should never occur; ABORTS the transaction (full rollback) rather than allowing a
 * half-written state through.
 */
export class DurabilityAssertionError extends Error {
  readonly code = 'DURABILITY_ASSERTION'
  constructor(message: string) {
    super(`Durability invariant violated: ${message}`)
    this.name = 'DurabilityAssertionError'
  }
}

/**
 * Read of a SEALED record (encrypted at rest) when no DEK is available (session not
 * unlocked, or vault missing after sealing). We FAIL loudly rather than returning partial cleartext or
 * raw ciphertext: health data unreadable without a key must stay unreadable.
 */
export class SealedRecordLockedError extends Error {
  readonly code = 'SEALED_RECORD_LOCKED'
  constructor(
    readonly kind: string,
    readonly entityId: string,
  ) {
    super(`Record ${kind} ${entityId} is sealed: session key missing (unlock required).`)
    this.name = 'SealedRecordLockedError'
  }
}

/**
 * Write refused because this repository seals at rest but no session DEK is available.
 * Fail-closed: we never silently write clinical plaintext when sealing is configured.
 * Explicit bench paths opt in via `RepositoryOptions.allowCleartextWrites`.
 */
export class SealingRequiredError extends Error {
  readonly code = 'SEALING_REQUIRED'
  constructor(readonly kind: string) {
    super(`Cannot write ${kind}: sealing is required but no session DEK is available (unlock first).`)
    this.name = 'SealingRequiredError'
  }
}

/**
 * Invalid billing operation: non-integer / negative amount, invoice with no line, voiding an already
 * settled invoice, reversing an already reversed payment, etc. `reason` is a stable code (for the
 * UI); the message remains human-readable.
 */
export class BillingError extends Error {
  readonly code = 'BILLING_INVALID'
  constructor(
    readonly reason:
      | 'empty-invoice'
      | 'invalid-amount'
      | 'invalid-line'
      | 'invoice-void'
      | 'invoice-has-payments'
      | 'payment-not-found'
      | 'already-reversed'
      | 'not-reversible'
      | 'already-paid'
      | 'missing-reference'
      | 'already-closed'
      | 'closing-variance-unjustified'
      | 'missing-reversal-reason'
      | 'overpayment'
      | 'invalid-count',
    message: string,
  ) {
    super(message)
    this.name = 'BillingError'
  }
}

/**
 * DERIVED value written without its recipe (`derivedFrom`).
 *
 * Fails the write rather than letting an algorithm output pass as clinician entry: data whose rule can
 * no longer be named is indefensible in research.
 */
export class UnstampedDerivationError extends Error {
  readonly code = 'UNSTAMPED_DERIVATION'
  constructor(readonly conceptCode: string) {
    super(
      `Derived value "${conceptCode}" written without provenance: a computed value must name the rule that produced it.`,
    )
    this.name = 'UnstampedDerivationError'
  }
}

/**
 * Clinical concept absent from the content registry.
 *
 * The registry is the SSOT of what an Observation MEANS. Refusing is the rule applied to
 * meaning rather than to access: a concept that cannot be resolved must not be turned into a
 * plausible-looking one, indistinguishable downstream from a concept genuinely defined without
 * an external code.
 */
export class UnknownConceptError extends Error {
  readonly code = 'UNKNOWN_CONCEPT'
  constructor(readonly conceptCode: string) {
    super(
      `Unknown clinical concept: "${conceptCode}". It is absent from the content registry, so its meaning cannot be established.`,
    )
    this.name = 'UnknownConceptError'
  }
}

/** Fault injected by the crash-test bench (never in production). */
export class InjectedFaultError extends Error {
  readonly code = 'INJECTED_FAULT'
  constructor(readonly phase: string) {
    super(`Injected fault (crash test) in phase "${phase}".`)
    this.name = 'InjectedFaultError'
  }
}

/**
 * Patient record merge rejected (identity). `reason` is a stable UI/test code;
 * the French message is for the caregiver screen.
 */
export class PatientMergeError extends Error {
  readonly code = 'PATIENT_MERGE'
  constructor(
    readonly reason:
      | 'self'
      | 'primary-not-found'
      | 'secondary-not-found'
      | 'secondary-already-merged'
      | 'secondary-deleted'
      | 'cycle',
    message: string,
  ) {
    super(message)
    this.name = 'PatientMergeError'
  }
}

/**
 * Mother ↔ child link refused (identity / PMI). `reason` is a stable UI/test code mapped through
 * i18n; the English message is for logs and tests only — never show it raw in the UI.
 */
export class MotherLinkError extends Error {
  readonly code = 'MOTHER_LINK'
  constructor(
    readonly reason: MotherLinkRefusalReason,
    message: string,
  ) {
    super(message)
    this.name = 'MotherLinkError'
  }
}

/**
 * Production boot refused because the embedded clinical pack is not clinician-approved. Distinct
 * from storage failures — Fatal must not show "local storage".
 */
export class ContentPackUnapprovedError extends Error {
  readonly code = 'CONTENT_PACK_UNAPPROVED'
  constructor(readonly state: string) {
    super(`Clinical content pack is not approved (state=${state}). Refuse production boot (issue #53).`)
    this.name = 'ContentPackUnapprovedError'
  }
}

/**
 * Production boot refused because the pack was signed by a development trust anchor. Status
 * approval alone must not disarm this — a clinician-approved pack signed by `dev-2026` is still a
 * DEV-rooted image.
 */
export class ContentPackDevAnchorError extends Error {
  readonly code = 'CONTENT_PACK_DEV_ANCHOR'
  constructor(readonly anchorLabel: string) {
    super(
      `Clinical content pack is signed by development trust anchor "${anchorLabel}". Refuse production boot (issue #24).`,
    )
    this.name = 'ContentPackDevAnchorError'
  }
}
