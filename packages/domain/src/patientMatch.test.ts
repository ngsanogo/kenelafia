import { describe, expect, it } from 'vitest'
import { scoreMatch, MATCH_EXACT, MATCH_LIKELY, type MatchInput } from './patientMatch'
import { nationalPhone, normalizeName } from '@kenelafia/core/phonetics'

/** Builds a match input from raw fields, the way the repository does. */
function person(family: string, given: string, over: Partial<MatchInput> = {}): MatchInput {
  return { familyNormalized: normalizeName(family), givenNormalized: normalizeName(given), ...over }
}
const bornIn = (year: number): Partial<MatchInput> => ({
  birthDate: `${year}-07-01`,
  birthDatePrecision: 'year',
})
const bornOn = (birthDate: string): Partial<MatchInput> => ({ birthDate, birthDatePrecision: 'day' })
const aged = (year: number): Partial<MatchInput> => ({
  birthDate: `${year}-03-11`,
  birthDatePrecision: 'estimated-age',
})
// A number nobody holds: none of Mali's plan begins with 0. One zero, not two: typed bare, 00
// would read as the access prefix.
const phone = (typed: string): Partial<MatchInput> => ({ phoneDigits: nationalPhone(typed) })

describe('scoreMatch — two people are not one', () => {
  it.each([
    ['twins, born the same day', person('Traoré', 'Adama', bornOn('2024-02-03')), 'Awa'],
    ['two women of one year', person('Traoré', 'Aminata', bornIn(1990)), 'Awa'],
    ['two men of one year', person('Traoré', 'Moussa', bornIn(1990)), 'Modibo'],
    ['nothing but a surname', person('Traoré', 'Fousseyni'), 'Lassana'],
  ])('%s, who share a common surname', (_case, one, given) => {
    const other = { ...one, givenNormalized: normalizeName(given) }

    expect(scoreMatch(one, other).level).toBeNull()
    expect(scoreMatch(one, other).reasons).toContain('differentGiven')
  })

  it('newborn twins who have a number for a name', () => {
    const born = bornOn('2026-02-03')
    const twin = (n: number) => person('Traoré', `Jumeau ${n}`, { ...born, given: [`Jumeau ${n}`] })

    expect(scoreMatch(twin(1), twin(2)).level).toBeNull()
    expect(scoreMatch(twin(1), twin(2)).reasons).toContain('differentGiven')
    expect(scoreMatch(twin(1), twin(1)).level).toBe('exact')
    // One form without the number says nothing against.
    expect(scoreMatch(twin(1), person('Traoré', 'Jumeau', born)).level).toBe('exact')
  })

  it('one given name and two surnames', () => {
    const r = scoreMatch(
      person('Diarra', 'Moussa', bornIn(1990)),
      person('Diallo', 'Moussa', bornIn(1990)),
    )
    expect(r.level).toBeNull()
  })

  it('namesakes born years apart', () => {
    const r = scoreMatch(
      person('Konaté', 'Fatoumata', bornIn(1985)),
      person('Konaté', 'Fatoumata', bornIn(1962)),
    )
    expect(r.level).toBeNull()
    expect(r.reasons).toContain('differentBirthYear')
  })

  it('distinct names', () => {
    const r = scoreMatch(person('Traoré', 'Awa', bornIn(1994)), person('Ndiaye', 'Ousmane'))
    expect(r.score).toBeLessThan(MATCH_LIKELY)
  })
})

describe('scoreMatch — one person written twice', () => {
  it.each([
    ['without the accent', person('Traoré', 'Awa'), person('Traore', 'Awa')],
    ['given names in another order', person('Traoré', 'Awa Fati'), person('Traoré', 'Fati Awa')],
    ['surnames in another order', person('Ba Diallo', 'Aminata'), person('Diallo Ba', 'Aminata')],
    ['surname and given name swapped', person('Traoré', 'Awa'), person('Awa', 'Traoré')],
  ])('%s: a very strong match once the birth year agrees, to check without it', (_case, a, b) => {
    expect(scoreMatch(a, b).level).toBe('likely')

    const corroborated = scoreMatch({ ...a, ...bornIn(1994) }, { ...b, ...bornIn(1994) })
    expect(corroborated.score).toBeGreaterThanOrEqual(MATCH_EXACT)
    expect(corroborated.level).toBe('exact')
  })

  it.each([
    ['a letter off', person('Coulibaly', 'Moussa'), person('Coulibali', 'Moussa')],
    ['another initial', person('Coulibaly', 'Moussa'), person('Koulibaly', 'Moussa')],
    ['another form of the given name', person('Traoré', 'Mamadou'), person('Traoré', 'Mahamadou')],
    ['a second given name left out', person('Traoré', 'Awa Fati'), person('Traoré', 'Awa')],
    ['a particle left out', person('Ba Diallo', 'Aminata'), person('Diallo', 'Aminata')],
  ])('%s: to check', (_case, a, b) => {
    expect(scoreMatch({ ...a, ...bornIn(1988) }, { ...b, ...bornIn(1988) }).level).toBe('likely')
  })

  it('another given name is still shown when the day of birth and the phone agree', () => {
    const shared = { ...bornOn('1990-05-02'), ...phone('06 11 22 33') }
    const r = scoreMatch(person('Keïta', 'Fanta', shared), person('Keïta', 'Djénéba', shared))

    expect(r.level).toBe('likely')
    expect(r.reasons).toEqual(['identicalFamily', 'differentGiven', 'samePhone', 'sameBirthDate'])
  })
})

