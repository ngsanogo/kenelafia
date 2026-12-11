import { describe, expect, it } from 'vitest'
import type { EligibilitySubject } from '@kenelafia/domain/programs'
import { offeredAnswers } from './answerEligibility'
import { DIAGNOSIS_VALUE_SETS } from './diagnosisContent'
import type { AnswerDef } from './types'

const AT = new Date('2026-10-14T09:00:00.000Z')
const MAN: EligibilitySubject = { gender: 'male', birthDate: '1980-06-30' }
const WOMAN: EligibilitySubject = { gender: 'female', birthDate: '1980-06-30' }
const codes = (answers: AnswerDef[]) => answers.map((a) => a.code)

describe('offeredAnswers — who is offered which coded answer', () => {
  const pregnancy = DIAGNOSIS_VALUE_SETS[0].answers

  it('offers no pregnancy diagnosis to a patient recorded male', () => {
    expect(offeredAnswers(pregnancy, MAN, AT)).toEqual([])
    expect(offeredAnswers(pregnancy, WOMAN, AT)).toHaveLength(pregnancy.length)
  })

  it('keeps an answer already recorded, so it can be read and corrected', () => {
    expect(codes(offeredAnswers(pregnancy, MAN, AT, ['PREECLAMPSIE']))).toEqual(['PREECLAMPSIE'])
  })

  it('offers an answer without `offeredTo` to everyone, and everything without a subject', () => {
    const open: AnswerDef = { code: 'FIEVRE', frLabel: 'Fièvre' }
    expect(codes(offeredAnswers([open], MAN, AT))).toEqual(['FIEVRE'])
    expect(offeredAnswers(pregnancy, undefined, AT)).toHaveLength(pregnancy.length)
  })
})
