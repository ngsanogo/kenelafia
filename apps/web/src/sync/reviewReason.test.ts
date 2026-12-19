import { describe, expect, it } from 'vitest'
import {
  isRetryableReviewReason,
  REVIEW_REASON_LITERALS,
  type ReviewReason,
} from '@kenelafia/api-contract'
import { fr } from '@kenelafia/i18n/fr'
import { BUNDLES } from '@kenelafia/i18n'
import { S } from '@/i18n'

/**
 * Leaf i18n cannot import the API contract; `REVIEW_REASON_LITERALS` keeps this suite exhaustive
 * at compile time so every reason has plain French (and every registered bundle).
 */
const ALL_REASONS: ReviewReason[] = [
  ...(Object.keys(REVIEW_REASON_LITERALS) as ReviewReason[]),
  // A sample of the one template member, which cannot be enumerated.
  'unknown_op:merge',
]

describe('review reasons — contract ↔ i18n', () => {
  it.each(ALL_REASONS)('explains %s in plain French, without leaking the code', (reason) => {
    const text = fr.sync.reviewReason(reason)
    expect(text).not.toContain(reason)
    expect(text).not.toMatch(/^Refus du serveur \(code /) // the untranslated fallback
    expect(text.length).toBeGreaterThan(20)
  })

  /** Every registered locale, not only French — raw codes must not leak in any bundle. */
  const bundleCases = Object.entries(BUNDLES).flatMap(([locale, bundle]) =>
    ALL_REASONS.map((reason) => ({ locale, bundle, reason })),
  )
  it.each(bundleCases)('explains $reason in $locale without leaking the code', ({ bundle, reason }) => {
    const text = bundle.sync.reviewReason(reason)
    expect(text).not.toContain(reason)
    expect(text.length).toBeGreaterThan(20)
  })

  it('falls back visibly rather than crashing on an unknown code', () => {
    expect(fr.sync.reviewReason('brand_new_reason')).toBe(
      'Refus du serveur (code brand_new_reason). Signalez-le au support technique.',
    )
  })

  it('resolves through the active bundle too', () => {
    expect(S.sync.reviewReason('clinical_inplace_update')).not.toContain('clinical_inplace_update')
  })
})

describe('isRetryableReviewReason', () => {
  // Ordering races: the change is valid, it just arrived early.
  it.each(['update_without_base', 'unknown_author'])('%s is retryable', (reason) => {
    expect(isRetryableReviewReason(reason)).toBe(true)
  })

  // Deterministic verdicts: `applyChange` would refuse them identically, forever.
  it.each(['invalid_author', 'unknown_op:merge'])('%s is terminal', (reason) => {
    expect(isRetryableReviewReason(reason)).toBe(false)
  })

  // Clinical safety: retry must never become a way around the append-only rule.
  it('clinical_inplace_update is NEVER retryable', () => {
    expect(isRetryableReviewReason('clinical_inplace_update')).toBe(false)
  })

  // Closed allow-list: an unrecognised reason must not default to retryable.
  it('treats an unknown reason as terminal', () => {
    expect(isRetryableReviewReason('some_future_reason')).toBe(false)
  })
})
