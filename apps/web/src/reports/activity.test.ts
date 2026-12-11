import { describe, expect, it } from 'vitest'
import { buildActivityReport } from './activity'

describe('buildActivityReport (RAP-01)', () => {
  it('counts visits by day, clinician and type, and averages wait from check-in to encounter open', () => {
    const report = buildActivityReport({
      siteName: 'Cabinet',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      encounters: [
        {
          id: 'enc-1',
          status: 'finished',
          periodStart: '2026-10-05',
          createdAt: '2026-10-05T09:20:00.000Z',
          practitionerId: 'dr-a',
          typeKey: 'Consultation générale',
        },
        {
          id: 'enc-2',
          status: 'finished',
          periodStart: '2026-10-05',
          createdAt: '2026-10-05T10:00:00.000Z',
          practitionerId: 'dr-b',
          typeKey: 'Suivi',
        },
        {
          id: 'enc-3',
          status: 'cancelled',
          periodStart: '2026-10-06',
          createdAt: '2026-10-06T09:00:00.000Z',
          practitionerId: 'dr-a',
          typeKey: 'X',
        },
        {
          id: 'enc-out',
          status: 'finished',
          periodStart: '2026-09-01',
          createdAt: '2026-09-01T09:00:00.000Z',
          practitionerId: 'dr-a',
          typeKey: 'X',
        },
      ],
      appointments: [
        {
          id: 'a1',
          status: 'completed',
          scheduledStart: '2026-10-05T09:00:00',
          checkedInAt: '2026-10-05T09:05:00.000Z',
          practitionerId: 'dr-a',
          appointmentType: 'consultation',
          encounterId: 'enc-1',
        },
        {
          id: 'a2',
          status: 'completed',
          scheduledStart: '2026-10-05T09:30:00',
          checkedInAt: '2026-10-05T09:40:00.000Z',
          practitionerId: 'dr-b',
          appointmentType: 'follow-up',
          encounterId: 'enc-2',
        },
        {
          id: 'a3',
          status: 'no-show',
          scheduledStart: '2026-10-07T11:00:00',
          practitionerId: 'dr-a',
          appointmentType: 'consultation',
        },
        // Completed without check-in — not in wait sample.
        {
          id: 'a4',
          status: 'completed',
          scheduledStart: '2026-10-08T11:00:00',
          practitionerId: 'dr-a',
          encounterId: 'enc-orphan',
        },
      ],
      unavailabilities: [
        {
          practitionerId: 'dr-a',
          start: '2026-10-10T00:00:00',
          end: '2026-10-12T00:00:00',
          reason: 'leave',
        },
        {
          practitionerId: 'dr-b',
          start: '2026-09-01T00:00:00',
          end: '2026-09-02T00:00:00',
          reason: 'training',
        },
      ],
    })

    expect(report.visitTotal).toBe(2)
    expect(report.byDay).toEqual([{ key: '2026-10-05', count: 2 }])
    expect(report.byClinician).toEqual([
      { key: 'dr-a', count: 1 },
      { key: 'dr-b', count: 1 },
    ])
    expect(report.byType).toEqual([
      { key: 'consultation', count: 1 },
      { key: 'follow-up', count: 1 },
    ])
    // 15 min + 20 min → 18 rounded mean
    expect(report.averageWaitMinutes).toBe(18)
    expect(report.waitSampleSize).toBe(2)
    expect(report.waitEligible).toBe(2)
    expect(report.noShowCount).toBe(1)
    expect(report.staffAbsenceWindows).toBe(1)
    expect(report.staffAbsencesByReason).toEqual([{ key: 'leave', count: 1 }])
  })

  it('attributes a visit without performers to the linked appointment clinician, else unassigned', () => {
    const report = buildActivityReport({
      siteName: 'Cabinet',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      encounters: [
        {
          id: 'enc-a',
          status: 'in-progress',
          periodStart: '2026-10-02T00:00:00',
          createdAt: '2026-10-02T08:00:00.000Z',
          typeKey: 'Vitals',
        },
        {
          id: 'enc-b',
          status: 'finished',
          periodStart: '2026-10-03',
          createdAt: '2026-10-03T08:00:00.000Z',
          typeKey: 'Vitals',
        },
      ],
      appointments: [
        {
          id: 'a1',
          status: 'checked-in',
          scheduledStart: '2026-10-02T08:00:00',
          practitionerId: 'nurse-1',
          appointmentType: 'prevention',
          encounterId: 'enc-a',
        },
      ],
      unavailabilities: [],
    })

    expect(report.byClinician).toEqual([
      { key: 'nurse-1', count: 1 },
      { key: 'unassigned', count: 1 },
    ])
    expect(report.byType).toEqual([
      { key: 'prevention', count: 1 },
      { key: 'Vitals', count: 1 },
    ])
    expect(report.averageWaitMinutes).toBeNull()
    expect(report.waitSampleSize).toBe(0)
  })

  it('counts appointments by how they were booked, and no-shows over the visits that were due', () => {
    const appointment = (
      id: string,
      status: 'booked' | 'checked-in' | 'completed' | 'cancelled' | 'no-show',
      origin?: 'desk' | 'online' | 'account',
      scheduledStart = '2026-10-05T09:00:00',
    ) => ({ id, status, scheduledStart, ...(origin ? { origin } : {}) })
    const report = buildActivityReport({
      siteName: 'Cabinet',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      encounters: [],
      appointments: [
        appointment('a1', 'completed', 'online'),
        appointment('a2', 'no-show', 'online'),
        appointment('a3', 'completed'),
        appointment('a4', 'checked-in', 'desk'),
        appointment('a5', 'booked', 'account'),
        appointment('a6', 'cancelled', 'online'),
        appointment('a7', 'no-show', 'online', '2026-11-02T09:00:00'),
      ],
      unavailabilities: [],
    })
    // Missing origin → desk; cancelled rows are not counted as booked.
    expect(report.byOrigin).toEqual([
      { key: 'desk', count: 2 },
      { key: 'online', count: 2 },
      { key: 'account', count: 1 },
    ])
    // Due: a1–a4; a5 still ahead, a6 cancelled, a7 outside period.
    expect(report.attendanceDue).toBe(4)
    expect(report.noShowCount).toBe(1)
    expect(report.noShowPercent).toBe(25)
  })

  it('gives no no-show rate when no visit was due', () => {
    const report = buildActivityReport({
      siteName: 'Cabinet',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      encounters: [],
      appointments: [{ id: 'a1', status: 'booked', scheduledStart: '2026-10-05T09:00:00' }],
      unavailabilities: [],
    })
    expect(report.attendanceDue).toBe(0)
    expect(report.noShowPercent).toBeNull()
  })
})
