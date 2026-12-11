import { describe, expect, it } from 'vitest'
import { assessBackupRisk } from './backupRisk'

const NOW = '2026-07-16T12:00:00.000Z'
const daysAgo = (n: number): string => new Date(Date.parse(NOW) - n * 86_400_000).toISOString()

describe('assessBackupRisk — nothing to report', () => {
  it('everything is on the server: we STAY QUIET (the server has its own backup)', () => {
    expect(assessBackupRisk({ pendingChangeTimes: [], now: NOW })).toEqual({
      level: 'ok',
      atRiskCount: 0,
      atRiskDays: 0,
    })
  })

  it('same-day changes: normal, the sync will catch up', () => {
    const r = assessBackupRisk({ pendingChangeTimes: [daysAgo(0)], now: NOW })
    expect(r.level).toBe('ok')
    expect(r.atRiskCount).toBe(1) // exposed, but not worrying yet
  })

  it('a backup taken AFTER the changes protects them all', () => {
    const r = assessBackupRisk({
      pendingChangeTimes: [daysAgo(9), daysAgo(8)],
      lastBackupAt: daysAgo(7),
      now: NOW,
    })
    expect(r).toEqual({ level: 'ok', atRiskCount: 0, atRiskDays: 0 })
  })
})

describe('assessBackupRisk — work left exposed', () => {
  it('one day without a safety net: warning', () => {
    const r = assessBackupRisk({ pendingChangeTimes: [daysAgo(1)], now: NOW })
    expect(r.level).toBe('warn')
    expect(r.atRiskDays).toBe(1)
  })

  it('three days without a safety net: alert', () => {
    const r = assessBackupRisk({ pendingChangeTimes: [daysAgo(3)], now: NOW })
    expect(r.level).toBe('danger')
    expect(r.atRiskDays).toBe(3)
  })

  it('counts ONLY what escapes both the server AND the backup', () => {
    // Backup 2 days ago: the two earlier changes are in it, the two later ones are not.
    const r = assessBackupRisk({
      pendingChangeTimes: [daysAgo(5), daysAgo(4), daysAgo(1), daysAgo(0)],
      lastBackupAt: daysAgo(2),
      now: NOW,
    })
    expect(r.atRiskCount).toBe(2)
    expect(r.atRiskSince).toBe(daysAgo(1))
    expect(r.level).toBe('warn')
  })

  it('age is measured from the OLDEST exposed change, whatever order they arrive in', () => {
    const r = assessBackupRisk({
      pendingChangeTimes: [daysAgo(0), daysAgo(4), daysAgo(2)],
      now: NOW,
    })
    expect(r.atRiskSince).toBe(daysAgo(4))
    expect(r.atRiskDays).toBe(4)
    expect(r.level).toBe('danger')
    expect(r.atRiskCount).toBe(3)
  })

  it('never backed up: everything unsynced is exposed', () => {
    const r = assessBackupRisk({ pendingChangeTimes: [daysAgo(6), daysAgo(2)], now: NOW })
    expect(r.atRiskCount).toBe(2)
    expect(r.level).toBe('danger')
  })

  it('an unreadable clock does not cry wolf (0 days, no alert)', () => {
    const r = assessBackupRisk({ pendingChangeTimes: ['pas-une-date'], now: NOW })
    expect(r.atRiskDays).toBe(0)
    expect(r.level).toBe('ok')
  })
})
