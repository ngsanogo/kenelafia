import { describe, expect, it } from 'vitest'
import { isExportableMapping, resolveMapping, type ConceptCoding, type ConceptMapping } from './types'

/** Unannotated mappings default to `unverified`; only `same-as` may cross the research export boundary. */

describe('resolveMapping', () => {
  it('reads a bare code as unverified — a crosswalk nobody checked is not an equivalence', () => {
    expect(resolveMapping('11881-0')).toEqual({ code: '11881-0', relationship: 'unverified' })
  })

  it('passes an explicit mapping through untouched', () => {
    const m: ConceptMapping = { code: '11881-0', relationship: 'narrower-than', verifiedBy: 'IS' }
    expect(resolveMapping(m)).toBe(m)
  })

  it('returns null for an absent code, so callers need no undefined branch', () => {
    expect(resolveMapping(undefined)).toBeNull()
  })

  it('does not treat the empty string as absent — it is a malformed code, not a missing one', () => {
    expect(resolveMapping('')).toEqual({ code: '', relationship: 'unverified' })
  })
})

describe('isExportableMapping', () => {
  it('accepts only same-as', () => {
    expect(isExportableMapping({ code: 'X', relationship: 'same-as' })).toBe(true)
  })

  it.each(['narrower-than', 'broader-than', 'related-to', 'unverified'] as const)(
    'refuses %s — a hypothesis exported as a fact is the failure this prevents',
    (relationship) => {
      expect(isExportableMapping({ code: 'X', relationship })).toBe(false)
    },
  )

  it('refuses a bare code, however plausible it looks', () => {
    expect(isExportableMapping('11881-0')).toBe(false)
  })

  it('refuses an absent code', () => {
    expect(isExportableMapping(undefined)).toBe(false)
  })
})

describe('ConceptCoding accepts both shapes during the migration', () => {
  it('mixes legacy shorthand and reviewed mappings on the same concept', () => {
    const coding: ConceptCoding = {
      loinc: { code: '11881-0', relationship: 'same-as', verifiedBy: 'clinical review 2026-07' },
      snomed: 'unreviewed-example',
    }
    expect(isExportableMapping(coding.loinc)).toBe(true)
    expect(isExportableMapping(coding.snomed)).toBe(false)
    expect(resolveMapping(coding.snomed)?.relationship).toBe('unverified')
  })
})
