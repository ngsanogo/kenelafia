// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { EligibilitySubject } from '@kenelafia/domain/programs'
import type { FormItem } from '@kenelafia/domain/forms'
import { GENERAL_DIAGNOSIS_CONCEPT_CODE } from '@/clinical/diagnosisCatalogGeneral'
import { AnswerAudience, FieldRenderer } from './FieldRenderer'

/** Coded answers with an `offeredTo` are offered only to the patient the form is filled for. */
afterEach(cleanup)

const AT = new Date('2026-10-14T09:00:00.000Z')
const MAN: EligibilitySubject = { gender: 'male', birthDate: '1980-06-30' }
const WOMAN: EligibilitySubject = { gender: 'female', birthDate: '1980-06-30' }
const SURGERY: FormItem = {
  linkId: 'atcd-chirurgicaux-codes',
  type: 'field',
  conceptCode: 'atcd-chirurgicaux-codes',
}

function renderFor(subject: EligibilitySubject | null, item: FormItem, value?: unknown) {
  render(
    <AnswerAudience.Provider value={subject ? { subject, at: AT } : null}>
      <FieldRenderer item={item} value={value} onChange={() => {}} />
    </AnswerAudience.Provider>,
  )
}

describe('FieldRenderer — answers offered to the patient the form is for', () => {
  it('a man is not offered a caesarean or a myomectomy among past surgeries', () => {
    renderFor(MAN, SURGERY)
    expect(screen.getByRole('checkbox', { name: 'Appendicectomie' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Césarienne antérieure' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Myomectomie' })).toBeNull()
  })

  it('a woman is offered both', () => {
    renderFor(WOMAN, SURGERY)
    expect(screen.getByRole('checkbox', { name: 'Césarienne antérieure' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Myomectomie' })).toBeInTheDocument()
  })

  it('an answer already recorded stays visible, so it can be read and corrected', () => {
    renderFor(MAN, SURGERY, ['CESARIENNE_ANT'])
    expect(screen.getByRole('checkbox', { name: 'Césarienne antérieure' })).toBeChecked()
    expect(screen.queryByRole('checkbox', { name: 'Myomectomie' })).toBeNull()
  })

  it('without an audience every answer is offered', () => {
    renderFor(null, SURGERY)
    expect(screen.getByRole('checkbox', { name: 'Myomectomie' })).toBeInTheDocument()
  })

  describe('coded diagnoses', () => {
    const diagnosis = (conceptCode: string): FormItem => ({
      linkId: conceptCode,
      type: 'field',
      conceptCode,
    })
    const search = (text: string) => {
      const input = screen.getByRole('combobox')
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: text } })
      fireEvent.keyDown(input, { key: 'ArrowDown' })
    }

    it('a diagnosis offered to one sex only is not offered to the other', () => {
      Element.prototype.scrollIntoView = vi.fn()
      renderFor(MAN, diagnosis(GENERAL_DIAGNOSIS_CONCEPT_CODE), '')
      search('prostate')
      expect(
        screen.getByRole('option', { name: 'Hypertrophie bénigne de la prostate' }),
      ).toBeInTheDocument()
      search('salpingite')
      expect(screen.queryByRole('option', { name: /salpingite/ })).toBeNull()
      cleanup()

      renderFor(WOMAN, diagnosis(GENERAL_DIAGNOSIS_CONCEPT_CODE), '')
      search('salpingite')
      expect(
        screen.getByRole('option', { name: 'Infection génitale haute (salpingite)' }),
      ).toBeInTheDocument()
      search('prostate')
      expect(screen.queryByRole('option', { name: /prostate/ })).toBeNull()
    })

    it('a diagnosis already recorded stays listed, so it can be read and corrected', () => {
      Element.prototype.scrollIntoView = vi.fn()
      renderFor(MAN, diagnosis(GENERAL_DIAGNOSIS_CONCEPT_CODE), 'SALPINGITE')
      expect(screen.getByRole('combobox')).toHaveValue('Infection génitale haute (salpingite)')
      search('salpingite')
      expect(
        screen.getByRole('option', { name: 'Infection génitale haute (salpingite)' }),
      ).toBeInTheDocument()
    })
  })
})
