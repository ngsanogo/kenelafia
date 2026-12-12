import { describe, expect, it } from 'vitest'
import { S } from '@/i18n'
import {
  birthDateLabel,
  birthLine,
  formatAge,
  formatPatientName,
  genderLabel,
  maritalLabel,
  rhesusLabel,
} from './patientLabels'

const TODAY = new Date('2026-07-04T10:00:00Z')

describe('formatPatientName — provisional identity (§7.1)', () => {
  it('a provisional record with no declared name shows the "non identifié" label', () => {
    expect(formatPatientName({ family: '', given: [], provisionalIdentity: true })).toBe(
      S.patient.provisionalIdentityName,
    )
  })

  it('a partial name on a provisional record is shown as entered (fallback only fills a blank)', () => {
    expect(formatPatientName({ family: 'Traoré', given: [], provisionalIdentity: true })).toBe('Traoré')
  })

  it('a nameless record that is NOT flagged stays blank — a raw sealed row is not a provisional identity', () => {
    // The exact contract slotConflicts relies on: an un-hydrated Dexie row has no family/given and
    // no `provisionalIdentity`, so the name is '' — never the "non identifié" label.
    expect(formatPatientName({ family: '', given: [] })).toBe('')
    expect(formatPatientName({} as unknown as Parameters<typeof formatPatientName>[0])).toBe('')
  })
})

describe('formatAge — i18n age label over the pure ageYears rule', () => {
  it('marks the age as estimated', () => {
    expect(formatAge('1994-05-02', false, TODAY)).toBe('32 ans')
    expect(formatAge('1990-07-01', true, TODAY)).toBe('~36 ans')
  })

  /** Every child under one showed "0 ans": a newborn of two weeks read like a baby of eleven months. */
  it("reads a child's age in days, then months, until two years", () => {
    expect(formatAge('2026-07-04', false, TODAY)).toBe('0 jour')
    expect(formatAge('2026-06-20', false, TODAY)).toBe('14 jours')
    expect(formatAge('2026-06-05', false, TODAY)).toBe('29 jours')
    expect(formatAge('2026-06-04', false, TODAY)).toBe('1 mois')
    expect(formatAge('2025-08-05', false, TODAY)).toBe('10 mois')
    expect(formatAge('2024-07-05', false, TODAY)).toBe('23 mois')
    expect(formatAge('2024-07-04', false, TODAY)).toBe('2 ans')
  })

  it('keeps an estimated birth date in years: its months would be made up', () => {
    expect(formatAge('2026-01-01', true, TODAY)).toBe('~0 an')
    expect(formatAge('2025-01-01', true, TODAY)).toBe('~1 an')
  })
})

describe('birthDateLabel — a birth date as it was known', () => {
  it('claims no precision it was not given', () => {
    const birth = { birthDate: '1993-07-01', birthDateRaw: '1993' } as const
    expect(birthDateLabel({ ...birth, birthDatePrecision: 'day' })).toBe('1 juil. 1993')
    expect(birthDateLabel({ ...birth, birthDatePrecision: 'year' })).toBe('1993')
  })

  it('turns an estimated age into the year it points to: the age as typed is wrong the year after', () => {
    const birth = {
      birthDate: '1993-03-12',
      birthDatePrecision: 'estimated-age',
      birthDateRaw: '~28 ans',
      birthDateEstimated: true,
    } as const
    expect(birthDateLabel(birth)).toBe('vers 1993')
    expect(birthLine(birth, TODAY)).toBe('vers 1993 (~33 ans)')
  })
})

describe('enum labels resolve to real text, never a raw code', () => {
  it('gender / marital / rhesus', () => {
    for (const g of ['female', 'male', 'other', 'unknown'] as const) {
      expect(genderLabel(g).trim()).not.toBe('')
      expect(genderLabel(g)).not.toBe(g)
    }
    for (const m of ['single', 'married', 'divorced', 'widowed', 'unknown'] as const) {
      expect(maritalLabel(m).trim()).not.toBe('')
      expect(maritalLabel(m)).not.toBe(m)
    }
    for (const r of ['positive', 'negative', 'unknown'] as const) {
      expect(rhesusLabel(r).trim()).not.toBe('')
      expect(rhesusLabel(r)).not.toBe(r)
    }
  })
})
