/**
 * Online breached-password check (HIBP k-anonymity range API).
 *
 * On credential writes that still see plaintext: fail-closed on a hit; fail-open only when the
 * network is unavailable (offline deny-list remains the floor). SHA-1 prefix only leaves the process.
 * Spec: https://haveibeenpwned.com/API/v3#PwnedPasswords
 */

import { createHash } from 'node:crypto'
import { isCommonBreachedPassword } from '@kenelafia/api-contract'

const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range/'
/** Bound the wait so a hung HIBP cannot stall enrollment. */
const HIBP_TIMEOUT_MS = 3_000

export type BreachedPasswordVerdict =
  { ok: true } | { ok: false; code: 'auth.password_breached'; reason: 'offline-list' | 'hibp' }

/** Injectable fetch for tests. Production uses global fetch. */
export type HibpFetch = typeof fetch

let hibpFetch: HibpFetch = globalThis.fetch.bind(globalThis)

/** Test-only: replace the HIBP transport. */
export function setHibpFetchForTests(fn: HibpFetch | null): void {
  hibpFetch = fn ?? globalThis.fetch.bind(globalThis)
}

function sha1UpperHex(password: string): string {
  return createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase()
}

/**
 * Whether `password` appears in the HIBP corpus. `null` = check could not run (timeout / network) —
 * callers treat that as unknown, not as a breach.
 */
export async function hibpRangeHit(password: string): Promise<boolean | null> {
  const digest = sha1UpperHex(password)
  const prefix = digest.slice(0, 5)
  const suffix = digest.slice(5)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HIBP_TIMEOUT_MS)
  try {
    const res = await hibpFetch(`${HIBP_RANGE_URL}${prefix}`, {
      headers: {
        // HIBP asks for a descriptive user agent.
        'User-Agent': 'Kenelafia-sync-api-breached-password-check',
        'Add-Padding': 'true',
      },
      signal: controller.signal,
    })
    if (!res.ok) return null
    const body = await res.text()
    for (const line of body.split('\n')) {
      const [hashSuffix] = line.trim().split(':')
      if (hashSuffix && hashSuffix.toUpperCase() === suffix) return true
    }
    return false
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function hibpEnabledInThisProcess(): boolean {
  // Vitest must not dial the public internet. Tests that exercise HIBP install a fake transport
  // via {@link setHibpFetchForTests} AND set KENELAFIA_HIBP=1.
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const env = proc?.env
  if (env?.['VITEST'] !== undefined && env['KENELAFIA_HIBP'] !== '1') return false
  return true
}

/**
 * Refuse a password on the offline deny-list, or (when HIBP answers) in the public corpus.
 * Network failure does not refuse — the offline list already ran.
 */
export async function assertPasswordNotBreached(password: string): Promise<BreachedPasswordVerdict> {
  if (isCommonBreachedPassword(password)) {
    return { ok: false, code: 'auth.password_breached', reason: 'offline-list' }
  }
  if (!hibpEnabledInThisProcess()) return { ok: true }
  const hit = await hibpRangeHit(password)
  if (hit === true) {
    return { ok: false, code: 'auth.password_breached', reason: 'hibp' }
  }
  return { ok: true }
}
