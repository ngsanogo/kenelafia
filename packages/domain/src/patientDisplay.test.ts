import { describe, expect, it } from 'vitest'
import { formatPatientName, patientHeaderFlags } from './patientDisplay'
import type { Patient } from './entities'

/** Minimal fields needed to exercise flag selection (pure function). */
function p(over: Partial<Pick<Patient, 'allergiesSummary' | 'coverage' | 'deceasedBoolean'>>) {
  return { allergiesSummary: undefined, coverage: undefined, deceasedBoolean: undefined, ...over }
}

describe('patientHeaderFlags (step 0.6 + structured coverage 1.12)', () => {
  it('no flag when nothing is filled in', () => {
    expect(patientHeaderFlags(p({}), false)).toEqual([])
  })

  it('ongoing pregnancy → « pregnancy » flag (top priority)', () => {
    expect(patientHeaderFlags(p({}), true)).toEqual(['pregnancy'])
  })

  it('allergy and coverage (AMO) filled in → the matching flags', () => {
    expect(
      patientHeaderFlags(p({ allergiesSummary: 'Pénicilline', coverage: { type: 'amo' } }), false),
    ).toEqual(['allergy', 'coverage'])
  })

  it('active structured allergy with no free text → allergy flag', () => {
    expect(patientHeaderFlags(p({}), false, 2)).toEqual(['allergy'])
  })

  it('« payant direct » (self-pay) is NOT a flag — it is the default', () => {
    expect(patientHeaderFlags(p({ coverage: { type: 'self-pay' } }), false)).toEqual([])
  })

  it('ignores a blank allergy (no false flag)', () => {
    expect(patientHeaderFlags(p({ allergiesSummary: '   ' }), false)).toEqual([])
  })

  it('deceased is flagged, and leads the row', () => {
    expect(patientHeaderFlags(p({ deceasedBoolean: true }), false)).toEqual(['deceased'])
    expect(patientHeaderFlags(p({ deceasedBoolean: true, allergiesSummary: 'Arachide' }), true)).toEqual(
      ['deceased', 'pregnancy', 'allergy'],
    )
  })

  it('an explicit deceasedBoolean=false (reversed mark) is NOT a flag', () => {
    expect(patientHeaderFlags(p({ deceasedBoolean: false }), false)).toEqual([])
  })

  it('stacks all three flags in priority order', () => {
    expect(
      patientHeaderFlags(p({ allergiesSummary: 'Arachide', coverage: { type: 'indigent' } }), true),
    ).toEqual(['pregnancy', 'allergy', 'coverage'])
  })

  it('a record whose identity is provisional is flagged, and it LEADS the row (§7.1)', () => {
    expect(patientHeaderFlags({ provisionalIdentity: true }, false)).toEqual(['provisional-identity'])
    expect(patientHeaderFlags({ provisionalIdentity: true, deceasedBoolean: true }, false)).toEqual([
      'provisional-identity',
      'deceased',
    ])
  })

  it('a record with a declared identity raises no such flag (default is absent, not false)', () => {
    expect(patientHeaderFlags({ provisionalIdentity: false }, false)).toEqual([])
    expect(patientHeaderFlags({}, false)).toEqual([])
  })
})

describe('formatPatientName — bare name assembly (labels live web-side)', () => {
  it('assembles family then given, single-spaced, trimmed', () => {
    expect(formatPatientName({ family: 'Traoré', given: ['Awa', 'Mariam'] })).toBe('Traoré Awa Mariam')
    expect(formatPatientName({ family: 'Traoré', given: [] })).toBe('Traoré')
    expect(formatPatientName({ family: '', given: ['Awa'] })).toBe('Awa')
  })

  it('a nameless record stays blank — the "non identifié" placeholder is the web wrapper\'s job', () => {
    // Un-hydrated row → ''; the "non identifié" placeholder is web-side.
    expect(formatPatientName({ family: '', given: [] })).toBe('')
    expect(formatPatientName({} as unknown as Parameters<typeof formatPatientName>[0])).toBe('')
  })
})
