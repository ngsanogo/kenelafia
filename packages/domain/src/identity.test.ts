import { describe, expect, it } from 'vitest'
import {
  PROVISIONAL_READABLE_ID_PREFIX,
  counterKey,
  formatDisplayReadableId,
  formatReadableId,
  isValidCodePrefix,
  isValidReadableId,
  looksLikeReadableId,
  parseReadableId,
  readableIdCheckChar,
  sanitizeCodePrefix,
  stationSequence,
} from './identity'

describe('Site code prefix', () => {
  it('sanitizes without enforcing the minimum length (typing character by character stays possible)', () => {
    expect(sanitizeCodePrefix('csk!23')).toBe('CSK')
    expect(sanitizeCodePrefix('Kàti-Centre')).toBe('KATIC') // truncated to 5
    expect(sanitizeCodePrefix('c')).toBe('C') // a single letter survives sanitization
  })

  it('enforces 2 to 5 letters at validation time', () => {
    expect(isValidCodePrefix('c')).toBe(false)
    expect(isValidCodePrefix('CS')).toBe(true)
    expect(isValidCodePrefix('CSCOM')).toBe(true)
    expect(isValidCodePrefix('123')).toBe(false) // nothing left after sanitization
  })
})

describe('Readable identifier', () => {
  it('produces the PREFIX-YYSEQCHK format with a stable check character', () => {
    const id = formatReadableId('CSK', 26, 42)
    expect(id).toMatch(/^CSK-26[0-9A-Z]{4,}[0-9A-Z]$/)
    expect(formatReadableId('CSK', 26, 42)).toBe(id)
  })

  it('the check character changes when the payload changes (catches a typo)', () => {
    expect(readableIdCheckChar('CSK26000A')).not.toBe(readableIdCheckChar('CSK26000B'))
  })

  it('the check character changes when two adjacent body characters are transposed', () => {
    // Adjacent transposition of distinct body characters must change the check.
    expect(readableIdCheckChar('CSK2600A1')).not.toBe(readableIdCheckChar('CSK26001A'))
  })

  it('scopes the counter by (site, year)', () => {
    expect(counterKey('site-x', 26)).toBe('site-x:26')
    expect(counterKey('site-x', 6)).toBe('site-x:06')
  })
})

describe('Record numbers per workstation', () => {
  // 36^4 = 1 679 616: four base-36 places per year per station block.
  it('gives each workstation its own block, led by its station number', () => {
    expect(stationSequence(2, 1)).toBe(3_359_233)
    expect(formatReadableId('CDB', 26, stationSequence(2, 1))).toMatch(/^CDB-2620001[0-9A-Z]$/)
    expect(formatReadableId('CDB', 26, stationSequence(1, 17))).toMatch(/^CDB-261000H[0-9A-Z]$/)
    expect(formatReadableId('CDB', 26, stationSequence(36, 1))).toMatch(/^CDB-26100001[0-9A-Z]$/)
  })

  it('never gives two workstations, or the facility-wide legacy counter, the same number', () => {
    const issued = new Set<string>()
    for (const station of [0, 1, 2, 35, 36]) {
      for (const n of [1, 2, 1_679_615])
        issued.add(formatReadableId('CDB', 26, stationSequence(station, n)))
    }
    expect(issued.size).toBe(15)
  })

  it('keeps the legacy number of a record registered before the series existed', () => {
    // Station 0 = facility-wide counter (legacy numbers).
    expect(formatReadableId('CDB', 26, stationSequence(0, 1))).toBe(formatReadableId('CDB', 26, 1))
  })

  it('reads a series number back as a valid record number', () => {
    const id = formatReadableId('CDB', 26, stationSequence(3, 42))
    expect(parseReadableId(id)).toMatchObject({ codePrefix: 'CDB', yy: 26, seq: 5_038_890, valid: true })
  })

  it('refuses a number outside the series rather than spill into the next workstation’s block', () => {
    expect(() => stationSequence(2, 1_679_616)).toThrow(RangeError)
    expect(() => stationSequence(2, 0)).toThrow(RangeError)
    expect(() => stationSequence(2, 1.5)).toThrow(RangeError)
    expect(() => stationSequence(-1, 1)).toThrow(RangeError)
    expect(() => stationSequence(2.5, 1)).toThrow(RangeError)
    expect(stationSequence(0, 1_679_615)).toBe(1_679_615)
  })
})

