import { describe, expect, it } from 'vitest'
import type { AppointmentStatus } from './entities'
import { mayCheckIn, mayMarkNoShow } from './appointmentActs'

const at = (status: AppointmentStatus, scheduledStart: string) => ({ status, scheduledStart })

describe('mayCheckIn — the desk marks a patient arrived on the day of their visit', () => {
  it('allows a booked appointment of today, early or late in the day', () => {
    expect(mayCheckIn(at('booked', '2026-10-14T08:00:00'), '2026-10-14')).toBe(true)
    expect(mayCheckIn(at('booked', '2026-10-14T23:45:00'), '2026-10-14')).toBe(true)
  })

  it('refuses a visit of another day, ahead or behind', () => {
    expect(mayCheckIn(at('booked', '2026-10-15T09:00:00'), '2026-10-14')).toBe(false)
    expect(mayCheckIn(at('booked', '2026-10-13T09:00:00'), '2026-10-14')).toBe(false)
  })

  it('refuses a patient already arrived, seen, cancelled or marked absent', () => {
    for (const status of ['checked-in', 'completed', 'cancelled', 'no-show'] as const) {
      expect(mayCheckIn(at(status, '2026-10-14T09:00:00'), '2026-10-14')).toBe(false)
    }
  })
})

describe('mayMarkNoShow — only a booked visit whose time has come can be missed', () => {
  it('allows a booked visit whose start has passed, from the minute it starts', () => {
    expect(mayMarkNoShow(at('booked', '2026-10-14T09:00:00'), '2026-10-14T10:00:00')).toBe(true)
    expect(mayMarkNoShow(at('booked', '2026-10-14T10:00:00'), '2026-10-14T10:00:00')).toBe(true)
    expect(mayMarkNoShow(at('booked', '2026-10-01T09:00:00'), '2026-10-14T10:00:00')).toBe(true)
  })

  it('refuses a visit still to come', () => {
    expect(mayMarkNoShow(at('booked', '2026-10-14T10:01:00'), '2026-10-14T10:00:00')).toBe(false)
  })

  it('refuses a patient checked in: they came', () => {
    expect(mayMarkNoShow(at('checked-in', '2026-10-14T09:00:00'), '2026-10-14T10:00:00')).toBe(false)
  })

  it('refuses a visit already over, cancelled or already marked absent', () => {
    for (const status of ['completed', 'cancelled', 'no-show'] as const) {
      expect(mayMarkNoShow(at(status, '2026-10-14T09:00:00'), '2026-10-14T10:00:00')).toBe(false)
    }
  })

  it('reads a legacy UTC stamp as the wall clock it was written in', () => {
    expect(mayMarkNoShow(at('booked', '2026-10-14T09:00:00.000Z'), '2026-10-14T10:00:00')).toBe(true)
  })
})
