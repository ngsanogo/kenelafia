import { describe, expect, it } from 'vitest'
import { checkCdmConformance } from './conformance.js'
import type { CdmExport, OmopObservationPeriod, OmopPerson } from './cdm.js'
import { GENDER_CONCEPT_ID, NO_MATCHING_CONCEPT, TYPE_CONCEPT } from './vocabulary.js'

function person(over: Partial<OmopPerson> = {}): OmopPerson {
  return {
    person_id: 1,
    gender_concept_id: GENDER_CONCEPT_ID.female,
    year_of_birth: 1994,
    month_of_birth: null,
    day_of_birth: null,
    birth_datetime: null,
    race_concept_id: NO_MATCHING_CONCEPT,
    ethnicity_concept_id: NO_MATCHING_CONCEPT,
    location_id: null,
    provider_id: null,
    care_site_id: null,
    person_source_value: 'PSN-1',
    gender_source_value: 'female',
    gender_source_concept_id: null,
    race_source_value: null,
    race_source_concept_id: null,
    ethnicity_source_value: null,
    ethnicity_source_concept_id: null,
    ...over,
  }
}

function period(over: Partial<OmopObservationPeriod> = {}): OmopObservationPeriod {
  return {
    observation_period_id: 1,
    person_id: 1,
    observation_period_start_date: '2026-01-10',
    observation_period_end_date: '2026-06-20',
    period_type_concept_id: TYPE_CONCEPT.ehr,
    ...over,
  }
}

function exp(over: Partial<CdmExport> = {}): CdmExport {
  return {
    cdm_source: [
      {
        cdm_source_name: 'X',
        cdm_source_abbreviation: 'X',
        cdm_holder: 'X',
        source_description: null,
        source_documentation_reference: null,
        cdm_etl_reference: null,
        source_release_date: '2026-07-11',
        cdm_release_date: '2026-07-11',
        cdm_version: '5.4',
        cdm_version_concept_id: 0,
        vocabulary_version: 'n/a',
      },
    ],
    person: [person()],
    observation_period: [period()],
    visit_occurrence: [],
    condition_occurrence: [],
    measurement: [],
    observation: [],
    drug_exposure: [],
    procedure_occurrence: [],
    ...over,
  }
}

const has = (v: ReturnType<typeof checkCdmConformance>, field: string) =>
  v.some((x) => x.field === field)

describe('OMOP conformance — a valid export reports nothing', () => {
  it('healthy export → 0 violations', () => {
    expect(checkCdmConformance(exp())).toEqual([])
  })
})

describe('OMOP conformance — each guard catches the flaw it exists for', () => {
  it('missing required field (year_of_birth NULL)', () => {
    const v = checkCdmConformance(exp({ person: [person({ year_of_birth: undefined as never })] }))
    expect(has(v, 'year_of_birth')).toBe(true)
  })

  it('duplicate primary key (two person_id = 1)', () => {
    const v = checkCdmConformance(exp({ person: [person(), person({ person_source_value: 'PSN-2' })] }))
    expect(v.some((x) => x.message.includes('duplicate primary key'))).toBe(true)
  })

  it('unexpected gender concept', () => {
    const v = checkCdmConformance(exp({ person: [person({ gender_concept_id: 12345 })] }))
    expect(has(v, 'gender_concept_id')).toBe(true)
  })

  it('period: start after end', () => {
    const v = checkCdmConformance(
      exp({
        observation_period: [
          period({
            observation_period_start_date: '2026-06-20',
            observation_period_end_date: '2026-01-10',
          }),
        ],
      }),
    )
    expect(has(v, 'observation_period_end_date')).toBe(true)
  })

  it('period attached to a non-existent person_id', () => {
    const v = checkCdmConformance(exp({ observation_period: [period({ person_id: 999 })] }))
    expect(v.some((x) => x.message.includes('missing from person table'))).toBe(true)
  })

  it('cdm_source must contain exactly one row', () => {
    const v = checkCdmConformance(exp({ cdm_source: [] }))
    expect(v.some((x) => x.message.includes('cdm_source must contain 1 row'))).toBe(true)
  })
})
