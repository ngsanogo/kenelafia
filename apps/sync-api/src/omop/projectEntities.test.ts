import { describe, expect, it } from 'vitest'
import { buildCdmExport } from '@kenelafia/omop-cdm'
import {
  DIAGNOSIS_CODES_DISCLOSED,
  projectSiteEntitiesToOmopSubjects,
  type SiteEntityBags,
} from './projectEntities.js'
import { sitePseudonymiser } from './pseudonym.js'
import type { Observation } from '@kenelafia/domain/entities'

const SECRET = 'test-omop-pseudonym-secret-with-32-characters'
const p = sitePseudonymiser(SECRET, 'site-a')

function emptyBags(over: Partial<SiteEntityBags> = {}): SiteEntityBags {
  return {
    patients: [],
    encounters: [],
    observations: [],
    conditions: [],
    prescriptions: [],
    immunizations: [],
    procedures: [],
    deliveries: [],
    allergies: [],
    pregnancies: [],
    ...over,
  }
}

const patientId = '11111111-1111-4111-8111-111111111111'
const encounterId = '22222222-2222-4222-8222-222222222222'

describe('projectSiteEntitiesToOmopSubjects', () => {
  it('keys the person and the visit by keyed pseudonyms, never by the care UUID', () => {
    const { subjects } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: patientId, gender: 'female', birthDate: '1990-05-15' }],
        encounters: [
          {
            id: encounterId,
            patientId,
            status: 'finished',
            periodStart: '2026-03-01T09:00:00.000Z',
            periodEnd: '2026-03-01T09:30:00.000Z',
          },
        ],
      }),
      p,
      new Set([patientId]),
    )
    expect(subjects).toHaveLength(1)
    const [s] = subjects
    expect(s.pseudonym).toBe(p.person(patientId))
    expect(s.pseudonym).not.toContain(patientId)
    expect(s.shiftDays).toBe(-p.shiftDays(patientId))
    expect(s.shiftDays).toBeLessThan(0)
    expect(s.visits?.[0].sourceValue).toBe(p.visit(encounterId))
  })

  it('leaves out every patient without an explicit research permit, and counts them', () => {
    const { subjects, withoutConsent } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [
          { id: 'p1', gender: 'male', birthDate: '1980-01-01' },
          { id: 'p2', gender: 'female', birthDate: '1981-01-01' },
        ],
      }),
      p,
      new Set(['p2']),
    )
    expect(subjects.map((s) => s.pseudonym)).toEqual([p.person('p2')])
    expect(withoutConsent).toBe(1)
  })

  it('reads the domain field names (dates, codes) instead of falling back to sync timestamps', () => {
    const { subjects } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: patientId, gender: 'female', birthDate: '1990-05-15' }],
        immunizations: [
          {
            id: 'imm',
            patientId,
            status: 'completed',
            administeredAt: '2026-02-02T10:00:00.000Z',
            vaccineCode: 'BCG',
            doseNumber: 1,
          },
        ],
        allergies: [
          {
            id: 'al',
            patientId,
            allergenCode: 'PENI',
            clinicalStatus: 'active',
            verificationStatus: 'confirmed',
            recordedAt: '2026-02-03T10:00:00.000Z',
          },
        ],
        deliveries: [
          {
            id: 'del',
            patientId,
            status: 'completed',
            deliveredAt: '2026-02-04T03:00:00.000Z',
            deliveryMode: 'VB',
          },
        ],
        pregnancies: [{ id: 'preg', patientId, status: 'ongoing', lmp: '2026-01-01', gravida: 2 }],
      }),
      p,
      new Set([patientId]),
    )
    const [s] = subjects
    expect(s.drugs).toEqual([
      expect.objectContaining({ startDate: '2026-02-02', sourceCode: 'VACCINE|BCG', quantity: 1 }),
    ])
    expect(s.procedures).toEqual([
      expect.objectContaining({ startDate: '2026-02-04', localCode: 'DELIVERY|VB' }),
    ])
    expect(s.facts?.map((f) => [f.sourceCode, f.startDate, f.valueAsNumber ?? f.valueAsString])).toEqual(
      [
        ['ALLERGY|PENI', '2026-02-03', 'active'],
        ['PREG|gravida', '2026-01-01', 2],
      ],
    )
  })

  it('keeps free text out and withholds candidate ICD-10 codes behind the disclosure barrier', () => {
    expect(DIAGNOSIS_CODES_DISCLOSED).toBe(false)
    const { subjects, diagnosisCodesWithheld } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: patientId, gender: 'female', birthDate: '1990-05-15' }],
        conditions: [
          {
            id: 'c1',
            patientId,
            code: 'diab',
            icd10: 'U99.0',
            onsetDate: '2020-01-01',
            recordedAt: '2026-03-01',
          },
        ],
        observations: [
          {
            id: 'o1',
            patientId,
            encounterId,
            conceptCode: 'motif',
            valueType: 'string',
            value: 'Says her neighbour hit her',
            status: 'final',
            effectiveDateTime: '2026-03-01T09:00:00.000Z',
          },
          {
            id: 'o2',
            patientId,
            encounterId,
            conceptCode: 'poids',
            valueType: 'quantity',
            value: 60,
            status: 'final',
            effectiveDateTime: '2026-03-01T09:00:00.000Z',
          },
          {
            id: 'o3',
            patientId,
            encounterId,
            conceptCode: 'poids',
            valueType: 'quantity',
            value: 61,
            status: 'corrected',
            supersedes: 'o2',
            effectiveDateTime: '2026-03-01T09:00:00.000Z',
          },
        ],
      }),
      p,
      new Set([patientId]),
    )
    const [s] = subjects
    // The problem still leaves, under its local code; only the ICD-10 code stays home.
    expect(s.conditions?.map((c) => [c.localCode, c.icd10])).toEqual([['diab', undefined]])
    expect(diagnosisCodesWithheld).toBe(1)
    expect(s.facts?.map((f) => [f.sourceId, f.valueAsNumber])).toEqual([['o3', 61]])
  })

  it('builds a de-identified CDM: birth year only and every date moved into the past', () => {
    const { subjects } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: patientId, gender: 'female', birthDate: '1990-05-15' }],
        encounters: [
          { id: encounterId, patientId, status: 'finished', periodStart: '2026-03-01T09:00:00.000Z' },
        ],
      }),
      p,
      new Set([patientId]),
    )
    const cdm = buildCdmExport(
      subjects,
      { sourceReleaseDate: '2026-10-10', cdmReleaseDate: '2026-10-10' },
      'deidentified',
    )
    expect(cdm.person[0]).toMatchObject({
      year_of_birth: 1990,
      month_of_birth: null,
      day_of_birth: null,
      person_source_value: p.person(patientId),
    })
    expect(cdm.visit_occurrence[0].visit_start_date < '2026-03-01').toBe(true)
    expect(cdm.visit_occurrence[0].visit_source_value).toBe(p.visit(encounterId))
  })

  it('skips cancelled encounters and patients without birth date', () => {
    const { subjects } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: 'p1', gender: 'male' }],
        encounters: [{ id: 'e1', patientId: 'p1', status: 'cancelled', periodStart: '2026-01-01' }],
      }),
      p,
      new Set(['p1']),
    )
    expect(subjects).toHaveLength(0)
  })

  it('carries a finished visit and leaves out a cancelled one of the same patient', () => {
    const { subjects } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: patientId, gender: 'female', birthDate: '1990-05-15' }],
        encounters: [
          { id: 'finished', patientId, status: 'finished', periodStart: '2026-03-01T09:00:00.000Z' },
          { id: 'cancelled', patientId, status: 'cancelled', periodStart: '2026-03-02T09:00:00.000Z' },
        ],
      }),
      p,
      new Set([patientId]),
    )

    expect(subjects[0].visits?.map((v) => v.sourceValue)).toEqual([p.visit('finished')])
  })

  it.each([
    { status: 'final', carried: true },
    { status: 'amended', carried: true },
    { status: 'preliminary', carried: false },
    { status: 'entered-in-error', carried: false },
  ])('an observation whose status is $status is carried: $carried', ({ status, carried }) => {
    const { subjects } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: patientId, gender: 'female', birthDate: '1990-05-15' }],
        observations: [weight('obs', status)],
      }),
      p,
      new Set([patientId]),
    )

    expect(subjects[0].facts?.map((f) => f.sourceId)).toEqual(carried ? ['obs'] : [])
  })

  it('carries a correction and leaves out the observation it replaces', () => {
    const { subjects } = projectSiteEntitiesToOmopSubjects(
      emptyBags({
        patients: [{ id: patientId, gender: 'female', birthDate: '1990-05-15' }],
        observations: [weight('wrong', 'final'), { ...weight('right', 'final'), supersedes: 'wrong' }],
      }),
      p,
      new Set([patientId]),
    )

    expect(subjects[0].facts?.map((f) => f.sourceId)).toEqual(['right'])
  })
})

/** A weight measured on the patient, with the given status. */
function weight(id: string, status: string): SiteEntityBags['observations'][number] {
  return {
    id,
    patientId,
    conceptCode: 'poids',
    valueType: 'quantity',
    value: 60,
    unitCode: 'kg',
    status: status as Observation['status'],
    effectiveDateTime: '2026-02-05T10:00:00.000Z',
  }
}
