import { describe, expect, it, vi } from 'vitest'
import type { Observation, ObservationValue } from '@kenelafia/domain/entities'
import { conceptToCodeable } from '@/clinical/registry'
import { DIAGNOSIS_CONCEPT_CODE } from '@/clinical/diagnosisContent'
import { GENERAL_DIAGNOSIS_CONCEPT_CODE } from '@/clinical/diagnosisCatalogGeneral'
import { exportableClinicalObservations } from '@/omop/clinicalFacts'
import { codedDiagnoses, diagnosisLocalCodes, exportableDiagnosisObservations } from './researchData'

// An operator's coding pack with made-up codes from U90–U99 (assigned to no diagnosis).
vi.mock('@/clinical/coding-pack.json', () => ({
  default: {
    format: 'kenelafia-coding-pack',
    v: 1,
    icd10: {
      'VS_DIAGNOSTIC_GENERAL/PALUDISME': 'U99.0',
      'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE': 'U98.1',
    },
  },
}))

/**
 * The diagnosis pipeline (cohort / FHIR / OMOP condition_occurrence) keys off `ConceptDef.isDiagnosis`,
 * not a hard-coded concept code. These tests pin that generalization: the general catalog flows exactly
 * like the obstetric one, and diagnoses never leak into measurement/observation facts.
 */

const meta = {
  siteId: 'site-1',
  originDeviceId: 'd1',
  version: 1,
  createdAt: '2026-06-01T10:00:00Z',
  createdBy: 'u',
  createdDevice: 'd1',
  updatedAt: '2026-06-01T10:00:00Z',
  updatedBy: 'u',
  updatedDevice: 'd1',
  updatedAtHlc: '000000001700000:00001:d1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

function obs(
  conceptCode: string,
  valueType: Observation['valueType'],
  value: ObservationValue,
  over: Partial<Observation> = {},
): Observation {
  return {
    ...meta,
    id: `o-${conceptCode}-${String(value)}`,
    kind: 'Observation',
    patientId: 'p1',
    encounterId: 'enc-1',
    code: conceptToCodeable(conceptCode),
    conceptCode,
    valueType,
    value,
    status: 'final',
    effectiveDateTime: '2026-06-01',
    ...over,
  }
}

describe('Diagnosis pipeline — generalized to every isDiagnosis concept', () => {
  const list: Observation[] = [
    obs('poids', 'quantity', 62),
    obs(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'code', 'DIABETE-TYPE-2'),
    obs(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'code', 'PALUDISME', { encounterId: 'enc-2' }),
    obs(DIAGNOSIS_CONCEPT_CODE, 'code', 'PREECLAMPSIE'),
  ]

  it('includes general + obstetric diagnoses in the exportable diagnosis set', () => {
    const codes = exportableDiagnosisObservations(list).map((o) => o.value)
    expect(codes.sort()).toEqual(['DIABETE-TYPE-2', 'PALUDISME', 'PREECLAMPSIE'])
  })

  it('collects local diagnosis codes across catalogs', () => {
    expect(diagnosisLocalCodes(list).sort()).toEqual(['DIABETE-TYPE-2', 'PALUDISME', 'PREECLAMPSIE'])
  })

  it('keeps every local code, with the ICD-10 code the pack sets through each concept’s own answer set', () => {
    expect(codedDiagnoses(list)).toEqual([
      { code: 'DIABETE-TYPE-2' },
      { code: 'PALUDISME', icd10: 'U99.0' },
      { code: 'PREECLAMPSIE', icd10: 'U98.1' },
    ])
  })

  it('never leaks a coded diagnosis into measurement/observation facts', () => {
    const clinical = exportableClinicalObservations(list).map((o) => o.conceptCode)
    expect(clinical).toEqual(['poids'])
  })

  it('drops superseded / errored diagnoses from the exportable set', () => {
    const corrected: Observation[] = [
      obs(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'code', 'ASTHME', { id: 'd-old' }),
      obs(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'code', 'BPCO', { id: 'd-new', supersedes: 'd-old' }),
      obs(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'code', 'LOMBALGIE', { status: 'entered-in-error' }),
    ]
    expect(exportableDiagnosisObservations(corrected).map((o) => o.value)).toEqual(['BPCO'])
  })
})
