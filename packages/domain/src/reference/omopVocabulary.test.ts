import { describe, expect, it } from 'vitest'
import { MEDICATION_CATALOG } from '../prescriptionCatalog'
import { EXAM_CATALOG, findExam } from './examCatalog'
import { loincDisplayName } from './loincNames'
import {
  KENELAFIA_CONCEPT_ID_FLOOR,
  buildOmopConcepts,
  buildSourceToConceptMap,
  kenelafiaConceptId,
  omopVocabularySeed,
} from './omopVocabulary'
import { VACCINE_CATALOG } from './vaccineCatalog'

function loincCheckDigit(numberPart: string): number {
  const digits = [...numberPart].map(Number)
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    const weight = (digits.length - 1 - i) % 2 === 0 ? 2 : 1
    const product = digits[i] * weight
    sum += product > 9 ? product - 9 : product
  }
  return (10 - (sum % 10)) % 10
}

function loincOk(code: string): boolean {
  const m = /^(\d{1,7})-(\d)$/.exec(code)
  return m != null && loincCheckDigit(m[1]) === Number(m[2])
}

describe('kenelafiaConceptId', () => {
  it('stays in the 2-billion range so it cannot collide with Athena', () => {
    const id = kenelafiaConceptId('LOINC', '28631-0')
    expect(id).toBeGreaterThanOrEqual(KENELAFIA_CONCEPT_ID_FLOOR)
    expect(id).toBeLessThan(KENELAFIA_CONCEPT_ID_FLOOR + 100_000_000)
  })

  it('is stable for a vocabulary/code pair', () => {
    expect(kenelafiaConceptId('Kenelafia', 'ishihara')).toBe(kenelafiaConceptId('Kenelafia', 'ishihara'))
  })
})

describe('buildOmopConcepts', () => {
  it('has unique concept_id and unique (vocabulary_id, concept_code)', () => {
    const rows = buildOmopConcepts()
    expect(new Set(rows.map((r) => r.concept_id)).size).toBe(rows.length)
    expect(new Set(rows.map((r) => `${r.vocabulary_id}\t${r.concept_code}`)).size).toBe(rows.length)
  })

  it('carries every catalogue LOINC and CVX, and every local medicine code', () => {
    const rows = buildOmopConcepts()
    const of = (vocabulary: string) =>
      new Set(rows.filter((r) => r.vocabulary_id === vocabulary).map((r) => r.concept_code))
    const loinc = of('LOINC')
    const cvx = of('CVX')
    const local = of('Kenelafia')
    const missing = [
      ...EXAM_CATALOG.filter((e) => e.loinc && !loinc.has(e.loinc)).map((e) => `exam:${e.code}`),
      ...VACCINE_CATALOG.filter((v) => v.cvx && !cvx.has(v.cvx)).map((v) => `vaccine-cvx:${v.code}`),
      ...MEDICATION_CATALOG.filter((m) => !local.has(m.code)).map((m) => `med:${m.code}`),
    ]
    expect(missing).toEqual([])
  })

  it('names a LOINC row by its LOINC name, never by the catalogue label', () => {
    const rows = buildOmopConcepts().filter((r) => r.vocabulary_id === 'LOINC')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((r) => r.concept_name !== loincDisplayName(r.concept_code))).toEqual([])
  })

  it('seeds no vocabulary the repository does not carry', () => {
    const seeded = new Set(buildOmopConcepts().map((r) => r.vocabulary_id))
    expect([...seeded].sort()).toEqual(
      ['CVX', 'Gender', 'Kenelafia', 'LOINC', 'None', 'Type Concept', 'UCUM', 'Visit'].sort(),
    )
  })

  it('seeds UCUM units as standard Unit concepts, so the warehouse can resolve unit_concept_id', () => {
    const units = buildOmopConcepts().filter((r) => r.vocabulary_id === 'UCUM')
    expect(units.map((r) => r.concept_code)).toEqual(
      expect.arrayContaining(['g/dL', 'mm[Hg]', '{decimal}']),
    )
    expect(units.filter((r) => r.domain_id !== 'Unit' || r.standard_concept !== 'S')).toEqual([])
  })

  it('seeds every concept id the CDM export emits, in its domain', () => {
    const byId = new Map(buildOmopConcepts().map((r) => [r.concept_id, r]))
    expect(byId.get(0)?.domain_id).toBe('Metadata')
    expect(byId.get(8507)?.domain_id).toBe('Gender')
    expect(byId.get(8532)?.domain_id).toBe('Gender')
    expect(byId.get(9202)?.domain_id).toBe('Visit')
    expect(byId.get(32817)?.domain_id).toBe('Type Concept')
    expect(byId.get(32020)?.domain_id).toBe('Type Concept')
    expect(findExam('vision-loin')?.loinc).toBe('28631-0')
  })
})

describe('catalogue LOINC candidates', () => {
  it('use a well-formed LOINC check digit (so a typo cannot look mapped)', () => {
    const codes = EXAM_CATALOG.map((e) => e.loinc).filter((c): c is string => c != null)
    expect(codes.length).toBeGreaterThan(0)
    expect(codes.filter((c) => !loincOk(c))).toEqual([])
  })
})

describe('buildSourceToConceptMap', () => {
  it('maps each LOINC-bearing exam onto the LOINC concept, not onto itself', () => {
    const concepts = buildOmopConcepts()
    const maps = buildSourceToConceptMap(concepts)
    const exams = EXAM_CATALOG.filter((e) => e.loinc)
    expect(exams.length).toBeGreaterThan(0)
    for (const e of exams) {
      const map = maps.find((m) => m.source_code === e.code)
      expect(map?.target_vocabulary_id).toBe('LOINC')
      expect(map?.target_concept_id).toBe(kenelafiaConceptId('LOINC', e.loinc ?? ''))
      expect(map?.target_concept_id).not.toBe(map?.source_concept_id)
    }
  })
})

describe('omopVocabularySeed', () => {
  it('returns the five OMOP vocabulary tables the migration creates', () => {
    const seed = omopVocabularySeed()
    expect(seed.vocabularies.some((v) => v.vocabulary_id === 'LOINC')).toBe(true)
    expect(seed.concepts.length).toBeGreaterThan(50)
    // One row per exam that carries a LOINC code and per vaccine that carries a CVX code.
    expect(seed.maps.length).toBe(
      EXAM_CATALOG.filter((e) => e.loinc).length + VACCINE_CATALOG.filter((v) => v.cvx).length,
    )
  })
})
