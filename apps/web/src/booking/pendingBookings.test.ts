import { describe, expect, it } from 'vitest'
import type { StaffBooking } from '@kenelafia/api-contract'
import {
  bookingPatientName,
  chartMismatches,
  confirmationCodeNote,
  findByConfirmationCode,
  normalizeConfirmationCode,
  pendingConflicts,
  pendingOnDay,
} from './pendingBookings'

function booking(id: string, practitionerId: string, start: string, end: string, code = 'ABCD2345') {
  return {
    id,
    practitionerId,
    start,
    end,
    confirmationCode: code,
    returning: false,
    smsReminders: false,
    identity: { family: 'Dembélé', given: 'Salimata', phone: '00 12 34 56' },
  } satisfies StaffBooking
}

const DR = 'dr-diallo'
const SF = 'sf-sidibe'
const at15 = booking('b1', DR, '2026-10-14T15:00:00', '2026-10-14T15:20:00', 'EFXFAB39')
const sfAt15 = booking('b2', SF, '2026-10-14T15:00:00', '2026-10-14T15:20:00', 'WTN8VDNQ')
const thursday = booking('b3', DR, '2026-10-15T09:15:00', '2026-10-15T09:35:00', 'A2EHF4LY')

describe('pendingConflicts — an online booking holds its clinician’s slot', () => {
  it('finds the booking a desk booking would double, for that clinician only', () => {
    const all = [thursday, sfAt15, at15]
    expect(pendingConflicts(all, DR, '2026-10-14T15:00:00', '2026-10-14T15:30:00')).toEqual([at15])
    expect(pendingConflicts(all, SF, '2026-10-14T15:10:00', '2026-10-14T15:40:00')).toEqual([sfAt15])
  })

  it('leaves a slot that only touches the booking, before or after', () => {
    expect(pendingConflicts([at15], DR, '2026-10-14T14:30:00', '2026-10-14T15:00:00')).toEqual([])
    expect(pendingConflicts([at15], DR, '2026-10-14T15:20:00', '2026-10-14T15:50:00')).toEqual([])
  })
})

describe('pendingOnDay', () => {
  it('keeps the day’s bookings, earliest first', () => {
    const late = booking('b4', DR, '2026-10-14T17:00:00', '2026-10-14T17:20:00')
    expect(pendingOnDay([late, thursday, at15], '2026-10-14')).toEqual([at15, late])
    expect(pendingOnDay([late, thursday, at15], '2026-10-16')).toEqual([])
  })
})

describe('confirmation codes as the desk types them', () => {
  it('ignores case, spaces and dashes', () => {
    expect(normalizeConfirmationCode(' efx-fab 39 ')).toBe('EFXFAB39')
    expect(findByConfirmationCode([at15, sfAt15], 'wtn8-vdnq')).toBe(sfAt15)
  })

  it('finds nothing for an unknown or empty code', () => {
    expect(findByConfirmationCode([at15], 'ZZZZ2222')).toBeUndefined()
    expect(findByConfirmationCode([at15], '  ')).toBeUndefined()
  })

  it('names the marker an attached booking leaves on its appointment', () => {
    expect(confirmationCodeNote('efx fab39')).toBe('online:EFXFAB39')
  })

  it('writes the patient’s name given name first, as typed online', () => {
    expect(bookingPatientName({ given: 'Salimata', family: 'Dembélé' })).toBe('Salimata Dembélé')
  })
})

describe('chartMismatches — a chart suggested on the family name alone', () => {
  const awaKeita = {
    given: ['Awa'],
    gender: 'female' as const,
    birthDate: '1985-03-02',
    birthDatePrecision: 'day' as const,
  }

  it('flags another given name', () => {
    expect(chartMismatches({ given: 'Race' }, awaKeita)).toEqual(['given'])
  })

  it('accepts the same given name, spelled with or without its accents and in any order', () => {
    expect(chartMismatches({ given: 'awa' }, awaKeita)).toEqual([])
    expect(
      chartMismatches({ given: 'Fatoumata Awa' }, { ...awaKeita, given: ['Awa', 'Fatoumata'] }),
    ).toEqual([])
  })

  it('flags a child booked by his mother against the mother’s chart: name, sex and birth date', () => {
    expect(
      chartMismatches(
        { given: 'Oumar', gender: 'male', birthDate: '2019-06-01' },
        { given: ['Adama'], gender: 'female', birthDate: '1988-01-01', birthDatePrecision: 'day' },
      ),
    ).toEqual(['given', 'gender', 'birthDate'])
  })

  it('compares only what the patient gave: a blank sex or birth date contradicts nothing', () => {
    expect(chartMismatches({ given: 'Awa', gender: 'unknown' }, awaKeita)).toEqual([])
    expect(
      chartMismatches({ given: 'Awa', gender: 'male' }, { ...awaKeita, gender: 'unknown' }),
    ).toEqual([])
  })

  it('compares a chart that knows only a year on the year', () => {
    const yearOnly = { ...awaKeita, birthDate: '1985-01-01', birthDatePrecision: 'year' as const }
    expect(chartMismatches({ given: 'Awa', birthDate: '1985-11-20' }, yearOnly)).toEqual([])
    expect(chartMismatches({ given: 'Awa', birthDate: '1986-11-20' }, yearOnly)).toEqual(['birthDate'])
    expect(chartMismatches({ given: 'Awa', birthDate: '1985-03-03' }, awaKeita)).toEqual(['birthDate'])
  })
})
