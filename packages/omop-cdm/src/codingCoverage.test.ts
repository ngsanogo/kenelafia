import { describe, expect, it } from 'vitest'
import { buildCdmExport, type CdmSourceMeta, type OmopSubjectInput } from './build.js'
import type { OmopClinicalFactInput } from './build.js'
import {
  computeCodingCoverage,
  coveragePercent,
  loincCheckDigit,
  recognizeLoinc,
} from './codingCoverage.js'

const META: CdmSourceMeta = { sourceReleaseDate: '2026-07-11', cdmReleaseDate: '2026-07-11' }

function fact(
  partial: Partial<OmopClinicalFactInput> &
    Pick<OmopClinicalFactInput, 'sourceId' | 'domain' | 'sourceCode'>,
): OmopClinicalFactInput {
  return {
    startDate: '2026-06-01',
    conceptCode: partial.sourceCode,
    valueAsNumber: null,
    valueAsString: null,
    unitSource: null,
    ...partial,
  }
}

// One subject exercising every mapped/unmapped case: standard code vs local sentinel vs bare code.
const SUBJECT: OmopSubjectInput = {
  pseudonym: 'PSN-1',
  gender: 'female',
  birthDate: '1994-03-15',
  eventDates: ['2026-06-01'],
  shiftDays: 0,
  conditions: [{ startDate: '2026-06-01', icd10: 'U99.0', localCode: 'gdm' }],
  drugs: [{ sourceId: 'd1', startDate: '2026-06-01', sourceCode: 'DRUG|homebrew' }],
  facts: [
    fact({ sourceId: 'm0', domain: 'measurement', sourceCode: '718-7', valueAsNumber: 12 }), // LOINC → standard
    fact({ sourceId: 'm1', domain: 'measurement', sourceCode: 'weight', valueAsNumber: 70 }), // bare internal code
    fact({ sourceId: 'o0', domain: 'observation', sourceCode: '8480-6', valueAsString: 'true' }), // LOINC → standard
    fact({
      sourceId: 'o1',
      domain: 'observation',
      sourceCode: 'LAB|paludisme',
      valueAsString: 'POSITIVE',
    }), // sentinel
    fact({ sourceId: 'o2', domain: 'observation', sourceCode: 'ALLERGY|milk', valueAsString: 'active' }), // sentinel
  ],
}

describe('OMOP coding coverage', () => {
  it('counts standard-coded vs local-only rows per table, through the real builders', () => {
    const cdm = buildCdmExport([SUBJECT], META)
    const cov = computeCodingCoverage(cdm)

    expect(cov.byTable.condition_occurrence).toMatchObject({
      system: 'ICD-10',
      total: 1,
      standardCoded: 1,
      localOnly: 0,
      ratio: 1,
    })
    expect(cov.byTable.measurement).toMatchObject({
      system: 'LOINC',
      total: 2,
      standardCoded: 1,
      localOnly: 1,
      ratio: 0.5,
    })
    expect(cov.byTable.observation).toMatchObject({
      system: 'LOINC',
      total: 3,
      standardCoded: 1,
      localOnly: 2,
      ratio: 1 / 3,
    })
    expect(cov.overall).toEqual({ total: 6, standardCoded: 3, ratio: 0.5 })
  })

  it('leaves drug exposures out: they always carry a local code', () => {
    const cdm = buildCdmExport([SUBJECT], META)
    expect(cdm.drug_exposure).toHaveLength(1)
    expect(Object.keys(computeCodingCoverage(cdm).byTable)).toEqual([
      'condition_occurrence',
      'measurement',
      'observation',
    ])
  })

  it('never counts a local sentinel or a bare internal code as standard (the whole point)', () => {
    // Sabotage oracle: an export made ONLY of local codes must report 0 % everywhere, not a
    // false-positive from a permissive regex. `LAB|…` contains a pipe, `weight` is bare kebab —
    // neither may be mistaken for LOINC.
    const localOnly: OmopSubjectInput = {
      ...SUBJECT,
      conditions: [{ startDate: '2026-06-01', localCode: 'gdm' }],
      facts: [
        fact({ sourceId: 'm1', domain: 'measurement', sourceCode: 'weight', valueAsNumber: 70 }),
        fact({ sourceId: 'o1', domain: 'observation', sourceCode: 'LAB|x', valueAsString: 'POSITIVE' }),
      ],
    }
    const cov = computeCodingCoverage(buildCdmExport([localOnly], META))
    expect(cov.byTable.condition_occurrence.standardCoded).toBe(0)
    expect(cov.byTable.measurement.standardCoded).toBe(0)
    expect(cov.byTable.observation.standardCoded).toBe(0)
  })

  it('reports null (not 0) for an empty table, so "no rows" is not read as "0 % mapped"', () => {
    const cov = computeCodingCoverage(buildCdmExport([], META))
    expect(cov.byTable.measurement.ratio).toBeNull()
    expect(cov.overall.ratio).toBeNull()
    expect(coveragePercent(cov.overall.ratio)).toBeNull()
    expect(coveragePercent(0.5)).toBe(50)
  })
})

describe('LOINC recognizer verifies the Mod-10 check digit (not just the shape)', () => {
  // Published LOINC codes — number part and its true check digit.
  it.each([
    ['2160', 0], // serum creatinine  → 2160-0
    ['718', 7], //  hemoglobin        → 718-7
    ['4548', 4], // HbA1c             → 4548-4
    ['8480', 6], // systolic BP       → 8480-6
  ])('computes the check digit of %s as %i', (num, digit) => {
    expect(loincCheckDigit(num)).toBe(digit)
  })

  it.each(['2160-0', '718-7', '4548-4', '8480-6'])('accepts the valid LOINC %s', (code) => {
    expect(recognizeLoinc(code)).toBe(true)
  })

  // Right shape, WRONG check digit: a transposition or typo must not read as standard-coded.
  it.each(['2160-5', '718-3', '4548-0', '12345678-9'])('rejects the wrong/oversized %s', (code) => {
    expect(recognizeLoinc(code)).toBe(false)
  })
})
