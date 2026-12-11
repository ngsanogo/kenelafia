import type { PoolClient } from 'pg'
import { TELEMETRY_NONE, type TelemetryCounterWire } from '@kenelafia/api-contract'

/**
 * Server-side ingestion of workstation telemetry counters.
 *
 * Kept out of `app.ts` so the two rules that are easy to get wrong — the clock window and the
 * monotonic merge — can be tested as plain functions rather than through HTTP.
 */

/** Counters older than this are dropped. Telemetry expires; the audit log does not. */
export const TELEMETRY_RETENTION_DAYS = 90

/**
 * How far a workstation's calendar day may sit from the server's.
 *
 * The past window is wide (a workstation that has been offline for months must still be able to
 * hand over what it saw). The future window is narrow: it only has to absorb a timezone offset
 * and a little clock skew.
 */
export const TELEMETRY_MAX_PAST_DAYS = 400
export const TELEMETRY_MAX_FUTURE_DAYS = 2

function dayOnly(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function shiftDays(from: Date, days: number): Date {
  const d = new Date(from.getTime())
  d.setUTCDate(d.getUTCDate() + days)
  return d
}

/**
 * Accept a workstation's day only if it is plausible against the SERVER's clock.
 *
 * The wall clock of a low-end workstation is not trustworthy — it is exactly why this project
 * orders writes with an HLC rather than with timestamps. Left unchecked, a workstation whose
 * clock reads 2030 writes a row the "older than 90 days" purge would NEVER delete: permanent
 * litter, growing forever, in a table whose whole justification is that it expires.
 *
 * Rejecting rather than clamping: a clamped row would silently claim to be about a day it is not,
 * and a wrong number is worse than a missing one.
 */
export function isPlausibleTelemetryDay(day: string, now: Date): boolean {
  const oldest = dayOnly(shiftDays(now, -TELEMETRY_MAX_PAST_DAYS))
  const newest = dayOnly(shiftDays(now, TELEMETRY_MAX_FUTURE_DAYS))
  return day >= oldest && day <= newest
}

/**
 * Merge one batch of counters.
 *
 * `GREATEST` rather than `+`: a workstation re-sends the SAME running total, not a delta, so a
 * replayed or duplicated batch must be a no-op. Within one `epoch` the local counter only ever
 * grows, which is what makes the merge both idempotent and self-healing — a push lost to a flaky
 * link is repaired by the next one, with no cursor to keep in sync.
 *
 * Rows whose day is implausible are skipped, and the caller is told how many, so "we accepted
 * fewer than you sent" is never silent.
 */
export async function upsertTelemetryCounters(
  client: PoolClient,
  siteId: string,
  deviceId: string,
  counters: readonly TelemetryCounterWire[],
  now: Date,
): Promise<{ accepted: number; skipped: number }> {
  let accepted = 0
  let skipped = 0

  for (const c of counters) {
    if (!isPlausibleTelemetryDay(c.day, now)) {
      skipped++
      continue
    }
    await client.query(
      `INSERT INTO client_telemetry
         (site_id, device_id, epoch, day, code, module, role, error_name,
          duration, navigation, app_version, engine, rule, count, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
       ON CONFLICT (site_id, device_id, epoch, day, code, module, role, error_name,
                    duration, navigation, app_version, engine, rule)
       DO UPDATE SET count = GREATEST(client_telemetry.count, EXCLUDED.count),
                     updated_at = now()`,
      [
        siteId,
        deviceId,
        c.epoch,
        c.day,
        c.code,
        c.module,
        c.role,
        c.errorName,
        c.duration,
        c.navigation,
        c.appVersion,
        c.engine,
        c.rule ?? TELEMETRY_NONE,
        c.count,
      ],
    )
    accepted++
  }

  return { accepted, skipped }
}

/**
 * Drop counters past the retention window.
 *
 * There is no scheduler in this deployment — no cron container, no `pg_cron`. The only precedent
 * for row retention is `purgeExpiredPlatformSessions`, called opportunistically from a route, so
 * that is the pattern used here. Promising a retention window with nothing to enforce it would be
 * a promise nothing keeps.
 */
export async function purgeOldTelemetry(client: PoolClient, now: Date): Promise<number> {
  const cutoff = dayOnly(shiftDays(now, -TELEMETRY_RETENTION_DAYS))
  const res = await client.query('DELETE FROM client_telemetry WHERE day < $1', [cutoff])
  return res.rowCount ?? 0
}
