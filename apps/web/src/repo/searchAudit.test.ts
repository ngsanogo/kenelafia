import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { createSearchAuditSink } from './searchAudit'
import type { AccessActor } from './accessLog'
import type { KeyProvider } from './keyProvider'

/**
 * Pins that every `search` actually emits an audit event — not just that `search` exists in the
 * audit vocabulary. An unlogged search leaves no trace of who browsed which identities.
 */

let db: KenelafiaDB
let dbName: string
let counter = 0

/** A workstation with no encryption key. */
const noKey: KeyProvider = { getDek: () => undefined }
const actor: AccessActor = {
  siteId: 'site-1',
  userId: 'u1',
  userName: 'Dr Test',
  deviceId: 'd1',
  role: 'Physician',
}

beforeEach(() => {
  dbName = `test-searchaudit-${counter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('search audit sink', () => {
  it('records that a search happened', async () => {
    const sink = createSearchAuditSink(db, actor, noKey)
    sink.record()
    await settle()

    const rows = await db.accessLog.toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0].action).toBe('search')
    expect(rows[0].targetType).toBe('Patient')
  })

  it('never stores the query — a search string is itself patient data', async () => {
    const sink = createSearchAuditSink(db, actor, noKey)
    sink.record()
    await settle()
    // The sink's signature takes no query, so nothing in the row can carry one.
    expect(JSON.stringify(await db.accessLog.toArray())).not.toContain('DIARRA')
    expect(await db.accessLog.toArray()).toHaveLength(1)
  })

  /** Pins that a burst of keystrokes coalesces into a single audit event. */
  it('coalesces a burst of keystrokes into a single event', async () => {
    let now = 1_000_000
    const sink = createSearchAuditSink(db, actor, noKey, () => now)
    for (let i = 0; i < 12; i++) {
      sink.record()
      now += 200
    }
    await settle()
    expect(await db.accessLog.count()).toBe(1)
  })

  it('records a NEW event once the burst window has passed', async () => {
    let now = 1_000_000
    const sink = createSearchAuditSink(db, actor, noKey, () => now)
    sink.record()
    now += 61_000
    sink.record()
    await settle()
    expect(await db.accessLog.count()).toBe(2)
  })

  it('forgets its burst state on reset, so a new session is traced from its first search', async () => {
    const now = 1_000_000
    const sink = createSearchAuditSink(db, actor, noKey, () => now)
    sink.record()
    sink.reset()
    sink.record()
    await settle()
    expect(await db.accessLog.count()).toBe(2)
  })
})
