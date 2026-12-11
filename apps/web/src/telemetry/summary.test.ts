import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import type { TelemetryEvent } from '@/core/observability'
import { recordTelemetry, resetTelemetryEpochCache } from './store'
import { listTelemetry, SYNC_FAILURE_CODES } from './summary'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string

function ev(over: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return { code: 'module.opened', at: '2026-08-15T10:00:00.000Z', ...over }
}

beforeEach(() => {
  resetTelemetryEpochCache()
  dbName = `test-telemetry-summary-${dbCounter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('listTelemetry summary (stability)', () => {
  it('does not count sync.completed / sync.applied as sync failures', async () => {
    await recordTelemetry(db, ev({ code: 'sync.completed' }))
    await recordTelemetry(db, ev({ code: 'sync.completed' }))
    await recordTelemetry(db, ev({ code: 'sync.applied' }))
    await recordTelemetry(db, ev({ code: 'sync.partial' }))
    await recordTelemetry(db, ev({ code: 'sync.push_failed', errorName: 'NetworkError' }))

    const summary = await listTelemetry(db)
    expect(summary.syncFailures).toBe(1)
    expect(summary.syncPartials).toBe(1)
    expect(summary.total).toBeGreaterThanOrEqual(5)
  })

  it('counts every hard sync-failure code in the closed set', async () => {
    for (const code of SYNC_FAILURE_CODES) {
      await recordTelemetry(db, ev({ code: code as TelemetryEvent['code'] }))
    }
    const summary = await listTelemetry(db)
    expect(summary.syncFailures).toBe(SYNC_FAILURE_CODES.size)
    expect(summary.syncPartials).toBe(0)
  })

  it('treats a sync-only success week as zero hard failures', async () => {
    for (let i = 0; i < 10; i++) {
      await recordTelemetry(db, ev({ code: 'sync.completed' }))
    }
    const summary = await listTelemetry(db)
    expect(summary.syncFailures).toBe(0)
    expect(summary.crashes + summary.uncleanRestarts + summary.syncFailures).toBe(0)
  })
})
