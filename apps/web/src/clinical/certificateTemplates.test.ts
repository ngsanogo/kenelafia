import { describe, expect, it } from 'vitest'
import {
  emptyFieldsFor,
  InvalidCertificateFieldsError,
  validateCertificateFields,
} from './certificateTemplates'

describe('certificate templates', () => {
  it('accepts a valid sick-leave range', () => {
    expect(
      validateCertificateFields('sick-leave', {
        templateId: 'sick-leave',
        startDate: '2026-07-21',
        endDate: '2026-07-25',
      }),
    ).toEqual({
      templateId: 'sick-leave',
      startDate: '2026-07-21',
      endDate: '2026-07-25',
      partial: undefined,
      reasonNote: undefined,
    })
  })

  it('refuses endDate before startDate', () => {
    expect(() =>
      validateCertificateFields('sick-leave', {
        templateId: 'sick-leave',
        startDate: '2026-07-25',
        endDate: '2026-07-21',
      }),
    ).toThrow(InvalidCertificateFieldsError)
  })

  it('requires restrictions when fitness is fit-with-restrictions', () => {
    expect(() =>
      validateCertificateFields('fitness', {
        templateId: 'fitness',
        examinedOn: '2026-07-21',
        conclusion: 'fit-with-restrictions',
      }),
    ).toThrow(InvalidCertificateFieldsError)
  })

  it('accepts attendance with optional times', () => {
    expect(
      validateCertificateFields('attendance', {
        templateId: 'attendance',
        presenceDate: '2026-07-21',
        timeFrom: '09:00',
        timeTo: '11:30',
      }),
    ).toMatchObject({ presenceDate: '2026-07-21', timeFrom: '09:00', timeTo: '11:30' })
  })

  it('emptyFieldsFor matches the template id', () => {
    expect(emptyFieldsFor('sick-leave').templateId).toBe('sick-leave')
    expect(emptyFieldsFor('attendance').templateId).toBe('attendance')
    expect(emptyFieldsFor('fitness').templateId).toBe('fitness')
  })
})