describe('Parsing and validating an IPP (step 0.1)', () => {
  const id = formatReadableId('CSK', 26, 42) // "CSK-260016<chk>" shape: PREFIX-YYSEQCHK

  it('parses a well-formed IPP and confirms the check character', () => {
    const parsed = parseReadableId(id)
    expect(parsed).not.toBeNull()
    expect(parsed).toMatchObject({ codePrefix: 'CSK', yy: 26, seq: 42, valid: true })
    expect(isValidReadableId(id)).toBe(true)
    expect(looksLikeReadableId(id)).toBe(true)
  })

  it('decodes a large base-36 sequence (letters included)', () => {
    const big = formatReadableId('KATIC', 6, 100000) // base-36 seq = "255S"
    expect(parseReadableId(big)).toMatchObject({ codePrefix: 'KATIC', yy: 6, seq: 100000, valid: true })
  })

  it('tolerates casing and surrounding whitespace', () => {
    expect(isValidReadableId(`  ${id.toLowerCase()}  `)).toBe(true)
  })

  it('rejects a wrong check character (copying mistake)', () => {
    const last = id.slice(-1)
    const bad = id.slice(0, -1) + (last === 'A' ? 'B' : 'A') // same shape, different check character
    expect(looksLikeReadableId(bad)).toBe(true)
    expect(isValidReadableId(bad)).toBe(false)
    expect(parseReadableId(bad)?.valid).toBe(false)
  })

  it('rejects an IPP with one character of its body changed', () => {
    const chars = id.split('')
    const yearDigit = id.indexOf('-') + 2 // 2nd digit of the year
    chars[yearDigit] = chars[yearDigit] === '9' ? '8' : String(Number(chars[yearDigit]) + 1)
    const typo = chars.join('')
    expect(looksLikeReadableId(typo)).toBe(true)
    expect(isValidReadableId(typo)).toBe(false)
  })

  it('rejects an IPP with two adjacent body characters transposed', () => {
    // Sweep adjacent body pairs; skip swaps that break IPP shape. Exhaustive TA proof: damm36.test.ts.
    const big = formatReadableId('KATIC', 6, 100000) // digits and letters mixed
    const start = big.indexOf('-') + 1
    let transpositionsChecked = 0
    for (let i = start; i < big.length - 2; i++) {
      if (big[i] === big[i + 1]) continue
      const swapped = big.slice(0, i) + big[i + 1] + big[i] + big.slice(i + 2)
      if (!looksLikeReadableId(swapped)) continue // shape break — different failure mode
      expect(isValidReadableId(swapped)).toBe(false)
      transpositionsChecked++
    }
    expect(transpositionsChecked).toBeGreaterThan(0)
  })

  it('tells a name apart from an IPP: returns null, not "invalid"', () => {
    expect(parseReadableId('Fatoumata Diallo')).toBeNull()
    expect(parseReadableId('')).toBeNull()
    expect(looksLikeReadableId('Diallo')).toBe(false)
    expect(isValidReadableId('Diallo')).toBe(false)
  })
})

describe('Provisional-identity display prefix (§7.1)', () => {
  const id = formatReadableId('CSK', 26, 42) // a real, valid stored readable id

  it('prepends PROV- only for a record whose identity is provisional', () => {
    expect(PROVISIONAL_READABLE_ID_PREFIX).toBe('PROV-')
    expect(formatDisplayReadableId(id, true)).toBe(`PROV-${id}`)
    expect(formatDisplayReadableId(id, false)).toBe(id)
    expect(formatDisplayReadableId(id, undefined)).toBe(id)
  })

  it('decorates for display only — the stored id is never mutated and never parsed decorated', () => {
    // PROV- is display-only; the decorated form must not parse as an IPP.
    expect(isValidReadableId(id)).toBe(true)
    expect(parseReadableId(formatDisplayReadableId(id, true))).toBeNull()
    expect(looksLikeReadableId(formatDisplayReadableId(id, true))).toBe(false)
  })

  it('cannot be taken for an id issued by a site whose own code is PROV', () => {
    // `PROV` is a legal site code, so `PROV-…` is also how that site's stored ids begin.
    expect(isValidCodePrefix('PROV')).toBe(true)
    const issuedByProv = formatReadableId('PROV', 26, 42)
    expect(isValidReadableId(issuedByProv)).toBe(true)
    // A stored id continues with its two year digits; a decorated one with the site's letters.
    expect(issuedByProv).toMatch(/^PROV-\d{2}/)
    expect(formatDisplayReadableId(id, true)).toMatch(/^PROV-[A-Z]{2,5}-\d{2}/)
    expect(formatDisplayReadableId(id, true)).not.toBe(issuedByProv)
    // That site's own provisional record still renders, and still does not parse.
    expect(formatDisplayReadableId(issuedByProv, true)).toBe(`PROV-${issuedByProv}`)
    expect(parseReadableId(formatDisplayReadableId(issuedByProv, true))).toBeNull()
  })
})
