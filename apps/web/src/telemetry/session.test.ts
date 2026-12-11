// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { onTelemetryEvent, type TelemetryEvent } from '@/core/observability'
import { SINGLETON, type TelemetrySessionSingleton } from '@kenelafia/domain/identity'
import { markCleanExit, openTelemetrySession, resetTelemetrySessionGuard } from './session'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string
let events: TelemetryEvent[]
let off: () => void

beforeEach(() => {
  resetTelemetrySessionGuard()
  dbName = `test-telemetry-session-${dbCounter++}`
  db = openDb(dbName)
  events = []
  off = onTelemetryEvent((e) => events.push(e))
})
afterEach(async () => {
  off()
  db.close()
  await Dexie.delete(dbName)
})

async function previousSession(over: Partial<TelemetrySessionSingleton>): Promise<void> {
  await db.singletons.put({
    key: SINGLETON.telemetrySession,
    startedAt: '2026-07-18T08:00:00.000Z',
    lastHeartbeatAt: '2026-07-18T08:00:00.500Z',
    cleanExit: false,
    ...over,
  } satisfies TelemetrySessionSingleton)
}

describe('tab session', () => {
  it('reports a start on a first ever boot, and no restart', async () => {
    await openTelemetrySession(db)
    expect(events.map((e) => e.code)).toContain('app.start')
    expect(events.map((e) => e.code)).not.toContain('app.unclean_restart')
  })

  it('says nothing about a restart when the previous session exited cleanly', async () => {
    await previousSession({ cleanExit: true })
    await openTelemetrySession(db)
    expect(events.map((e) => e.code)).not.toContain('app.unclean_restart')
  })

  /** Unclean restart: previous session never said goodbye (`cleanExit` still false). */
  it('reports an unclean restart when the previous session never said goodbye', async () => {
    await previousSession({ cleanExit: false })
    await openTelemetrySession(db)
    const restart = events.find((e) => e.code === 'app.unclean_restart')
    expect(restart).toBeDefined()
    // Died half a second in: startup crash vs long-run — different bucket.
    expect(restart?.duration).toBe('lt1s')
  })

  /** One outage counted once: boot overwrites the session and consumes the flag. */
  it('counts one outage once, but two successive outages twice', async () => {
    await previousSession({ cleanExit: false })
    await openTelemetrySession(db)
    expect(events.filter((e) => e.code === 'app.unclean_restart')).toHaveLength(1)

    // Reopen with no clean exit in between → a second, genuine outage.
    resetTelemetrySessionGuard()
    await openTelemetrySession(db)
    expect(events.filter((e) => e.code === 'app.unclean_restart')).toHaveLength(2)

    // Now a clean close, then reopen → nothing more.
    await markCleanExit(db)
    resetTelemetrySessionGuard()
    await openTelemetrySession(db)
    expect(events.filter((e) => e.code === 'app.unclean_restart')).toHaveLength(2)
  })

  /** StrictMode double-invokes effects; without the guard, every boot is counted twice. */
  it('is idempotent within a single page load', async () => {
    await previousSession({ cleanExit: false })
    await openTelemetrySession(db)
    await openTelemetrySession(db)
    expect(events.filter((e) => e.code === 'app.start')).toHaveLength(1)
    expect(events.filter((e) => e.code === 'app.unclean_restart')).toHaveLength(1)
  })

  it('opens the new session as NOT clean, so a crash right now is still caught', async () => {
    await openTelemetrySession(db)
    const row = (await db.singletons.get(SINGLETON.telemetrySession)) as TelemetrySessionSingleton
    expect(row.cleanExit).toBe(false)
    await markCleanExit(db)
    const closed = (await db.singletons.get(SINGLETON.telemetrySession)) as TelemetrySessionSingleton
    expect(closed.cleanExit).toBe(true)
  })
})

describe('heartbeat', () => {
  it('stops beating once its database is closed, instead of failing into it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const rejections: unknown[] = []
    const onRejection = (event: PromiseRejectionEvent) => rejections.push(event.reason)
    window.addEventListener('unhandledrejection', onRejection)
    try {
      await openTelemetrySession(db)
      db.close()
      vi.advanceTimersByTime(3 * 60_000)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(rejections).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      window.removeEventListener('unhandledrejection', onRejection)
      vi.useRealTimers()
      await db.open()
    }
  })
})
