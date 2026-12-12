/** Property checks on duplicate scoring over generated identities. */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { MATCH_EXACT, MATCH_LIKELY, scoreMatch, type MatchInput } from './patientMatch'

const name = fc
  .array(fc.constantFrom('ba', 'diallo', 'traore', 'awa', 'moussa', 'keita', 'coulibaly', 'fanta'), {
    minLength: 1,
    maxLength: 3,
  })
  .map((tokens) => tokens.join(' '))

const identity: fc.Arbitrary<MatchInput> = fc.record({
  familyNormalized: name,
  givenNormalized: name,
  birthDate: fc.option(
    fc.constantFrom('1950-05-02', '1990-05-02', '1990-07-01', '1991-07-01', '2020-11-20'),
    { nil: undefined },
  ),
  birthDatePrecision: fc.constantFrom('day', 'month', 'year', 'estimated-age'),
  gender: fc.constantFrom('male', 'female', 'other', 'unknown'),
  phoneDigits: fc.option(fc.constantFrom('00112233', '00445566', '00998877'), { nil: undefined }),
})

describe('scoreMatch — properties', () => {
  it('scores a pair the same whichever record is compared first', () => {
    fc.assert(
      fc.property(identity, identity, (a, b) => {
        expect(scoreMatch(a, b)).toEqual(scoreMatch(b, a))
      }),
    )
  })

  it('gives a whole score between 0 and 100', () => {
    fc.assert(
      fc.property(identity, identity, (a, b) => {
        const { score } = scoreMatch(a, b)
        expect(Number.isInteger(score) && score >= 0 && score <= 100).toBe(true)
      }),
    )
  })

  it('names the level its score earns: exact from 85, likely from 60, none below', () => {
    fc.assert(
      fc.property(identity, identity, (a, b) => {
        const { score, level } = scoreMatch(a, b)
        const earned = score >= MATCH_EXACT ? 'exact' : score >= MATCH_LIKELY ? 'likely' : null
        expect(level).toBe(earned)
      }),
      { numRuns: 2000 },
    )
  })

  it('never lowers the score when both records share the phone number', () => {
    fc.assert(
      fc.property(identity, identity, (a, b) => {
        const shared = { phoneDigits: '00112233' }
        const apart = scoreMatch({ ...a, phoneDigits: undefined }, { ...b, phoneDigits: undefined })
        expect(scoreMatch({ ...a, ...shared }, { ...b, ...shared }).score).toBeGreaterThanOrEqual(
          apart.score,
        )
      }),
    )
  })
})
