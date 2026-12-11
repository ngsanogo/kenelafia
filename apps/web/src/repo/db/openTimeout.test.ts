import { describe, expect, it, vi } from 'vitest'
import { openDb, openDbWithTimeout, DbOpenTimeoutError, DB_OPEN_TIMEOUT_MS } from './schema'

describe('openDbWithTimeout', () => {
  it('resolves when open completes before the timeout', async () => {
    const db = openDb(`open-ok-${Date.now()}`)
    await openDbWithTimeout(db, 5_000)
    expect(db.isOpen()).toBe(true)
    db.close()
  })

  it('rejects with DbOpenTimeoutError when open never settles', async () => {
    const db = openDb(`open-hang-${Date.now()}`)
    // Force open() to hang: stub with a never-resolving promise.
    vi.spyOn(db, 'open').mockReturnValue(new Promise(() => {}) as ReturnType<typeof db.open>)
    await expect(openDbWithTimeout(db, 30)).rejects.toBeInstanceOf(DbOpenTimeoutError)
    expect(DB_OPEN_TIMEOUT_MS).toBeGreaterThan(0)
  })
})
