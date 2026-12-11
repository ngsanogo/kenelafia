import { describe, expect, it } from 'vitest'
import type { AnswerDef, AnswerGroupDef } from '@/clinical/types'
import {
  answerMatchesQuery,
  answerOptionText,
  AUTRES_SECTION_ID,
  filterAnswers,
  groupAnswers,
  foldCompact,
  foldText,
} from './codedSearch'

const answers: AnswerDef[] = [
  { code: 'PALUDISME', frLabel: 'Paludisme', keywords: ['palu', 'malaria'] },
  { code: 'DIABETE-TYPE-2', frLabel: 'Diabète de type 2', keywords: ['DT2'] },
  { code: 'HTA', frLabel: 'Hypertension essentielle', keywords: ['tension', 'TA élevée'] },
]

/** An answer as the registry hands it out once an operator's coding pack names it. */
const coded: AnswerDef = { ...answers[0], icd10: 'U99.0' }

describe('codedSearch — pure filtering', () => {
  it('folds accents and case', () => {
    expect(foldText('Diabète SUCRÉ')).toBe('diabete sucre')
    expect(foldCompact('Pré-éclampsie')).toBe('preeclampsie')
  })

  it('matches hyphenated labels when the query omits punctuation', () => {
    expect(answerMatchesQuery({ code: 'PREECLAMPSIE', frLabel: 'Pré-éclampsie' }, 'preeclampsie')).toBe(
      true,
    )
  })

  it('matches on the local answer code', () => {
    expect(answerMatchesQuery(answers[1], 'DIABETE-TYPE-2')).toBe(true)
  })

  it('matches on the French label, accent-insensitive', () => {
    expect(answerMatchesQuery(answers[1], 'diabete')).toBe(true)
    expect(answerMatchesQuery(answers[1], 'DIABÈTE')).toBe(true)
  })

  it('matches on the ICD-10 code only when the coding pack supplies one', () => {
    expect(answerMatchesQuery(coded, 'U99.0')).toBe(true)
    expect(answerMatchesQuery(coded, 'u99')).toBe(true)
    expect(answerMatchesQuery(answers[0], 'U99')).toBe(false)
  })

  it('matches on keywords / abbreviations', () => {
    expect(answerMatchesQuery(answers[0], 'malaria')).toBe(true)
    expect(answerMatchesQuery(answers[2], 'tension')).toBe(true)
  })

  it('requires EVERY token (AND) across label + keywords', () => {
    expect(answerMatchesQuery(answers[1], 'diabete type 2')).toBe(true)
    expect(answerMatchesQuery(answers[1], 'diabete gestationnel')).toBe(false)
  })

  it('empty query matches everything', () => {
    expect(filterAnswers(answers, '')).toHaveLength(3)
    expect(filterAnswers(answers, '   ')).toHaveLength(3)
  })

  it('filters and caps results', () => {
    expect(filterAnswers(answers, 'palu').map((a) => a.code)).toEqual(['PALUDISME'])
    expect(filterAnswers(answers, 'a', 1)).toHaveLength(1)
  })

  it('formats the option text as "Label", with " · ICD-10" when the coding pack supplies one', () => {
    expect(answerOptionText(answers[0])).toBe('Paludisme')
    expect(answerOptionText(coded)).toBe('Paludisme · U99.0')
  })
})

describe('groupAnswers — the picker follows the catalogue’s own groups', () => {
  const groups: AnswerGroupDef[] = [
    { code: 'FIEVRES', frLabel: 'Fièvres et infections' },
    { code: 'COEUR', frLabel: 'Cœur, tension et vaisseaux' },
    { code: 'PEAU', frLabel: 'Peau' },
  ]
  const answers: AnswerDef[] = [
    { code: 'PALU', group: 'FIEVRES', frLabel: 'Paludisme' },
    { code: 'HTA', group: 'COEUR', frLabel: 'Hypertension essentielle' },
    { code: 'TYPHO', group: 'FIEVRES', frLabel: 'Fièvre typhoïde' },
    { code: 'IC', group: 'COEUR', frLabel: 'Insuffisance cardiaque' },
  ]

  it('sections in the order the catalogue declares its groups, under their labels', () => {
    const sections = groupAnswers([...answers].reverse(), groups)
    expect(sections.map((s) => s.id)).toEqual(['FIEVRES', 'COEUR'])
    expect(sections[0].label).toBe('Fièvres et infections')
  })

  it('keeps the given order inside a section, so search ranking survives grouping', () => {
    const sections = groupAnswers(answers, groups)
    expect(sections[0].items.map((a) => a.code)).toEqual(['PALU', 'TYPHO'])
    expect(groupAnswers([...answers].reverse(), groups)[0].items.map((a) => a.code)).toEqual([
      'TYPHO',
      'PALU',
    ])
  })

  it('never drops an answer: no group, or an undeclared one, lands in the last section', () => {
    const sections = groupAnswers(
      [
        ...answers,
        { code: 'LIBRE', frLabel: 'Hors liste' },
        { code: 'ORPHELIN', group: 'INCONNU', frLabel: 'Groupe non déclaré' },
      ],
      groups,
    )
    const last = sections[sections.length - 1]
    expect(last.id).toBe(AUTRES_SECTION_ID)
    expect(last.items.map((a) => a.code)).toEqual(['LIBRE', 'ORPHELIN'])
    expect(sections.reduce((n, s) => n + s.items.length, 0)).toBe(6)
  })

  it('a value set without groups lists everything in one section', () => {
    expect(groupAnswers(answers).map((s) => s.id)).toEqual([AUTRES_SECTION_ID])
  })

  it('an empty list produces no sections', () => {
    expect(groupAnswers([], groups)).toEqual([])
  })
})
