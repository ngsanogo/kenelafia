/**
 * Annual (or ad-hoc) access review.
 *
 * The reviewer decides, for each open account, to keep it or to remove its access; the review is
 * dated, attributed, and recorded only whole (ADR 0002). A departure still calls for an immediate
 * deactivation; this module only says when the next review is due.
 */

/** Suggested review cadence (days). Product default — counsel may shorten. */
export const ENTITLEMENT_REVIEW_CADENCE_DAYS = 365

/** True when the last attestation is older than the cadence (or never done). */
export function entitlementReviewOverdue(
  lastReviewedAt: string | null | undefined,
  now: Date = new Date(),
  cadenceDays: number = ENTITLEMENT_REVIEW_CADENCE_DAYS,
): boolean {
  if (!lastReviewedAt) return true
  const t = Date.parse(lastReviewedAt)
  if (!Number.isFinite(t)) return true
  const due = t + cadenceDays * 24 * 60 * 60 * 1000
  return now.getTime() >= due
}
