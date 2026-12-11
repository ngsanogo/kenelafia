import {
  TELEMETRY_PUSH_MAX_COUNTERS,
  isRole,
  TELEMETRY_NONE,
  type TelemetryCounterWire,
  type TelemetryCountersResponse,
  type TelemetryEstablishmentCounter,
  type TelemetrySafetyRuleSummary,
} from '@kenelafia/api-contract'
import type { KenelafiaDB } from '@/repo/db/schema'
import { reportEvent } from '@/core/observability'
import { todayLocalIso } from '@/core/clock'
import type { TelemetryRow } from '@/telemetry/row'
import { purgeOldTelemetry } from '@/telemetry/store'
import { createSyncFetch, SyncHttpError, type SyncClientOptions } from './config'

/**
 * Push aggregated counters (no cursor — server merges with GREATEST; replay is a no-op). Best-effort:
 * must never block clinical sync.
 */

/** Rows changed within this window are considered worth re-sending. */
const RESEND_RECENT_DAYS = 2

function toWireCounter(row: TelemetryRow): TelemetryCounterWire {
  return {
    epoch: row.epoch,
    day: row.day,
    code: row.code,
    module: row.module,
    // The role is SELF-DECLARED and validated server-side against the closed union. A row whose
    // role is not a known role (a legacy value, a hand-edited store) degrades to the sentinel
    // rather than getting the whole batch rejected: one odd row must not silence a workstation.
    role: isRole(row.role) ? row.role : TELEMETRY_NONE,
    errorName: row.errorName,
    duration: row.duration,
    navigation: row.navigation,
    rule: row.rule ?? TELEMETRY_NONE,
    appVersion: row.appVersion,
    engine: row.engine,
    count: row.count,
  }
}

function sinceDay(days: number, today = todayLocalIso()): string {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

/** Only recent days — older monotonic rows need not ride every sync on a thin link. */
export async function pushTelemetry(db: KenelafiaDB, opts: SyncClientOptions = {}): Promise<number> {
  const rows = await db.telemetry
    .where('day')
    .aboveOrEqual(sinceDay(RESEND_RECENT_DAYS))
    .limit(TELEMETRY_PUSH_MAX_COUNTERS)
    .toArray()

  if (rows.length === 0) return 0

  const syncFetch = createSyncFetch(opts)
  const res = await syncFetch('/api/v1/sync/telemetry', {
    method: 'POST',
    body: JSON.stringify({ counters: rows.map(toWireCounter) }),
  })
  if (!res.ok) throw new SyncHttpError(res.status, 'telemetry_push_failed')
  return rows.length
}

/**
 * Record push failure as a local counter (audit uses catch-and-flag in syncNow; telemetry must not
 * disappear). Purge runs here so the 30-day retention promise is enforced each cycle.
 */
export async function pushTelemetrySafely(
  db: KenelafiaDB,
  opts: SyncClientOptions = {},
): Promise<number> {
  // DPIA R9 — purge old rows each cycle; best-effort, never blocks clinical path.
  try {
    await purgeOldTelemetry(db)
  } catch {
    /* local IndexedDB hiccup — next cycle retries */
  }
  try {
    return await pushTelemetry(db, opts)
  } catch (err) {
    reportEvent('telemetry.push_failed', {
      errorName: err instanceof Error ? err.name : undefined,
    })
    return 0
  }
}

/** One establishment-wide counter row, already grouped by the server — the contract's wire shape. */
export type EstablishmentCounter = TelemetryEstablishmentCounter

/**
 * Establishment-wide counters (`admin:sync` read); write path stays open to every workstation.
 */
export async function fetchEstablishmentTelemetry(
  opts: SyncClientOptions = {},
): Promise<EstablishmentCounter[]> {
  return (await readEstablishmentTelemetry(opts)).counters ?? []
}

/**
 * The facility's prescription alerts per rule over 30 days (`admin:sync` read, the same route).
 * A server older than the rule dimension sends none: the list is empty, as on a quiet facility.
 */
export async function fetchPrescriptionAlertRates(
  opts: SyncClientOptions = {},
): Promise<TelemetrySafetyRuleSummary[]> {
  return (await readEstablishmentTelemetry(opts)).safetyRules ?? []
}

async function readEstablishmentTelemetry(
  opts: SyncClientOptions,
): Promise<Partial<TelemetryCountersResponse>> {
  const syncFetch = createSyncFetch(opts)
  const res = await syncFetch('/api/v1/sync/telemetry')
  if (!res.ok) throw new SyncHttpError(res.status, 'telemetry_fetch_failed')
  return (await res.json()) as Partial<TelemetryCountersResponse>
}
