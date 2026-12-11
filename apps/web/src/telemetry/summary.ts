import type { KenelafiaDB } from '@/repo/db/schema'
import { todayLocalIso } from '@/core/clock'
import { listTelemetry as listRows } from './store'

/** Turns raw counters into the handful of numbers the stability panel shows. */

export interface TelemetryRowSummary {
  /** Every counter in the window, before any grouping — 0 means "nothing measured yet". */
  total: number
  crashes: number
  uncleanRestarts: number
  reloads: number
  /** Hard sync failures only — success / applied / completed codes must never land here. */
  syncFailures: number
  /** Soft-degraded sync cycles (`sync.partial`). */
  syncPartials: number
  slowScreens: number
  dropped: number
  topErrors: { label: string; count: number }[]
  topModules: { label: string; count: number }[]
}

/** Days shown by the panel. */
const STABILITY_WINDOW_DAYS = 7

/**
 * Hard sync-failure codes. Explicit list (not `startsWith('sync.')`) so success never inflates the tile.
 * Mirrors `packages/api-contract/src/telemetry.ts`.
 */
export const SYNC_FAILURE_CODES = new Set([
  'sync.push_failed',
  'sync.pull_failed',
  'sync.forbidden',
  'sync.schema_incompatible',
  'sync.attachment_failed',
])

function since(days: number, today = todayLocalIso()): string {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

function topBy(
  rows: { count: number }[],
  label: (r: never) => string,
  limit = 5,
): { label: string; count: number }[] {
  const totals = new Map<string, number>()
  for (const r of rows) {
    const key = label(r as never)
    totals.set(key, (totals.get(key) ?? 0) + r.count)
  }
  return [...totals.entries()]
    .map(([l, count]) => ({ label: l, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
}

export async function listTelemetry(
  db: KenelafiaDB,
  windowDays = STABILITY_WINDOW_DAYS,
): Promise<TelemetryRowSummary> {
  const rows = await listRows(db, since(windowDays))
  const sum = (pred: (c: string) => boolean): number =>
    rows.filter((r) => pred(r.code)).reduce((n, r) => n + r.count, 0)

  const errorRows = rows.filter((r) => r.code.startsWith('error.') && r.errorName !== '-')
  const moduleRows = rows.filter((r) => r.code === 'module.opened' && r.module !== '-')

  return {
    total: rows.reduce((n, r) => n + r.count, 0),
    crashes: sum((c) => c.startsWith('error.')),
    uncleanRestarts: sum((c) => c === 'app.unclean_restart'),
    reloads: sum((c) => c === 'app.reload_requested'),
    syncFailures: sum((c) => SYNC_FAILURE_CODES.has(c)),
    syncPartials: sum((c) => c === 'sync.partial'),
    slowScreens: sum((c) => c === 'perf.screen_slow'),
    dropped: sum((c) => c === 'telemetry.dropped'),
    topErrors: topBy(errorRows, (r: { errorName: string }) => r.errorName),
    topModules: topBy(moduleRows, (r: { module: string }) => r.module),
  }
}
