import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isStoragePressured,
  refreshStorageEstimate,
  requestPersistentStorage,
  storagePressure,
  STORAGE_ABSOLUTE_FLOOR,
  STORAGE_WARN_RATIO,
  type StorageStatus,
} from './persist'

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubNavigator(storage: unknown): void {
  vi.stubGlobal('navigator', storage === undefined ? {} : { storage })
}

describe('requestPersistentStorage', () => {
  it('reports unsupported without touching estimate when persist() is absent', async () => {
    stubNavigator({})
    const status = await requestPersistentStorage()
    expect(status).toEqual({ supported: false, persisted: false })
  })

  it('returns persisted:true WITHOUT calling persist() when already persisted', async () => {
    const persist = vi.fn(() => Promise.resolve(false))
    const persisted = vi.fn(() => Promise.resolve(true))
    const estimate = vi.fn(() => Promise.resolve({ usage: 10, quota: 100 }))
    stubNavigator({ persist, persisted, estimate })

    const status = await requestPersistentStorage()

    expect(persist).not.toHaveBeenCalled()
    expect(status).toEqual({ supported: true, persisted: true, usage: 10, quota: 100 })
  })

  it('calls persist() and reports its true result, populating usage/quota from estimate()', async () => {
    const persist = vi.fn(() => Promise.resolve(true))
    const persisted = vi.fn(() => Promise.resolve(false))
    const estimate = vi.fn(() => Promise.resolve({ usage: 123, quota: 456 }))
    stubNavigator({ persist, persisted, estimate })

    const status = await requestPersistentStorage()

    expect(persist).toHaveBeenCalledTimes(1)
    expect(status).toEqual({ supported: true, persisted: true, usage: 123, quota: 456 })
  })

  it('reports persisted:false when persist() resolves false', async () => {
    const persist = vi.fn(() => Promise.resolve(false))
    const persisted = vi.fn(() => Promise.resolve(false))
    stubNavigator({ persist, persisted })

    const status = await requestPersistentStorage()

    expect(persist).toHaveBeenCalledTimes(1)
    expect(status).toEqual({ supported: true, persisted: false })
  })

  it('fails closed to {supported:true, persisted:false} when persisted() throws', async () => {
    const persist = vi.fn(() => Promise.resolve(true))
    const persisted = vi.fn(() => Promise.reject(new Error('locked WebView')))
    stubNavigator({ persist, persisted })

    await expect(requestPersistentStorage()).resolves.toEqual({ supported: true, persisted: false })
  })

  it('fails closed to {supported:true, persisted:false} when persist() throws', async () => {
    const persist = vi.fn(() => Promise.reject(new Error('MDM profile blocks persistence')))
    const persisted = vi.fn(() => Promise.resolve(false))
    stubNavigator({ persist, persisted })

    await expect(requestPersistentStorage()).resolves.toEqual({ supported: true, persisted: false })
  })
})

describe('storagePressure', () => {
  it('is null when the status itself is null', () => {
    expect(storagePressure(null)).toBeNull()
  })

  it('is null when usage is undefined', () => {
    expect(storagePressure({ supported: true, persisted: true, quota: 100 })).toBeNull()
  })

  it('is null when quota is undefined', () => {
    expect(storagePressure({ supported: true, persisted: true, usage: 100 })).toBeNull()
  })

  it('is null when quota is zero (avoids a divide-by-zero false 0% alert)', () => {
    expect(storagePressure({ supported: true, persisted: true, usage: 0, quota: 0 })).toBeNull()
  })

  it('computes ratio = usage/quota and freeBytes = quota-usage for a concrete estimate', () => {
    const p = storagePressure({ supported: true, persisted: true, usage: 900, quota: 1000 })
    expect(p).toEqual({ ratio: 0.9, freeBytes: 100 })
  })
})

describe('isStoragePressured constants', () => {
  it('pins STORAGE_WARN_RATIO to 0.85', () => {
    expect(STORAGE_WARN_RATIO).toBe(0.85)
  })

  it('pins STORAGE_ABSOLUTE_FLOOR to 50 MiB', () => {
    expect(STORAGE_ABSOLUTE_FLOOR).toBe(50 * 1024 * 1024)
    expect(STORAGE_ABSOLUTE_FLOOR).toBe(52_428_800)
  })
})

describe('isStoragePressured', () => {
  it('is false when the pressure is null', () => {
    expect(isStoragePressured(null)).toBe(false)
  })

  it('is true at exactly the warn ratio 0.85 (with ample free bytes)', () => {
    expect(isStoragePressured({ ratio: 0.85, freeBytes: 150_000_000 })).toBe(true)
  })

  it('is true when freeBytes is below the 50 MiB floor even though the ratio is low', () => {
    expect(isStoragePressured({ ratio: 0.01, freeBytes: 50 * 1024 * 1024 - 1 })).toBe(true)
  })

  it('is false just below the ratio threshold with free bytes at the floor', () => {
    expect(isStoragePressured({ ratio: 0.84, freeBytes: 50 * 1024 * 1024 })).toBe(false)
  })
})

describe('refreshStorageEstimate', () => {
  it('updates usage/quota while preserving the prior persisted flag', async () => {
    const estimate = vi.fn(() => Promise.resolve({ usage: 500, quota: 1000 }))
    stubNavigator({ estimate })
    const prev: StorageStatus = { supported: true, persisted: true, usage: 1, quota: 2 }

    const next = await refreshStorageEstimate(prev)

    expect(next).toEqual({ supported: true, persisted: true, usage: 500, quota: 1000 })
  })

  it('returns the previous status unchanged when estimate() is unavailable', async () => {
    stubNavigator({})
    const prev: StorageStatus = { supported: true, persisted: false, usage: 7, quota: 42 }

    const next = await refreshStorageEstimate(prev)

    expect(next).toBe(prev)
  })

  it('derives a fresh base from persisted() when there is no prior status', async () => {
    const estimate = vi.fn(() => Promise.resolve({ usage: 8, quota: 64 }))
    const persisted = vi.fn(() => Promise.resolve(false))
    stubNavigator({ estimate, persisted })

    const next = await refreshStorageEstimate(null)

    expect(next).toEqual({ supported: true, persisted: false, usage: 8, quota: 64 })
  })
})
