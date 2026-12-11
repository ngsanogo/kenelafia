/**
 * The review of an emergency access (ADR 0009). A break-glass, or a prescription written over a
 * safety barrier, is journalled with a reason and stays pending until someone other than its author
 * decides: justified, or escalated for an inquiry. One decision per journal row, never changed.
 */
import type { AccessAuditEntry } from './facility.js'
import type { ValidationErrorCode } from './problems.js'
import { isUuidV4 } from './validation.js'

export const EMERGENCY_REVIEW_DECISIONS = ['justified', 'escalated'] as const
export type EmergencyReviewDecision = (typeof EMERGENCY_REVIEW_DECISIONS)[number]

export const EMERGENCY_ACCESS_STATUSES = ['pending', 'reviewed'] as const
export type EmergencyAccessStatus = (typeof EMERGENCY_ACCESS_STATUSES)[number]

/** The most rows one read returns. A facility with more pending than this has a larger problem. */
export const EMERGENCY_ACCESS_LIST_MAX = 200

export interface EmergencyAccessReview {
  decision: EmergencyReviewDecision
  /** The person the server proved when the decision was recorded. */
  reviewedBy: string
  reviewedAt: string
}

/** An emergency row of the journal, with its decision once there is one. */
export interface EmergencyAccessEntry extends AccessAuditEntry {
  review: EmergencyAccessReview | null
}

export interface EmergencyAccessResponse {
  /** Every row still waiting for a decision, whatever the status asked. */
  pendingCount: number
  /** Pending: oldest first, the one waiting longest on top. Reviewed: last decided first. */
  entries: EmergencyAccessEntry[]
  serverTime: string
}

export interface EmergencyAccessReasonResponse {
  /** The justification typed by the author; null when the row carries none. */
  reason: string | null
}

export interface EmergencyAccessReviewRequest {
  decision: EmergencyReviewDecision
}

type Validated<T> = { ok: true; value: T } | { ok: false; field: string; code: ValidationErrorCode }

export function validateEmergencyAccessStatus(raw: unknown): Validated<EmergencyAccessStatus> {
  if (raw === undefined || raw === '') return { ok: true, value: 'pending' }
  if ((EMERGENCY_ACCESS_STATUSES as readonly unknown[]).includes(raw)) {
    return { ok: true, value: raw as EmergencyAccessStatus }
  }
  return { ok: false, field: 'status', code: 'validation.unknown_value' }
}

export function validateEmergencyAccessId(raw: string): Validated<string> {
  return isUuidV4(raw)
    ? { ok: true, value: raw }
    : { ok: false, field: 'auditId', code: 'validation.invalid_uuid_v4' }
}

export function validateEmergencyAccessReview(raw: unknown): Validated<EmergencyAccessReviewRequest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, field: 'body', code: 'validation.invalid_type' }
  }
  const { decision } = raw as Record<string, unknown>
  if (!(EMERGENCY_REVIEW_DECISIONS as readonly unknown[]).includes(decision)) {
    return { ok: false, field: 'decision', code: 'validation.unknown_value' }
  }
  return { ok: true, value: { decision: decision as EmergencyReviewDecision } }
}
