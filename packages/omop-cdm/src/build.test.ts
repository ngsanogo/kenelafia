import { describe, expect, it } from 'vitest'
import {
  buildCdmExport,
  buildConditionOccurrence,
  buildCdmObservation,
  buildMeasurement,
  buildObservationPeriod,
  buildPerson,
  buildVisitOccurrence,
  type CdmSourceMeta,
  type OmopSubjectInput,
} from './build.js'
import { assertCdmConformant, checkCdmConformance } from './conformance.js'
import { cdmTableToCsv } from './csv.js'
import { CDM_TABLE } from './cdm.js'
import { GENDER_CONCEPT_ID, NO_MATCHING_CONCEPT, TYPE_CONCEPT, VISIT_CONCEPT_ID } from './vocabulary.js'

const META: CdmSourceMeta = { sourceReleaseDate: '2026-07-11', cdmReleaseDate: '2026-07-11' }

function subject(over: Partial<OmopSubjectInput> = {}): OmopSubjectInput {
  return {
    pseudonym: 'PSN-AAAA-BBBB',
    gender: 'female',
    birthDate: '1994-03-15',
    eventDates: ['2026-01-10', '2026-06-20'],
    shiftDays: -30, // secret shift into the past (supplied by the caller in production)
    ...over,
  }
}

