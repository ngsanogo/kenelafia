import { describe, expect, it } from 'vitest'
import { entitlementReviewOverdue } from './entitlementReview'

describe('entitlementReview', () => {
  it('is overdue when never reviewed or past cadence', () => {
    expect(entitlementReviewOverdue(null)).toBe(true)
    expect(
      entitlementReviewOverdue('2024-01-01T00:00:00.000Z', new Date('2026-10-10T00:00:00.000Z')),
    ).toBe(true)
    expect(
      entitlementReviewOverdue('2026-09-01T00:00:00.000Z', new Date('2026-10-10T00:00:00.000Z')),
    ).toBe(false)
  })
})
