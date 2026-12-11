import { describe, expect, it } from 'vitest'
import { buildActivityReport, type ActivityReport } from './activity'
import { publishActivityReport } from './activityPublish'

function report(partial: Partial<ActivityReport>): ActivityReport {
  return {
    siteName: 'S',
    periodStart: '2026-10-01',
    periodEnd: '2026-10-31',
    visitTotal: 0,
    byDay: [],
    byClinician: [],
    byType: [],
    averageWaitMinutes: null,
    waitSampleSize: 0,
    waitEligible: 0,
    noShowCount: 0,
    attendanceDue: 0,
    noShowPercent: null,
    byOrigin: [],
    staffAbsencesByReason: [],
    staffAbsenceWindows: 0,
    ...partial,
  }
}

describe('publishActivityReport (small-count floor after filter combination)', () => {
  it('withholds a no-show rate over too few expected visits, and folds a rare booking channel', () => {
    const few = publishActivityReport(
      report({
        noShowCount: 1,
        attendanceDue: 3,
        noShowPercent: 33,
        byOrigin: [{ key: 'online', count: 3 }],
      }),
    )
    expect(few.noShowPercent).toBeNull()
    expect(few.byOrigin.rows).toEqual([])
    expect(few.anySuppressed).toBe(true)

    const enough = publishActivityReport(
      report({
        noShowCount: 6,
        attendanceDue: 40,
        noShowPercent: 15,
        byOrigin: [
          { key: 'desk', count: 25 },
          { key: 'online', count: 15 },
        ],
      }),
    )
    expect(enough.noShowPercent).toBe(15)
    expect(enough.byOrigin.rows).toEqual([
      { key: 'desk', count: 25 },
      { key: 'online', count: 15 },
    ])
  })

  it('rolls a one-visit clinician into "other" and withholds the totals that would isolate it', () => {
    const published = publishActivityReport(
      report({
        visitTotal: 12,
        byClinician: [
          { key: 'dr-a', count: 11 },
          { key: 'dr-b', count: 1 },
        ],
        byDay: [{ key: '2026-10-05', count: 12 }],
        noShowCount: 2,
      }),
    )
    // dr-b alone (1) is folded with dr-a: nobody can subtract their way to "1".
    expect(published.byClinician).toEqual({ rows: [], other: { count: 12 } })
    expect(published.noShowCount).toBeNull()
    expect(published.visitTotal).toBe(12)
    expect(published.anySuppressed).toBe(true)
  })

  it('is applied to the combined view: the same data over a narrow window is suppressed', () => {
    const month = buildActivityReport({
      siteName: 'S',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      encounters: Array.from({ length: 6 }, (_, i) => ({
        id: `e${i}`,
        status: 'finished' as const,
        periodStart: i < 5 ? '2026-10-05' : '2026-10-20',
        createdAt: '2026-10-05T09:00:00.000Z',
        practitionerId: 'dr-a',
        typeKey: 'consultation',
      })),
      appointments: [],
      unavailabilities: [],
    })
    expect(publishActivityReport(month).visitTotal).toBe(6)
    // The very same visits seen through a one-day window: one visit.
    const oneDay = buildActivityReport({
      siteName: 'S',
      periodStart: '2026-10-20',
      periodEnd: '2026-10-20',
      encounters: [
        {
          id: 'e5',
          status: 'finished',
          periodStart: '2026-10-20',
          createdAt: '2026-10-20T09:00:00.000Z',
          practitionerId: 'dr-a',
          typeKey: 'consultation',
        },
      ],
      appointments: [],
      unavailabilities: [],
    })
    const published = publishActivityReport(oneDay)
    expect(published.visitTotal).toBeNull()
    expect(published.byDay).toEqual({ rows: [], other: { belowFloor: true } })
    expect(published.byClinician).toEqual({ rows: [], other: { belowFloor: true } })
  })

  it('withholds an average wait computed from fewer than the floor', () => {
    const few = publishActivityReport(
      report({ visitTotal: 30, averageWaitMinutes: 14, waitSampleSize: 3, waitEligible: 30 }),
    )
    expect(few.averageWaitMinutes).toBeNull()
    expect(few.waitSampleSize).toBeNull()
    const enough = publishActivityReport(
      report({ visitTotal: 30, averageWaitMinutes: 14, waitSampleSize: 9, waitEligible: 30 }),
    )
    expect(enough.averageWaitMinutes).toBe(14)
  })

  it('publishes a large, clean report as it is', () => {
    const published = publishActivityReport(
      report({
        visitTotal: 40,
        byDay: [
          { key: 'a', count: 20 },
          { key: 'b', count: 20 },
        ],
        byClinician: [{ key: 'dr-a', count: 40 }],
      }),
    )
    expect(published.anySuppressed).toBe(false)
    expect(published.byDay.other).toBeNull()
    expect(published.visitTotal).toBe(40)
  })
})
