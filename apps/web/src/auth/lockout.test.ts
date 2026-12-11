import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import {
  lockDurationMs,
  lockoutStatus,
  afterFailure,
  afterSuccess,
  recordFailure,
  recordSuccess,
  getLockout,
  FREE_ATTEMPTS,
  LOCK_BASE_MS,
  LOCK_MAX_MS,
} from './lockout'

describe('brute-force lockout (pure logic)', () => {
  it('no lock as long as failures stay below the threshold', () => {
    for (let n = 0; n <= FREE_ATTEMPTS; n++) expect(lockDurationMs(n)).toBe(0)
  })

  it('capped exponential backoff beyond the threshold', () => {
    expect(lockDurationMs(FREE_ATTEMPTS + 1)).toBe(LOCK_BASE_MS)
    expect(lockDurationMs(FREE_ATTEMPTS + 2)).toBe(LOCK_BASE_MS * 2)
    expect(lockDurationMs(FREE_ATTEMPTS + 3)).toBe(LOCK_BASE_MS * 4)
    expect(lockDurationMs(FREE_ATTEMPTS + 50)).toBe(LOCK_MAX_MS) // capped
  })

  it('afterFailure increments and sets the lock at the right time', () => {
    const now = 1_000_000
    let e = afterFailure(undefined, now)
    expect(e.failed).toBe(1)
    expect(e.lockedUntil).toBeUndefined() // below the threshold
    for (let i = 2; i <= FREE_ATTEMPTS; i++) e = afterFailure(e, now)
    expect(e.failed).toBe(FREE_ATTEMPTS)
    expect(e.lockedUntil).toBeUndefined()
    e = afterFailure(e, now) // crosses the threshold
    expect(e.failed).toBe(FREE_ATTEMPTS + 1)
    expect(e.lockedUntil).toBe(now + LOCK_BASE_MS)
  })

  it('lockoutStatus reflects the remaining time and releases at expiry', () => {
    const locked = { failed: FREE_ATTEMPTS + 1, lockedUntil: 5_000 }
    expect(lockoutStatus(locked, 4_000)).toEqual({
      locked: true,
      remainingMs: 1_000,
      failed: FREE_ATTEMPTS + 1,
    })
    expect(lockoutStatus(locked, 5_000).locked).toBe(false)
    expect(lockoutStatus(locked, 6_000).remainingMs).toBe(0)
    expect(lockoutStatus(undefined, 6_000)).toEqual({ locked: false, remainingMs: 0, failed: 0 })
  })

  it('afterSuccess resets the counter to zero', () => {
    expect(afterSuccess()).toEqual({ failed: 0 })
    expect(lockoutStatus(afterSuccess(), 9_999).locked).toBe(false)
  })
})

describe('lockout — Dexie persistence (survives a reload)', () => {
  let dbCounter = 0
  let db: KenelafiaDB
  let dbName: string
  beforeEach(() => {
    dbName = `test-lockout-${dbCounter++}`
    db = openDb(dbName)
  })
  afterEach(async () => {
    db.close()
    await Dexie.delete(dbName)
  })

  it('failures accumulate per user and a success resets', async () => {
    const now = 1_000_000
    for (let i = 0; i < FREE_ATTEMPTS; i++) await recordFailure(db, 'u-1', now)
    let st = await recordFailure(db, 'u-1', now) // 6th failure → lock
    expect(st.locked).toBe(true)
    expect(st.remainingMs).toBe(LOCK_BASE_MS)
    // another user is not affected
    expect((await getLockout(db, 'u-2')) ?? { failed: 0 }).toEqual({ failed: 0 })
    // success → reset to zero
    await recordSuccess(db, 'u-1')
    st = lockoutStatus(await getLockout(db, 'u-1'), now)
    expect(st.locked).toBe(false)
    expect(st.failed).toBe(0)
  })
})
