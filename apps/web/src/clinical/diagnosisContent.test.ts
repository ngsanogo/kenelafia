import { describe, expect, it } from 'vitest'
import { DIAGNOSIS_VALUE_SETS } from './diagnosisContent'

describe('diagnosisContent — the obstetric diagnosis list', () => {
  it('ships no ICD-10 code: the coding pack is the only way one reaches an answer', () => {
    const vs = DIAGNOSIS_VALUE_SETS[0]
    expect(vs.answers.filter((a) => a.icd10 !== undefined).map((a) => a.code)).toEqual([])
  })

  it('offers every answer to female patients only: each concerns a pregnancy', () => {
    const vs = DIAGNOSIS_VALUE_SETS[0]
    expect(vs.answers.filter((a) => a.offeredTo?.sex !== 'female').map((a) => a.code)).toEqual([])
  })
})