const daysBetween = (a: string, b: string): number => {
  const [ay, am, ad] = a.split('-').map(Number)
  const [by, bm, bd] = b.split('-').map(Number)
  return (Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000
}

describe('OMOP build - person (de-identified by default)', () => {
  it('publishes only the YEAR of birth (month/day/datetime null) and the pseudonym', () => {
    const p = buildPerson(subject(), 1, 'deidentified')
    expect(p.year_of_birth).toBe(1994)
    expect(p.month_of_birth).toBeNull()
    expect(p.day_of_birth).toBeNull()
    expect(p.birth_datetime).toBeNull()
    expect(p.person_source_value).toBe('PSN-AAAA-BBBB') // the pseudonym, never the identity
    expect(p.gender_concept_id).toBe(GENDER_CONCEPT_ID.female)
    expect(p.race_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(p.ethnicity_concept_id).toBe(NO_MATCHING_CONCEPT)
  })

  it('real mode: month/day/datetime present and exact', () => {
    const p = buildPerson(subject(), 1, 'real')
    expect(p.month_of_birth).toBe(3)
    expect(p.day_of_birth).toBe(15)
    expect(p.birth_datetime).toBe('1994-03-15 00:00:00')
  })

  it('unknown/other gender -> concept 0 (the raw gender stays in source_value)', () => {
    const p = buildPerson(subject({ gender: 'unknown' }), 1, 'deidentified')
    expect(p.gender_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(p.gender_source_value).toBe('unknown')
  })
})

describe('OMOP build - observation_period', () => {
  it('window = [min, max] of the event dates; EHR type', () => {
    const op = buildObservationPeriod(
      subject({ eventDates: ['2026-06-20', '2026-01-10', '2026-03-05'] }),
      1,
      1,
      'real',
    )!
    expect(op.observation_period_start_date).toBe('2026-01-10')
    expect(op.observation_period_end_date).toBe('2026-06-20')
    expect(op.period_type_concept_id).toBe(TYPE_CONCEPT.ehr)
  })

  it('de-identified: dates shifted INTO THE PAST but the INTERVAL is preserved', () => {
    const real = buildObservationPeriod(subject(), 1, 1, 'real')!
    const deid = buildObservationPeriod(subject(), 1, 1, 'deidentified')!
    // the exact date has moved, and into the past (offset -30)
    expect(deid.observation_period_start_date).not.toBe(real.observation_period_start_date)
    expect(deid.observation_period_start_date < real.observation_period_start_date).toBe(true)
    expect(deid.observation_period_end_date < real.observation_period_end_date).toBe(true)
    // but the start<->end gap is identical (temporal analysis preserved)
    expect(daysBetween(deid.observation_period_start_date, deid.observation_period_end_date)).toBe(
      daysBetween(real.observation_period_start_date, real.observation_period_end_date),
    )
  })

  it('offset applied: a shift of exactly -30 d (deterministic, supplied by the caller)', () => {
    const deid = buildObservationPeriod(subject({ eventDates: ['2026-06-20'] }), 1, 1, 'deidentified')!
    expect(deid.observation_period_start_date).toBe('2026-05-21') // 2026-06-20 minus 30 d
  })

  it('no dated event -> no period', () => {
    expect(buildObservationPeriod(subject({ eventDates: [] }), 1, 1, 'real')).toBeNull()
  })
})

describe('OMOP build - full export', () => {
  it('sequential person_ids in the sorted order of the pseudonyms (deterministic)', () => {
    const exp = buildCdmExport(
      [subject({ pseudonym: 'PSN-ZZZ' }), subject({ pseudonym: 'PSN-AAA' })],
      META,
    )
    const byPseudo = new Map(exp.person.map((p) => [p.person_source_value, p.person_id]))
    expect(byPseudo.get('PSN-AAA')).toBe(1)
    expect(byPseudo.get('PSN-ZZZ')).toBe(2)
  })

  it('one cdm_source row, version 5.4', () => {
    const exp = buildCdmExport([subject()], META)
    expect(exp.cdm_source).toHaveLength(1)
    expect(exp.cdm_source[0].cdm_version).toBe('5.4')
  })

  it('cdm_source provenance defaults are locale-neutral English (#369 — an international CDM artifact)', () => {
    // META sets no description/vocabulary, so the DEFAULTS apply: English, not the UI locale — the
    // research warehouse is consumed internationally.
    const src = buildCdmExport([subject()], META).cdm_source[0]
    expect(src.source_description).toBe(
      'Pseudonymised OMOP CDM export from the Kéné Lafia EHR (birth year only, shifted dates).',
    )
    expect(src.vocabulary_version).toBe('unresolved')
  })

  it('the export produced is CONFORMANT (by construction)', () => {
    const exp = buildCdmExport(
      [
        subject({
          pseudonym: 'PSN-1',
          gender: 'female',
          conditions: [
            {
              startDate: '2026-03-01',
              icd10: 'U98.1',
              localCode: 'PREECLAMPSIE',
              encounterId: 'enc-1',
            },
          ],
          visits: [
            {
              encounterId: 'enc-1',
              startDate: '2026-03-01',
              endDate: '2026-03-05',
            },
          ],
        }),
        subject({ pseudonym: 'PSN-2', gender: 'male', eventDates: [] }), // no period
      ],
      META,
    )
    expect(checkCdmConformance(exp)).toEqual([])
    expect(() => assertCdmConformant(exp)).not.toThrow()
    expect(exp.condition_occurrence).toHaveLength(1)
    expect(exp.condition_occurrence[0].condition_source_value).toBe('U98.1')
    expect(exp.condition_occurrence[0].visit_occurrence_id).toBe(1)
    expect(exp.visit_occurrence).toHaveLength(1)
    expect(exp.visit_occurrence[0].visit_concept_id).toBe(VISIT_CONCEPT_ID.outpatient)
    expect(exp.visit_occurrence[0].admitted_from_source_value).toBeNull()
  })

  it('visit_occurrence: every visit is outpatient (9202), typed as EHR', () => {
    const amb = buildVisitOccurrence(
      1,
      2,
      { encounterId: 'enc-amb', startDate: '2026-04-01' },
      -10,
      'deidentified',
    )
    expect(amb.visit_concept_id).toBe(VISIT_CONCEPT_ID.outpatient)
    expect(amb.visit_concept_id).toBe(9202)
    expect(amb.visit_type_concept_id).toBe(TYPE_CONCEPT.ehr)
    expect(amb.visit_end_date).toBe(amb.visit_start_date)
  })

  it('condition_occurrence: date shifted like every other event', () => {
    const row = buildConditionOccurrence(
      1,
      1,
      { startDate: '2026-06-01', icd10: 'U98.1', localCode: 'PREECLAMPSIE' },
      -30,
      'deidentified',
    )
    expect(row.condition_start_date).toBe('2026-05-02')
    expect(row.condition_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(row.condition_type_concept_id).toBe(TYPE_CONCEPT.ehrDiagnosis)
    expect(row.condition_source_value).toBe('U98.1')
  })

  it('condition_occurrence: without an ICD-10 code, filed under its local code behind `DX|`', () => {
    const row = buildConditionOccurrence(
      1,
      1,
      { startDate: '2026-06-01', localCode: 'PREECLAMPSIE' },
      0,
      'deidentified',
    )
    // The sentinel keeps a local code from being read as an ICD-10 code of the same spelling.
    expect(row.condition_source_value).toBe('DX|PREECLAMPSIE')
    expect(row.condition_status_source_value).toBe('PREECLAMPSIE')
  })

  it('condition_occurrence: rows of one day ordered by source value, coded or local alike', () => {
    const exp = buildCdmExport(
      [
        subject({
          conditions: [
            { startDate: '2026-03-01', localCode: 'PALUDISME' },
            { startDate: '2026-03-01', icd10: 'U99.0', localCode: 'HTA-ESSENTIELLE' },
            { startDate: '2026-03-01', localCode: 'ANEMIE' },
          ],
        }),
      ],
      META,
    )
    expect(checkCdmConformance(exp)).toEqual([])
    expect(exp.condition_occurrence.map((r) => r.condition_source_value)).toEqual([
      'DX|ANEMIE',
      'DX|PALUDISME',
      'U99.0',
    ])
  })

  it('visit_occurrence and drug_exposure: ordered by date whatever the input order, route kept', () => {
    const exp = buildCdmExport(
      [
        subject({
          visits: [
            { encounterId: 'enc-b', startDate: '2026-06-20' },
            { encounterId: 'enc-a', startDate: '2026-01-10' },
          ],
          drugs: [
            { startDate: '2026-06-20', sourceCode: 'DRUG|B', sourceId: 'rx-b' },
            { startDate: '2026-01-10', sourceCode: 'DRUG|A', sourceId: 'rx-a', route: 'oral' },
          ],
        }),
      ],
      META,
    )
    expect(checkCdmConformance(exp)).toEqual([])
    expect(exp.visit_occurrence.map((v) => v.visit_start_date)).toEqual(['2025-12-11', '2026-05-21'])
    expect(exp.drug_exposure.map((d) => [d.drug_source_value, d.route_source_value])).toEqual([
      ['DRUG|A', 'oral'],
      ['DRUG|B', null],
    ])
  })

  it('procedure_occurrence: ordered by date then code, linked to its visit when it has one', () => {
    const exp = buildCdmExport(
      [
        subject({
          pseudonym: 'PSN-P',
          eventDates: ['2026-05-01', '2026-05-02'],
          visits: [{ encounterId: 'enc-p', startDate: '2026-05-01' }],
          procedures: [
            { startDate: '2026-05-02', localCode: 'ACT-SUTURE', category: 'surgery' },
            {
              startDate: '2026-05-01',
              localCode: 'ACT-PANSEMENT',
              category: 'nursing',
              encounterId: 'enc-p',
            },
            { startDate: '2026-05-01', localCode: 'ACT-INJECTION', category: 'nursing' },
          ],
        }),
      ],
      META,
    )
    expect(checkCdmConformance(exp)).toEqual([])
    const rows = exp.procedure_occurrence
    expect(rows.map((r) => r.procedure_source_value)).toEqual([
      'ACT-INJECTION',
      'ACT-PANSEMENT',
      'ACT-SUTURE',
    ])
    expect(rows.map((r) => r.visit_occurrence_id)).toEqual([null, 1, null])
    expect(rows[1].procedure_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(rows[1].procedure_type_concept_id).toBe(TYPE_CONCEPT.ehrProcedure)
    expect(rows[1].modifier_source_value).toBe('nursing')
    // Shifted like every other event date.
    expect(rows[1].procedure_date).toBe('2026-04-01')
  })

  it('measurement + observation: clinical facts linked to the visit', () => {
    const exp = buildCdmExport(
      [
        subject({
          pseudonym: 'PSN-M',
          visits: [
            {
              encounterId: 'enc-v',
              startDate: '2026-06-01',
            },
          ],
          facts: [
            {
              sourceId: 'o-poids',
              startDate: '2026-06-01',
              conceptCode: 'poids',
              domain: 'measurement',
              valueAsNumber: 62,
              valueAsString: null,
              unitSource: 'kg',
              sourceCode: '29463-7',
              encounterId: 'enc-v',
            },
            {
              sourceId: 'o-ref',
              startDate: '2026-06-01',
              conceptCode: 'reference-specialiste',
              domain: 'observation',
              valueAsNumber: null,
              valueAsString: 'true',
              unitSource: null,
              sourceCode: 'reference-specialiste',
              encounterId: 'enc-v',
            },
          ],
        }),
      ],
      META,
    )
    expect(exp.measurement).toHaveLength(1)
    expect(exp.observation).toHaveLength(1)
    expect(exp.measurement[0].measurement_source_value).toBe('29463-7')
    expect(exp.measurement[0].value_as_number).toBe(62)
    expect(exp.measurement[0].visit_occurrence_id).toBe(1)
    expect(exp.observation[0].value_as_string).toBe('true')
    expect(checkCdmConformance(exp)).toEqual([])
  })

  it('buildMeasurement / buildCdmObservation: concept_id = 0 (resolved by the warehouse)', () => {
    const fact = {
      sourceId: 'o1',
      startDate: '2026-06-01',
      conceptCode: 'poids',
      domain: 'measurement' as const,
      valueAsNumber: 70,
      valueAsString: null,
      unitSource: 'kg',
      sourceCode: '29463-7',
    }
    const m = buildMeasurement(1, 1, fact, -10, 'deidentified')
    const o = buildCdmObservation(
      1,
      1,
      { ...fact, domain: 'observation', valueAsString: 'x' },
      -10,
      'deidentified',
    )
    expect(m.measurement_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(o.observation_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(m.measurement_date).toBe('2026-05-22')
  })

  it('an observation-domain numeric fact carries value_as_number (obstetric GPA counts, #audit)', () => {
    // The pregnancy counts (gravida/para/…) are emitted as domain:'observation' with valueAsNumber
    // set and valueAsString null — the ONLY numeric observation facts. buildCdmObservation must pass
    // the number through, not hardcode it to null.
    // Sabotage: restore `value_as_number: null` → this test goes red.
    const fact = {
      sourceId: 'preg-o1',
      startDate: '2026-06-01',
      conceptCode: 'gravida',
      domain: 'observation' as const,
      valueAsNumber: 4,
      valueAsString: null,
      unitSource: null,
      sourceCode: 'PREG|gravida',
    }
    const o = buildCdmObservation(1, 1, fact, -10, 'deidentified')
    expect(o.value_as_number).toBe(4)
    expect(o.value_source_value).toBe('4')
    expect(o.value_as_string).toBe(null)
  })

  it('CSV: header = the spec columns, NULL = empty field', () => {
    const exp = buildCdmExport([subject()], META)
    const csv = cdmTableToCsv(CDM_TABLE.person, exp.person as unknown as Record<string, unknown>[])
    const [header, first] = csv.trim().split('\n')
    expect(header.startsWith('person_id,gender_concept_id,year_of_birth,month_of_birth')).toBe(true)
    // month_of_birth null -> two consecutive commas (empty field) after year_of_birth
    expect(first).toContain('1994,,') // year_of_birth=1994 then an empty month
  })
})
