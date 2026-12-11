import { describe, expect, it } from 'vitest'
import { buildCareCalendar } from './careCalendar'
import { SCHEDULE_FANC4 } from './cpnContent'

describe('buildCareCalendar', () => {
  it('includes the target CPN visits and ultrasound scans', () => {
    const cal = buildCareCalendar('2026-01-01', SCHEDULE_FANC4, [], '2026-04-01T10:00:00Z')
    expect(cal.some((m) => m.code === 'CPN1')).toBe(true)
    expect(cal.some((m) => m.code === 'ECHO12')).toBe(true)
    expect(cal.some((m) => m.kind === 'echo')).toBe(true)
  })
})
