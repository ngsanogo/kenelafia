import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import type { TelemetryEvent } from '@/core/observability'
import {
  TELEMETRY_MAX_ROWS_PER_DAY,
  listTelemetry,
  purgeOldTelemetry,
  recordTelemetry,
  resetTelemetryEpochCache,
  telemetryEpoch,
} from './store'
import { browserEngine, durationBucket, telemetryKey } from './row'
import { installTelemetry, uninstallTelemetry } from './install'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string

function ev(over: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return { code: 'module.opened', at: '2026-07-18T10:00:00.000Z', ...over }
}

beforeEach(() => {
  resetTelemetryEpochCache()
  dbName = `test-telemetry-${dbCounter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('aggregation', () => {
  it('folds identical events into ONE row instead of logging each', async () => {
    for (let i = 0; i < 50; i++) {
      await recordTelemetry(db, ev({ module: 'prescription', role: 'Physician' }))
    }
    const rows = await listTelemetry(db)
    expect(rows).toHaveLength(1)
    expect(rows[0].count).toBe(50)
  })

  it('separates rows that differ by any single dimension', async () => {
    await recordTelemetry(db, ev({ module: 'prescription', role: 'Physician' }))
    await recordTelemetry(db, ev({ module: 'agenda', role: 'Physician' }))
    await recordTelemetry(db, ev({ module: 'prescription', role: 'Nurse' }))
    expect(await listTelemetry(db)).toHaveLength(3)
  })

  /** Absent dimensions use `'-'` so IndexedDB still indexes the row (most crashes have no module). */
  it('stores and finds rows whose dimensions are absent', async () => {
    await recordTelemetry(db, ev({ code: 'app.unclean_restart', duration: 'lt1s' }))
    const rows = await listTelemetry(db)
    expect(rows).toHaveLength(1)
    expect(rows[0].module).toBe('-')
    expect(rows[0].role).toBe('-')
    expect(await db.telemetry.where('day').equals(rows[0].day).count()).toBe(1)
  })

  it('counts the alerts of two rules apart, and the rows without a rule as before', async () => {
    const alert = (rule?: TelemetryEvent['rule']) =>
      ev({ code: 'prescription.safety_overridden', role: 'Physician', rule })
    await recordTelemetry(db, alert('allergy-class'))
    await recordTelemetry(db, alert('interaction'))
    await recordTelemetry(db, alert('allergy-class'))
    const rows = await listTelemetry(db)
    expect(rows.map((r) => [r.rule, r.count]).sort()).toEqual([
      ['allergy-class', 2],
      ['interaction', 1],
    ])
  })

  /**
   * A counter stored before the rule existed has no rule in its key. A row with no rule must keep
   * that key, or the same counter would start again at zero beside the old one, and the server,
   * which keeps the larger of two totals, would never see it grow again.
   */
  it('keeps the key of a row without a rule, so a stored count goes on growing', async () => {
    const parts = {
      epoch: 'e1',
      day: '2026-07-18',
      code: 'module.opened' as const,
      module: 'patients' as const,
      role: 'Physician',
      errorName: '-' as const,
      duration: '-' as const,
      navigation: '-' as const,
      appVersion: '0.1.0',
      engine: 'chromium-142',
    }
    const before = 'e1|2026-07-18|module.opened|patients|Physician|-|-|-|0.1.0|chromium-142'
    expect(telemetryKey(parts)).toBe(before)
    expect(telemetryKey({ ...parts, rule: '-' })).toBe(before)
    expect(telemetryKey({ ...parts, rule: 'interaction' })).toBe(`${before}|interaction`)
  })

  it('keeps one epoch for the lifetime of the store', async () => {
    const first = await telemetryEpoch(db)
    resetTelemetryEpochCache()
    expect(await telemetryEpoch(db)).toBe(first)
  })
})

describe('daily cap', () => {
  /** Cap is per day; overflow is counted as `telemetry.dropped`. */
  it('stops creating rows past the cap and counts what it drops', async () => {
    for (let i = 0; i < TELEMETRY_MAX_ROWS_PER_DAY + 5; i++) {
      await recordTelemetry(db, ev({ code: 'error.boundary', role: `R${i}` }))
    }
    const rows = await listTelemetry(db)
    const dropped = rows.find((r) => r.code === 'telemetry.dropped')
    expect(rows.filter((r) => r.code !== 'telemetry.dropped').length).toBeLessThanOrEqual(
      TELEMETRY_MAX_ROWS_PER_DAY,
    )
    expect(dropped?.count).toBeGreaterThan(0)
  })

  /** Existing keys keep incrementing past the cap; only new keys stop. */
  it('still increments an EXISTING row once the cap is reached', async () => {
    for (let i = 0; i < TELEMETRY_MAX_ROWS_PER_DAY + 5; i++) {
      await recordTelemetry(db, ev({ code: 'error.boundary', role: `R${i}` }))
    }
    const before = (await listTelemetry(db)).find((r) => r.role === 'R0')?.count ?? 0
    expect(before).toBe(1)
    await recordTelemetry(db, ev({ code: 'error.boundary', role: 'R0' }))
    expect((await listTelemetry(db)).find((r) => r.role === 'R0')?.count).toBe(before + 1)
  })
})

describe('retention', () => {
  it('drops counters older than the window and keeps recent ones', async () => {
    await db.telemetry.bulkPut([
      { ...seed('2026-01-01'), count: 3 },
      { ...seed('2026-07-18'), count: 7 },
    ])
    const removed = await purgeOldTelemetry(db, '2026-07-18')
    expect(removed).toBe(1)
    const rows = await listTelemetry(db)
    expect(rows).toHaveLength(1)
    expect(rows[0].day).toBe('2026-07-18')
  })
})

describe('retention at app start', () => {
  it('installTelemetry deletes counters past the window, even on a workstation that never syncs', async () => {
    await db.telemetry.bulkPut([{ ...seed('2000-01-01'), count: 3 }])
    await installTelemetry(db)
    uninstallTelemetry()
    expect((await listTelemetry(db)).some((r) => r.day === '2000-01-01')).toBe(false)
  })
})

function seed(day: string) {
  const parts = {
    epoch: 'e1',
    day,
    code: 'module.opened' as const,
    module: 'patients' as const,
    role: 'Physician',
    errorName: '-' as const,
    duration: '-' as const,
    navigation: '-' as const,
    appVersion: '0.1.0',
    engine: 'chromium-142',
  }
  return { ...parts, key: telemetryKey(parts) }
}

describe('browserEngine', () => {
  /** Most-specific probe wins (Samsung/Edge claim Chrome; iOS browsers claim Safari). */
  it('buckets the engine and never keeps the raw user-agent', () => {
    expect(
      browserEngine(
        'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 SamsungBrowser/14.2 Chrome/87 Safari/537.36',
      ),
    ).toBe('samsung-14')
    expect(browserEngine('Mozilla/5.0 (X11; Linux) Chrome/142.0.0.0 Safari/537.36')).toBe('chromium-142')
    expect(browserEngine('Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/131.0')).toBe('firefox-131')
    expect(browserEngine('Mozilla/5.0 (iPhone) Version/17.2 Mobile/15E148 Safari/604.1')).toBe(
      'webkit-17',
    )
    expect(browserEngine('curl/8.4.0')).toBe('other-0')
  })

  it('does not carry a device name through, even when the ROM puts one there', () => {
    const ua = 'Mozilla/5.0 (Linux; Android 9; TECNO-KC2 Build/PPR1) Chrome/87.0.4280.101 Safari/537'
    expect(browserEngine(ua)).toBe('chromium-87')
    expect(browserEngine(ua)).not.toContain('TECNO')
  })
})

describe('durationBucket', () => {
  it('buckets rather than storing a raw millisecond count', () => {
    expect(durationBucket(0)).toBe('lt1s')
    expect(durationBucket(999)).toBe('lt1s')
    expect(durationBucket(1000)).toBe('1to3s')
    expect(durationBucket(9999)).toBe('3to10s')
    expect(durationBucket(10_000)).toBe('gte10s')
  })
})
