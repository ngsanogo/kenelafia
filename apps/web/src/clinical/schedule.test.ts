import { describe, expect, it } from 'vitest'
import { nextVisitRank, resolveSchedule, suggestNextVisitDate, visitWindowWarning } from './schedule'
import { SCHEDULE_FANC4 } from './cpnContent'

describe('schedule', () => {
  it('FANC4 by default without site config', () => {
    expect(resolveSchedule(null)).toEqual(SCHEDULE_FANC4)
  })

  it('WHO8 when configured', () => {
    expect(resolveSchedule({ cpnSchedule: 'WHO8' }).length).toBe(8)
  })

  it('next visit = CPN2 after CPN1', () => {
    const next = suggestNextVisitDate('2026-01-01', 'CPN1', SCHEDULE_FANC4)
    expect(next).toBe('2026-07-02') // 26 SA × 7 days from 2026-01-01
  })

  it('visit window warning', () => {
    const entry = SCHEDULE_FANC4[1]
    expect(visitWindowWarning(entry, 20)).toEqual({
      kind: 'early',
      saWeeks: 20,
      saMin: entry.saMin,
      saMax: entry.saMax,
    })
  })
})

describe('nextVisitRank — the rank after the visits already done', () => {
  const rank = (done: string[]) => nextVisitRank(SCHEDULE_FANC4, done)?.code

  it('a first recorded visit is the first rank', () => {
    expect(rank([])).toBe('CPN1')
  })

  it('after CPN1 and CPN2, the next is CPN3 — not CPN1 again', () => {
    expect(rank(['CPN1', 'CPN2'])).toBe('CPN3')
  })

  it('follows the highest rank done, even with a gap', () => {
    expect(rank(['CPN1', 'CPN3'])).toBe('CPN4')
  })

  it('stays on the last rank once all are done, and ignores codes of no rank', () => {
    expect(rank(['CPN1', 'CPN2', 'CPN3', 'CPN4'])).toBe('CPN4')
    expect(rank(['MG', 'PALU'])).toBe('CPN1')
  })
})
