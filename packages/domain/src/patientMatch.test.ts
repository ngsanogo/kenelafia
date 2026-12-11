import { describe, expect, it } from 'vitest'
import { scoreMatch, MATCH_EXACT, MATCH_LIKELY, type MatchInput } from './patientMatch'
import { nationalPhone, normalizeName } from '@kenelafia/core/phonetics'

/** Builds a match input from raw fields, the way the repository does. */
function person(family: string, given: string, birthYear?: number, phone?: string): MatchInput {
  return {
    familyNormalized: normalizeName(family),
    givenNormalized: normalizeName(given),
    birthYear,
    phoneDigits: phone ? nationalPhone(phone) : undefined,
  }
}

describe('scoreMatch — matching compound / particle names', () => {
  it('accents ignored: Traoré ≡ Traore (certain duplicate)', () => {
    const r = scoreMatch(person('Traoré', 'Awa', 1994), person('Traore', 'Awa', 1994))
    expect(r.score).toBeGreaterThanOrEqual(MATCH_EXACT)
    expect(r.level).toBe('exact')
    expect(r.reasons).toContain('identicalFamily')
    expect(r.reasons).toContain('sameBirthYear')
  })

  it('near typo: Coulibaly ≈ Coulibali (to be checked)', () => {
    const r = scoreMatch(person('Coulibaly', 'Moussa', 1988), person('Coulibali', 'Moussa', 1988))
    expect(r.level).toBe('exact')
  })

  it('the same phone number strengthens the score', () => {
    // A number nobody holds: none of Mali's plan begins with 0. One zero, not two: typed bare, 00
    // would read as the access prefix.
    const withPhone = scoreMatch(
      person('Diallo', 'Aïssata', 1990, '+223 06 11 22 33'),
      person('Diallo', 'Aissata', 1990, '06 11 22 33'),
    )
    const withoutPhone = scoreMatch(person('Diallo', 'Aïssata', 1990), person('Diallo', 'Aissata', 1990))
    expect(withPhone.score).toBeGreaterThanOrEqual(withoutPhone.score)
    expect(withPhone.reasons).toContain('samePhone')
  })

  it('a very different birth year rules out a homonym', () => {
    const same = scoreMatch(person('Konaté', 'Fatoumata', 1985), person('Konaté', 'Fatoumata', 1985))
    const far = scoreMatch(person('Konaté', 'Fatoumata', 1985), person('Konaté', 'Fatoumata', 1962))
    expect(same.level).toBe('exact')
    expect(far.score).toBeLessThan(same.score)
    expect(far.reasons).toContain('differentBirthYear')
  })

  it('distinct names stay below the floor (no false duplicate)', () => {
    const r = scoreMatch(person('Traoré', 'Awa', 1994), person('Ndiaye', 'Ousmane', 1970))
    expect(r.level).toBeNull()
    expect(r.score).toBeLessThan(MATCH_LIKELY)
  })

  it('symmetric score', () => {
    const a = person('Sangaré', 'Mariam', 1992, '+223 00 70 00 00')
    const b = person('Sangare', 'Maryam', 1993)
    expect(scoreMatch(a, b).score).toBe(scoreMatch(b, a).score)
  })

  it('given-name order does not matter: "Awa Fatoumata" ≡ "Fatoumata Awa"', () => {
    const r = scoreMatch(
      person('Traoré', 'Awa Fatoumata', 1994),
      person('Traoré', 'Fatoumata Awa', 1994),
    )
    expect(r.level).toBe('exact')
    expect(r.reasons).toContain('identicalGivenReordered')
  })

  it('compound name with a particle: "Ba Diallo" ≡ "Diallo Ba"', () => {
    const r = scoreMatch(person('Ba Diallo', 'Aminata', 1990), person('Diallo Ba', 'Aminata', 1990))
    expect(r.level).toBe('exact')
    expect(r.reasons).toContain('identicalFamilyReordered')
  })

  it('symmetric score even with reordered names', () => {
    const a = person('Ba Diallo', 'Awa', 1994)
    const b = person('Diallo Ba', 'Awa', 1994)
    expect(scoreMatch(a, b).score).toBe(scoreMatch(b, a).score)
  })
})

describe('scoreMatch — what corroborates or rules out a duplicate', () => {
  // Unrelated names: each bonus/penalty shows whole.
  const keita = (birthYear?: number, phone?: string) => person('Keita', 'Awa', birthYear, phone)
  const konate = (birthYear?: number, phone?: string) => person('Konaté', 'Bintou', birthYear, phone)
  const base = scoreMatch(keita(), konate())

  it.each([
    { gap: 0, delta: 8, reasons: ['sameBirthYear'] },
    { gap: 1, delta: 2, reasons: [] },
    { gap: 2, delta: 0, reasons: [] },
    { gap: 3, delta: -12, reasons: ['differentBirthYear'] },
    { gap: 12, delta: -12, reasons: ['differentBirthYear'] },
  ])('birth years $gap year(s) apart move the score by $delta', ({ gap, delta, reasons }) => {
    const scored = scoreMatch(keita(1990), konate(1990 + gap))

    expect(scored.score - base.score).toBe(delta)
    expect(scored.reasons).toEqual(reasons)
  })

  it('a birth year known on one side only changes nothing', () => {
    expect(scoreMatch(keita(1990), konate())).toEqual(base)
    expect(scoreMatch(keita(), konate(1990))).toEqual(base)
  })

  it('the same phone number adds 18 points and says so', () => {
    const scored = scoreMatch(keita(undefined, '+223 07 11 22 33'), konate(undefined, '07 11 22 33'))

    expect(scored.score - base.score).toBe(18)
    expect(scored.reasons).toEqual(['samePhone'])
  })

  it.each([
    { left: '+223 00 11 22 33', right: '+223 00 44 55 66' },
    { left: '+223 00 11 22 33', right: undefined },
    { left: undefined, right: '+223 00 11 22 33' },
  ])('a different or missing phone number changes nothing', ({ left, right }) => {
    expect(scoreMatch(keita(undefined, left), konate(undefined, right))).toEqual(base)
  })

  it('a corroborated likely duplicate becomes an exact one', () => {
    const likely = scoreMatch(person('Diallo', 'Moussa'), person('Diallo', 'Mamadou'))
    const corroborated = scoreMatch(person('Diallo', 'Moussa', 1990), person('Diallo', 'Mamadou', 1990))

    expect(likely.level).toBe('likely')
    expect(corroborated.level).toBe('exact')
  })

  it('never goes above 100, whatever corroborates', () => {
    const scored = scoreMatch(
      person('Traoré', 'Awa', 1990, '+223 00 11 22 33'),
      person('Traoré', 'Awa', 1990, '+223 00 11 22 33'),
    )

    expect(scored.score).toBe(100)
  })

  it('never goes below 0, whatever rules out', () => {
    expect(scoreMatch(person('Zz', 'Qq', 1950), person('Abdoulaye', 'Fatoumata', 2010)).score).toBe(0)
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
    { a: ['Keita', 'Awa'], b: ['Konaté', 'Bintou'], reasons: [] },
  ])('$a against $b gives $reasons', ({ a, b, reasons }) => {
    expect(scoreMatch(person(a[0], a[1]), person(b[0], b[1])).reasons).toEqual(reasons)
  })
})
