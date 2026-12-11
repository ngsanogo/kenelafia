/**
 * A periodic access review: whoever reviews decides, for each account still open, to keep it or to
 * remove its access (a deactivation), and the review is recorded only once every one has its
 * decision (ADR 0002).
 */
import type { ValidationErrorCode } from './problems.js'
import { isUuidV4 } from './validation.js'

export const ACCESS_REVIEW_DECISIONS = ['keep', 'remove'] as const
export type AccessReviewDecision = (typeof ACCESS_REVIEW_DECISIONS)[number]

export interface AccessReviewRequest {
  decisions: { userId: string; decision: AccessReviewDecision }[]
  note?: string
}

/** A facility's accounts fit in this many decisions with room to spare; more is not a review. */
export const ACCESS_REVIEW_MAX_DECISIONS = 2000
const NOTE_MAX = 500

type Validated<T> = { ok: true; value: T } | { ok: false; field: string; code: ValidationErrorCode }

export function validateAccessReviewRequest(raw: unknown): Validated<AccessReviewRequest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, field: 'body', code: 'validation.invalid_type' }
  }
  const { decisions, note } = raw as Record<string, unknown>
  if (!Array.isArray(decisions)) return { ok: false, field: 'decisions', code: 'validation.required' }
  if (decisions.length > ACCESS_REVIEW_MAX_DECISIONS) {
    return { ok: false, field: 'decisions', code: 'validation.max_items' }
  }
  const seen = new Set<string>()
  const value: AccessReviewRequest['decisions'] = []
  for (const [i, entry] of decisions.entries()) {
    const { userId, decision } = (entry ?? {}) as Record<string, unknown>
    if (typeof userId !== 'string' || !isUuidV4(userId)) {
      return { ok: false, field: `decisions[${i}].userId`, code: 'validation.invalid_uuid_v4' }
    }
    if (seen.has(userId))
      return { ok: false, field: `decisions[${i}].userId`, code: 'validation.unknown_value' }
    if (!(ACCESS_REVIEW_DECISIONS as readonly unknown[]).includes(decision)) {
      return { ok: false, field: `decisions[${i}].decision`, code: 'validation.unknown_value' }
    }
    seen.add(userId)
    value.push({ userId, decision: decision as AccessReviewDecision })
  }
  if (note !== undefined && typeof note !== 'string') {
    return { ok: false, field: 'note', code: 'validation.invalid_type' }
  }
  const trimmed = note?.trim()
  if (trimmed && trimmed.length > NOTE_MAX)
    return { ok: false, field: 'note', code: 'validation.max_length' }
  return { ok: true, value: trimmed ? { decisions: value, note: trimmed } : { decisions: value } }
}
