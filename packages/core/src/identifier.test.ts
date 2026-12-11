import { describe, expect, it } from 'vitest'
import {
  IDENTIFIER_MAX_LENGTH,
  NINA_DIGITS,
  NINA_LENGTH,
  dedupeIdentifiers,
  identifierKey,
  isIdentifierSystem,
  matchesIdentifier,
  normalizeValue,
  validateIdentifier,
  valueKey,
  type PatientIdentifier,
} from './identifier.js'

/**
 * A well-formed NINA — FABRICATED digits carrying the real shape (14 digits + check letter). Never a
 * real number: a test fixture is committed forever, and a NINA identifies a person.
 */
const NINA = `${'1'.repeat(NINA_DIGITS)}N`

describe('isIdentifierSystem — closed vocabulary', () => {
  it('accepts the declared systems', () => {
    for (const system of ['nina', 'cni', 'insurance', 'program', 'record']) {
      expect(isIdentifierSystem(system)).toBe(true)
    }
  })

  /**
   * Oracle from OUTSIDE the code: these four names are inherited by every object literal in
   * JavaScript. `in` would answer yes to all of them; `Object.hasOwn` answers the question we meant.
   * The same defect was shipped once on the server's vocabularies — this pins it here.
   */
  it('rejects the properties every object literal inherits', () => {
    for (const inherited of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      expect(isIdentifierSystem(inherited)).toBe(false)
    }
  })

  it('rejects a non-string', () => {
    for (const raw of [null, undefined, 42, {}, ['nina']]) {
      expect(isIdentifierSystem(raw)).toBe(false)
    }
  })
})

describe('normalizeValue — storage form', () => {
  it('trims the edges and collapses internal whitespace', () => {
    expect(normalizeValue('  1234   5678  ')).toBe('1234 5678')
  })

  it('preserves separators and case, which can carry meaning for an issuer', () => {
    expect(normalizeValue('ab-12/34')).toBe('ab-12/34')
  })

  it('stores a full-width digit as the ASCII digit it displays as', () => {
    expect(normalizeValue('１２３')).toBe('123')
  })
})

describe('valueKey — comparison form', () => {
  it('ignores separators, case and diacritics', () => {
    expect(valueKey('1234-5678')).toBe(valueKey('1234 5678'))
    expect(valueKey('ab12')).toBe(valueKey('AB-12'))
    expect(valueKey('ÉB12')).toBe(valueKey('EB12'))
  })

  it('is empty for a value carrying no alphanumeric', () => {
    expect(valueKey('-- //')).toBe('')
  })
})

describe('validateIdentifier — the input gate', () => {
  it('accepts a well-formed NINA and returns it in storage form', () => {
    const r = validateIdentifier('nina', `  ${NINA}  `)
    expect(r).toEqual({ ok: true, identifier: { system: 'nina', value: NINA } })
  })

  it('accepts a NINA typed with separators, keeping the operator’s spelling', () => {
    const spaced = `${NINA.slice(0, 4)} ${NINA.slice(4)}`
    const r = validateIdentifier('nina', spaced)
    expect(r).toEqual({ ok: true, identifier: { system: 'nina', value: spaced } })
  })

  /** The shape a real card carries, grouped the way it is printed: digits then one check letter. */
  it('accepts a NINA grouped the way the card prints it', () => {
    const grouped = '1 23 45 6 78 901 234 N'
    expect(validateIdentifier('nina', grouped)).toEqual({
      ok: true,
      identifier: { system: 'nina', value: grouped },
    })
  })

  it('refuses a NINA of the wrong length, naming the shape', () => {
    expect(validateIdentifier('nina', `${'1'.repeat(NINA_DIGITS - 1)}N`)).toEqual({
      ok: false,
      problem: 'nina-shape',
    })
    expect(validateIdentifier('nina', `${'1'.repeat(NINA_DIGITS + 1)}N`)).toEqual({
      ok: false,
      problem: 'nina-shape',
    })
  })

  it('refuses a NINA whose trailing check character is missing or is a digit', () => {
    expect(validateIdentifier('nina', '1'.repeat(NINA_DIGITS))).toEqual({
      ok: false,
      problem: 'nina-shape',
    })
    expect(validateIdentifier('nina', '1'.repeat(NINA_LENGTH))).toEqual({
      ok: false,
      problem: 'nina-shape',
    })
  })

  it('refuses a NINA whose leading run is not all digits', () => {
    expect(validateIdentifier('nina', `X${'1'.repeat(NINA_DIGITS - 1)}N`)).toEqual({
      ok: false,
      problem: 'nina-shape',
    })
  })

  it('does not impose the NINA shape on other systems', () => {
    const r = validateIdentifier('insurance', 'AMO-77/2026')
    expect(r).toEqual({ ok: true, identifier: { system: 'insurance', value: 'AMO-77/2026' } })
  })

  it('refuses a blank value, whitespace included', () => {
    for (const blank of ['', '   ', '\t\n']) {
      expect(validateIdentifier('cni', blank)).toEqual({ ok: false, problem: 'blank' })
    }
  })

  /** Its comparison form is empty, so it would collapse with every other punctuation-only value. */
  it('refuses a value made only of punctuation', () => {
    for (const punctuation of ['--', '/', '- / -']) {
      expect(validateIdentifier('record', punctuation)).toEqual({ ok: false, problem: 'blank' })
    }
  })

  it('refuses an unknown system before looking at the value', () => {
    expect(validateIdentifier('passport', NINA)).toEqual({ ok: false, problem: 'unknown-system' })
    expect(validateIdentifier('constructor', NINA)).toEqual({ ok: false, problem: 'unknown-system' })
  })

  it('refuses a value longer than the declared bound, and accepts one exactly at it', () => {
    expect(validateIdentifier('record', 'A'.repeat(IDENTIFIER_MAX_LENGTH + 1))).toEqual({
      ok: false,
      problem: 'too-long',
    })
    expect(validateIdentifier('record', 'A'.repeat(IDENTIFIER_MAX_LENGTH)).ok).toBe(true)
  })

  it('refuses a control or zero-width character that would survive into a printed card', () => {
    expect(validateIdentifier('record', 'AB\u0000CD')).toEqual({
      ok: false,
      problem: 'illegal-character',
    })
    expect(validateIdentifier('record', 'AB\u200BCD')).toEqual({
      ok: false,
      problem: 'illegal-character',
    })
  })
})

