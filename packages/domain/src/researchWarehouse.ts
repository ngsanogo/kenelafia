/**
 * Research-warehouse governance rules.
 *
 * Inspired by the CNIL health-data warehouse référentiel (réutilisation), but **jurisdiction-
 * neutral product engineering** — not a claim of CNIL filing or French market readiness.
 * Care (the EHR) stays a separate processing; the identified warehouse feed is another; only the
 * pseudonymised research path is governed here.
 *
 * See `docs/compliance/dpia.md` § 5.
 */

/**
 * Secondary uses that a research export must NEVER serve. Operators acknowledge this before every
 * export that leaves the facility (cohort CSV/FHIR or OMOP ZIP).
 */
export const RESEARCH_FORBIDDEN_USES = [
  'promotion-of-health-products-to-professionals-or-facilities',
  'insurance-exclusion-or-premium-adjustment',
] as const

/**
 * Bounded re-identification purposes (CNIL référentiel §5.5). Free-text alone is not
 * enough: the purpose code is what the audit and the DPO can classify.
 */
export const REIDENTIFY_PURPOSES = [
  /** Offer participation in a study, or inform about reuse projects. */
  'study-contact',
  /** Genetic finding that may justify prevention or care for the person or family. */
  'genetic-finding',
  /** Incidental finding that may change therapy or follow-up. */
  'incidental-finding',
  /** Warn of a health risk the person is exposed to. */
  'health-risk-warning',
  /** Fulfil a data-subject right (access, erasure, …) that needs the clear identity. */
  'data-subject-right',
  /** Medical emergency requiring identity behind a research pseudonym. */
  'medical-emergency',
] as const

export type ReidentifyPurpose = (typeof REIDENTIFY_PURPOSES)[number]

/**
 * Ceiling for how long a facility may keep **pseudonymised research extracts / warehouse copies**
 * derived from care, measured from collection into care or prior research. Counsel may shorten;
 * lengthening needs a new legal basis. Care-record retention remains a separate `TODO (legal)`.
 */
export const RESEARCH_WAREHOUSE_RETENTION_YEARS_MAX = 20

/** Minimum length of a protocol / ethics-opinion reference before an export may run. */
export const PROTOCOL_REF_MIN_LENGTH = 3

export class ProtocolRefRequiredError extends Error {
  readonly code = 'PROTOCOL_REF_REQUIRED'
  constructor() {
    super(
      'Research export refused: a protocol or ethics-opinion reference is mandatory (warehouse governance).',
    )
    this.name = 'ProtocolRefRequiredError'
  }
}

export class ForbiddenUsesAckRequiredError extends Error {
  readonly code = 'FORBIDDEN_USES_ACK_REQUIRED'
  constructor() {
    super(
      'Research export refused: the operator must acknowledge the forbidden secondary uses before export.',
    )
    this.name = 'ForbiddenUsesAckRequiredError'
  }
}

export class ReidentifyPurposeRequiredError extends Error {
  readonly code = 'REIDENTIFY_PURPOSE_REQUIRED'
  constructor() {
    super('Re-identification refused: purpose must be one of the bounded warehouse purposes (SEC-REI).')
    this.name = 'ReidentifyPurposeRequiredError'
  }
}

export interface ResearchExportGovernance {
  /** Protocol id, MR declaration id, or ethics-committee opinion reference. */
  protocolRef: string
  /** Must be literally `true` — a truthy string is not accepted. */
  forbiddenUsesAcknowledged: boolean
}

/** Normalise and validate the protocol reference. */
export function normalizeProtocolRef(raw: string | undefined | null): string {
  return (raw ?? '').trim()
}

export function assertProtocolRef(raw: string | undefined | null): string {
  const ref = normalizeProtocolRef(raw)
  if (ref.length < PROTOCOL_REF_MIN_LENGTH) throw new ProtocolRefRequiredError()
  return ref
}

export function assertForbiddenUsesAcknowledged(ack: boolean | undefined): void {
  if (ack !== true) throw new ForbiddenUsesAckRequiredError()
}

/** Validate export governance in one place — used by cohort and OMOP export paths. */
export function assertResearchExportGovernance(gov: ResearchExportGovernance): string {
  assertForbiddenUsesAcknowledged(gov.forbiddenUsesAcknowledged)
  return assertProtocolRef(gov.protocolRef)
}

export function isReidentifyPurpose(value: string | undefined | null): value is ReidentifyPurpose {
  return value != null && (REIDENTIFY_PURPOSES as readonly string[]).includes(value)
}

export function assertReidentifyPurpose(value: string | undefined | null): ReidentifyPurpose {
  if (!isReidentifyPurpose(value)) throw new ReidentifyPurposeRequiredError()
  return value
}

/**
 * Build the access-log `reason` string for a research export. Stable, parseable, never nominative.
 * Shape: `protocol=<ref>;study=<id|—>;forbiddenUsesAck=1`
 */
export function researchExportAuditReason(protocolRef: string, studyId?: string): string {
  const study = studyId?.trim() ? studyId.trim() : '—'
  return `protocol=${protocolRef};study=${study};forbiddenUsesAck=1`
}

/**
 * Build the access-log `reason` for a re-identification. Shape: `purpose=<code>;note=<free text>`.
 */
export function reidentifyAuditReason(purpose: ReidentifyPurpose, note: string): string {
  return `purpose=${purpose};note=${note.trim()}`
}

/** True when an ISO timestamp is older than the research-warehouse retention ceiling. */
export function isPastResearchWarehouseRetention(
  collectedAtIso: string,
  now: Date = new Date(),
  maxYears: number = RESEARCH_WAREHOUSE_RETENTION_YEARS_MAX,
): boolean {
  const collected = Date.parse(collectedAtIso)
  if (!Number.isFinite(collected)) return false
  const limit = new Date(collected)
  limit.setUTCFullYear(limit.getUTCFullYear() + maxYears)
  return now.getTime() >= limit.getTime()
}
