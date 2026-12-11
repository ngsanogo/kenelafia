/**
 * Storage persistence, for ITP survival on iPad.
 * `navigator.storage.persist()` protects IndexedDB from automatic browser eviction (crucial on iPad
 * Safari: without persistence + PWA install, ITP may purge data after ~7 days inactivity). Request at
 * startup.
 */

export interface StorageStatus {
  supported: boolean
  persisted: boolean
  usage?: number
  quota?: number
}

export async function requestPersistentStorage(): Promise<StorageStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return { supported: false, persisted: false }
  }
  // Persistence is a hardening (anti-eviction), not a prerequisite for offline operation. A
  // denial/error (locked WebView, MDM profile) must never fail startup → capture everything and
  // simply report "not persistent".
  try {
    const already = (await navigator.storage.persisted?.()) ?? false
    const persisted = already || (await navigator.storage.persist())
    const status: StorageStatus = { supported: true, persisted }
    if (navigator.storage.estimate) {
      const est = await navigator.storage.estimate()
      status.usage = est.usage
      status.quota = est.quota
    }
    return status
  } catch {
    return { supported: true, persisted: false }
  }
}

/**
 * Refreshes only usage/quota estimate (lightweight, for saturation monitoring) without re-requesting
 * persistence — therefore no risk of re-prompting the user. Preserves the rest of prior state.
 */
export async function refreshStorageEstimate(prev: StorageStatus | null): Promise<StorageStatus | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return prev
  try {
    const est = await navigator.storage.estimate()
    const base: StorageStatus = prev ?? {
      supported: true,
      persisted: (await navigator.storage.persisted?.()) ?? false,
    }
    return { ...base, usage: est.usage, quota: est.quota }
  } catch {
    return prev
  }
}

/** Relative fill threshold above which we alert the caregiver (before write failure). */
export const STORAGE_WARN_RATIO = 0.85
/**
 * Absolute free-space floor (50 MB). Needed because on iOS Safari quota is not a hard cap: a low
 * ratio can hide genuinely insufficient disk space.
 */
export const STORAGE_ABSOLUTE_FLOOR = 50 * 1024 * 1024

export interface StoragePressure {
  ratio: number
  freeBytes: number
}

/** Derived storage pressure (ratio + free bytes). `null` if estimate unavailable — never a false 0% alert. */
export function storagePressure(status: StorageStatus | null): StoragePressure | null {
  if (status?.usage == null || status.quota == null || status.quota <= 0) return null
  return { ratio: status.usage / status.quota, freeBytes: status.quota - status.usage }
}

/** True if storage is nearly full (high ratio OR absolute free space too low). */
export function isStoragePressured(p: StoragePressure | null): boolean {
  return p != null && (p.ratio >= STORAGE_WARN_RATIO || p.freeBytes < STORAGE_ABSOLUTE_FLOOR)
}