describe('scoreMatch — what corroborates or rules out a duplicate', () => {
  const awa = (over: Partial<MatchInput> = {}) => person('Traoré', 'Awa', over)
  const base = scoreMatch(awa(), awa())

  it.each([
    {
      case: 'the same day',
      a: bornOn('1990-05-02'),
      b: bornOn('1990-05-02'),
      delta: 15,
      reason: 'sameBirthDate',
    },
    {
      case: 'the same year',
      a: bornIn(1990),
      b: bornOn('1990-05-02'),
      delta: 8,
      reason: 'sameBirthYear',
    },
    {
      case: 'two days of one year',
      a: bornOn('1990-05-02'),
      b: bornOn('1990-11-20'),
      delta: 0,
      reason: 'sameBirthYear',
    },
    { case: 'two years apart', a: bornIn(1990), b: bornIn(1992), delta: 0, reason: null },
    {
      case: 'three years apart',
      a: bornIn(1990),
      b: bornIn(1993),
      delta: -25,
      reason: 'differentBirthYear',
    },
    { case: 'an estimated age, five years off', a: aged(1990), b: bornIn(1995), delta: 0, reason: null },
    {
      case: 'an estimated age, six years off',
      a: aged(1990),
      b: bornIn(1996),
      delta: -25,
      reason: 'differentBirthYear',
    },
  ])('$case moves the score by $delta', ({ a, b, delta, reason }) => {
    const scored = scoreMatch(awa(a), awa(b))

    expect(scored.score - base.score).toBe(delta)
    expect(scored.reasons.slice(base.reasons.length)).toEqual(reason ? [reason] : [])
  })

  it('a birth date known on one side only changes nothing', () => {
    expect(scoreMatch(awa(bornIn(1990)), awa())).toEqual(base)
    expect(scoreMatch(awa(), awa(bornIn(1990)))).toEqual(base)
  })

  it('the same phone number adds 10 points and says so', () => {
    const scored = scoreMatch(awa(phone('+223 07 11 22 33')), awa(phone('07 11 22 33')))

    expect(scored.score - base.score).toBe(10)
    expect(scored.reasons).toContain('samePhone')
  })

  it.each([
    { left: phone('+223 00 11 22 33'), right: phone('+223 00 44 55 66') },
    { left: phone('+223 00 11 22 33'), right: {} },
    { left: {}, right: phone('+223 00 11 22 33') },
  ])('a different or missing phone number changes nothing', ({ left, right }) => {
    expect(scoreMatch(awa(left), awa(right))).toEqual(base)
  })

  it('the other sex speaks against, an unknown one does not', () => {
    const scored = scoreMatch(awa({ gender: 'female' }), awa({ gender: 'male' }))

    expect(scored.score - base.score).toBe(-25)
    expect(scored.reasons).toContain('differentSex')
    expect(scoreMatch(awa({ gender: 'female' }), awa({ gender: 'unknown' }))).toEqual(base)
  })

  it('stays between 0 and 100', () => {
    const all = { ...bornOn('1990-05-02'), ...phone('+223 00 11 22 33') }
    expect(scoreMatch(awa(all), awa(all)).score).toBe(100)
    expect(
      scoreMatch(person('Zz', 'Qq', bornIn(1950)), person('Abdoulaye', 'Fatoumata', bornIn(2010))).score,
    ).toBe(0)
  })
})

describe('scoreMatch — the reasons shown to the person who decides', () => {
  it.each([
    { a: ['Traoré', 'Awa'], b: ['Traore', 'Awa'], reasons: ['identicalFamily', 'identicalGiven'] },
    {
      a: ['Ba Diallo', 'Awa'],
      b: ['Diallo Ba', 'Awa'],
      reasons: ['identicalFamilyReordered', 'identicalGiven'],
    },
    {
      a: ['Traoré', 'Awa Fatoumata'],
      b: ['Traoré', 'Fatoumata Awa'],
      reasons: ['identicalFamily', 'identicalGivenReordered'],
    },
    {
      a: ['Coulibaly', 'Moussa'],
      b: ['Coulibali', 'Moussa'],
      reasons: ['similarFamily', 'identicalGiven'],
    },
    { a: ['Traoré', 'Moussa'], b: ['Traoré', 'Moussah'], reasons: ['identicalFamily', 'similarGiven'] },
    { a: ['Traoré', 'Awa'], b: ['Awa', 'Traoré'], reasons: ['swappedNames'] },
    { a: ['Keita', 'Awa'], b: ['Konaté', 'Bintou'], reasons: ['differentGiven'] },
  ])('$a against $b gives $reasons', ({ a, b, reasons }) => {
    expect(scoreMatch(person(a[0], a[1]), person(b[0], b[1])).reasons).toEqual(reasons)
  })
})
