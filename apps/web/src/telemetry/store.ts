import { TELEMETRY_NONE } from '@kenelafia/api-contract'
import type { TelemetryEvent } from '@/core/observability'
import { todayLocalIso } from '@/core/clock'
import { newUuid } from '@/core/ids'
import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type TelemetryEpochSingleton } from '@kenelafia/domain/identity'
import { APP_VERSION } from '@/app/appVersion'
import { browserEngine, telemetryKey, type TelemetryKeyParts, type TelemetryRow } from './row'

/**
 * Local aggregation of telemetry counters.
 *
 * ⚠️ NOT ENCRYPTED: no DEK at boot / before login / migration — the moments that matter
 * (`app.unclean_restart`, login crash). PHI protection is structural (closed unions, sweeps), not sealing.
 * Absent from `ENTITY_READ_PERMISSION` so counters write with no session; the screen gates with `admin:sync`.
 */

/** Distinct rows a single local day may create. Beyond it, we count what we drop. */
export const TELEMETRY_MAX_ROWS_PER_DAY = 400

/** Local retention. Short by design, unlike the audit log which is permanent. */
const TELEMETRY_RETENTION_DAYS = 30

let epochCache: string | null = null

/**
 * Store generation. Without it, server merge `count = GREATEST(old, new)` masks activity after a
 * local purge (counter restarts at zero until it beats its historical max).
 */
export async function telemetryEpoch(db: KenelafiaDB): Promise<string> {
  if (epochCache !== null) return epochCache
  const existing = (await db.singletons.get(SINGLETON.telemetryEpoch)) as
    TelemetryEpochSingleton | undefined
  if (existing) {
    epochCache = existing.epoch
    return epochCache
  }
  const epoch = newUuid()
  await db.singletons.put({ key: SINGLETON.telemetryEpoch, epoch } satisfies TelemetryEpochSingleton)
  epochCache = epoch
  return epoch
}

/** Test seam: the cache would otherwise leak a previous database's epoch across suites. */
export function resetTelemetryEpochCache(): void {
  epochCache = null
}

function rowFrom(ev: TelemetryEvent, epoch: string, day: string): TelemetryRow {
  const parts: TelemetryKeyParts = {
    epoch,
    day,
    code: ev.code,
    module: ev.module ?? TELEMETRY_NONE,
    role: ev.role ?? TELEMETRY_NONE,
    errorName: ev.errorName ?? TELEMETRY_NONE,
    duration: ev.duration ?? TELEMETRY_NONE,
    navigation: ev.navigation ?? TELEMETRY_NONE,
    rule: ev.rule ?? TELEMETRY_NONE,
    appVersion: APP_VERSION,
    engine: typeof navigator === 'undefined' ? 'other-0' : browserEngine(navigator.userAgent),
  }
  return { ...parts, key: telemetryKey(parts), count: 0 }
}

/**
 * Record one event. Whole read-modify-write in one Dexie transaction — multi-tab PWA increments
 * the same row; get-then-put outside a tx silently loses counts.
 */
export async function recordTelemetry(db: KenelafiaDB, ev: TelemetryEvent): Promise<void> {
  const epoch = await telemetryEpoch(db)
  const day = todayLocalIso()
  const fresh = rowFrom(ev, epoch, day)

  await db.transaction('rw', db.telemetry, async () => {
    const existing = await db.telemetry.get(fresh.key)
    if (existing) {
      await db.telemetry.put({ ...existing, count: existing.count + 1 })
      return
    }
    // Cap is per day; overflow counted via `telemetry.dropped` (single row, always writable).
    const today = await db.telemetry.where('day').equals(day).count()
    if (today >= TELEMETRY_MAX_ROWS_PER_DAY && ev.code !== 'telemetry.dropped') {
      const dropped = rowFrom({ code: 'telemetry.dropped', at: ev.at }, epoch, day)
      const prev = await db.telemetry.get(dropped.key)
      await db.telemetry.put({ ...dropped, count: (prev?.count ?? 0) + 1 })
      return
    }
    await db.telemetry.put({ ...fresh, count: 1 })
  })
}

/** Drop counters older than the retention window. */
export async function purgeOldTelemetry(db: KenelafiaDB, today = todayLocalIso()): Promise<number> {
  const cutoff = new Date(`${today}T00:00:00Z`)
  cutoff.setUTCDate(cutoff.getUTCDate() - TELEMETRY_RETENTION_DAYS)
  const oldest = cutoff.toISOString().slice(0, 10)
  return db.telemetry.where('day').below(oldest).delete()
}

/** Counters for the screen, most recent day first. */
export async function listTelemetry(db: KenelafiaDB, sinceDay?: string): Promise<TelemetryRow[]> {
  const rows = sinceDay
    ? await db.telemetry.where('day').aboveOrEqual(sinceDay).toArray()
    : await db.telemetry.toArray()
  return rows.sort((a, b) => (a.day === b.day ? b.count - a.count : b.day.localeCompare(a.day)))
}
