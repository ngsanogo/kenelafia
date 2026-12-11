import { describe, expect, it } from 'vitest'
import { APPOINTMENT_DURATION_CHOICES } from './appointmentSlot'
import {
  APPOINTMENT_TYPES,
  DEFAULT_APPOINTMENT_TYPE_ID,
  appointmentTypeDefaultMinutes,
  getAppointmentType,
} from './appointmentType'

describe('appointment type catalog', () => {
  it('has unique, non-empty ids', () => {
    const ids = APPOINTMENT_TYPES.map((t) => t.id)
    expect(new Set(ids).size, 'ids are unique').toBe(ids.length)
    for (const t of APPOINTMENT_TYPES) {
      expect(t.id.trim(), 'id non-empty').not.toBe('')
    }
  })

  it('the default type id is a real catalog entry', () => {
    expect(getAppointmentType(DEFAULT_APPOINTMENT_TYPE_ID)).toBeDefined()
  })

  it('every default duration is a real duration-picker choice (a type can never blank the picker)', () => {
    for (const t of APPOINTMENT_TYPES) {
      expect(APPOINTMENT_DURATION_CHOICES, `${t.id} default ${t.defaultMinutes}`).toContain(
        t.defaultMinutes,
      )
    }
  })
})

describe('appointment type helpers', () => {
  it('getAppointmentType resolves a known id and rejects the rest', () => {
    expect(getAppointmentType('consultation')?.id).toBe('consultation')
    expect(getAppointmentType('does-not-exist')).toBeUndefined()
    expect(getAppointmentType(undefined)).toBeUndefined()
  })

  it('appointmentTypeDefaultMinutes: a number for a known id, undefined otherwise (caller falls back)', () => {
    expect(typeof appointmentTypeDefaultMinutes('procedure')).toBe('number')
    expect(appointmentTypeDefaultMinutes('nope')).toBeUndefined()
    expect(appointmentTypeDefaultMinutes(undefined)).toBeUndefined()
  })
})
