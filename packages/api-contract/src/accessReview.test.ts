import { describe, expect, it } from 'vitest'
import { validateAccessReviewRequest } from './accessReview.js'

const A = '00000000-0000-4000-8000-0000000000a1'
const B = '00000000-0000-4000-8000-0000000000b2'

describe('validateAccessReviewRequest', () => {
  it('takes a decision per account and a trimmed note', () => {
    expect(
      validateAccessReviewRequest({
        decisions: [
          { userId: A, decision: 'keep' },
          { userId: B, decision: 'remove' },
        ],
        note: '  annuelle  ',
      }),
    ).toEqual({
      ok: true,
      value: {
        decisions: [
          { userId: A, decision: 'keep' },
          { userId: B, decision: 'remove' },
        ],
        note: 'annuelle',
      },
    })
  })

  it('refuses no list, a stranger decision, an id given twice, a bad id', () => {
    expect(validateAccessReviewRequest({})).toMatchObject({ ok: false, field: 'decisions' })
    expect(validateAccessReviewRequest({ decisions: [{ userId: A, decision: 'maybe' }] })).toMatchObject(
      {
        ok: false,
        field: 'decisions[0].decision',
      },
    )
    expect(
      validateAccessReviewRequest({
        decisions: [
          { userId: A, decision: 'keep' },
          { userId: A, decision: 'remove' },
        ],
      }),
    ).toMatchObject({ ok: false, field: 'decisions[1].userId' })
    expect(
      validateAccessReviewRequest({ decisions: [{ userId: 'u1', decision: 'keep' }] }),
    ).toMatchObject({
      ok: false,
      code: 'validation.invalid_uuid_v4',
    })
  })
})
