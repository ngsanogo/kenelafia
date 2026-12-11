import { describe, expect, it, vi } from 'vitest'

// An operator's coding pack, with made-up codes from U90–U99 (assigned to no diagnosis).
vi.mock('./coding-pack.json', () => ({
  default: {
    format: 'kenelafia-coding-pack',
    v: 1,
    icd10: {
      'VS_DIAGNOSTIC_GENERAL/PALUDISME': 'U99.0',
      'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE': 'U98.1',
    },
  },
}))

const {
  contentPackSource,
  diagnosisCodesSupplied,
  diagnosisIcd10,
  getAnswer,
  unverifiedMappings,
  validateContentPack,
} = await import('./registry')
const { GENERAL_DIAGNOSIS_CONCEPT_CODE, VS_DIAGNOSTIC_GENERAL } =
  await import('./diagnosisCatalogGeneral')
const { DIAGNOSIS_CONCEPT_CODE } = await import('./diagnosisContent')

describe('registry WITH an operator coding pack', () => {
  it('every reader sees the operator’s code on the answers it names, and only there', () => {
    expect(getAnswer(VS_DIAGNOSTIC_GENERAL, 'PALUDISME')?.icd10).toBe('U99.0')
    expect(diagnosisIcd10(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'PALUDISME')).toBe('U99.0')
    expect(diagnosisIcd10(DIAGNOSIS_CONCEPT_CODE, 'PREECLAMPSIE')).toBe('U98.1')
    expect(diagnosisIcd10(GENERAL_DIAGNOSIS_CONCEPT_CODE, 'ASTHME')).toBeUndefined()
    expect(diagnosisCodesSupplied()).toBe(true)
  })

  it('keeps the content pack valid', () => {
    expect(validateContentPack()).toEqual([])
  })

  it('puts the codes inside the signed fingerprint, so filling the pack means re-signing', () => {
    const answers = contentPackSource().valueSets.find((v) => v.id === VS_DIAGNOSTIC_GENERAL)?.answers
    expect(answers?.find((a) => a.code === 'PALUDISME')?.icd10).toBe('U99.0')
  })

  it('counts the operator’s codes as unverified mappings until someone reviews them', () => {
    const icd = unverifiedMappings().filter((m) => m.system === 'icd10')
    expect(icd).toEqual([
      {
        owner: 'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE',
        scope: 'answer',
        system: 'icd10',
        code: 'U98.1',
      },
      { owner: 'VS_DIAGNOSTIC_GENERAL/PALUDISME', scope: 'answer', system: 'icd10', code: 'U99.0' },
    ])
  })
})