describe('dedupeIdentifiers', () => {
  it('collapses one identifier spelled two ways, keeping the first spelling', () => {
    const list: PatientIdentifier[] = [
      { system: 'insurance', value: '1234-5678' },
      { system: 'insurance', value: '1234 5678' },
    ]
    expect(dedupeIdentifiers(list)).toEqual([{ system: 'insurance', value: '1234-5678' }])
  })

  /** Acceptance criterion: several systems, no collision — same digits, two authorities. */
  it('keeps the same value under two different systems', () => {
    const list: PatientIdentifier[] = [
      { system: 'nina', value: '1234' },
      { system: 'cni', value: '1234' },
    ]
    expect(dedupeIdentifiers(list)).toEqual(list)
  })

  it('keeps two distinct values of the same system (a replaced card and its successor)', () => {
    const list: PatientIdentifier[] = [
      { system: 'nina', value: '1111' },
      { system: 'nina', value: '2222' },
    ]
    expect(dedupeIdentifiers(list)).toEqual(list)
  })

  it('preserves order', () => {
    const list: PatientIdentifier[] = [
      { system: 'program', value: 'C' },
      { system: 'program', value: 'A' },
      { system: 'program', value: 'B' },
    ]
    expect(dedupeIdentifiers(list).map((i) => i.value)).toEqual(['C', 'A', 'B'])
  })
})

describe('identifierKey', () => {
  it('separates the systems', () => {
    expect(identifierKey({ system: 'nina', value: '1234' })).not.toBe(
      identifierKey({ system: 'cni', value: '1234' }),
    )
  })
})

describe('matchesIdentifier — exact lookup, any system', () => {
  const list: PatientIdentifier[] = [
    { system: 'nina', value: NINA },
    { system: 'insurance', value: 'AMO-77/2026' },
  ]

  it('finds a value whatever separators or case the search used', () => {
    expect(matchesIdentifier(list, `${NINA.slice(0, 4)}-${NINA.slice(4)}`)).toBe(true)
    expect(matchesIdentifier(list, 'amo 772026')).toBe(true)
  })

  /** A key is matched whole: eight of fifteen digits must open nobody's record. */
  it('does not match on a prefix', () => {
    expect(matchesIdentifier(list, NINA.slice(0, 8))).toBe(false)
  })

  it('does not match on a suffix or an infix', () => {
    expect(matchesIdentifier(list, NINA.slice(4))).toBe(false)
    expect(matchesIdentifier(list, '77')).toBe(false)
  })

  it('a query with no alphanumeric matches nothing', () => {
    expect(matchesIdentifier(list, '  -- ')).toBe(false)
  })

  /**
   * Stored values never passed the input gate — a record migrated from the old free-text field can
   * hold punctuation. Such a value must not answer to a punctuation-only search.
   */
  it('does not match a legacy value whose comparison form is empty', () => {
    const legacy: PatientIdentifier[] = [{ system: 'record', value: '--' }]
    expect(matchesIdentifier(legacy, '--')).toBe(false)
    expect(matchesIdentifier(legacy, '')).toBe(false)
  })

  it('an empty list matches nothing', () => {
    expect(matchesIdentifier([], NINA)).toBe(false)
  })
})
