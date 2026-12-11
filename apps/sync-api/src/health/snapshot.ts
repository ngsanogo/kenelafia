/**
 * Shared system-health cache for `/health` and `/ready`. One module-level cache so two probes
 * cannot disagree within the TTL. A few seconds of staleness is fine; probing disk and object
 * storage on every poll would turn monitoring into load.
 */
import type pg from 'pg'
import { collectSystemHealth } from './probes.js'

const HEALTH_SNAPSHOT_TTL_MS = 10_000
let healthSnapshot: { at: number; value: Awaited<ReturnType<typeof collectSystemHealth>> } | null = null

/** Drop the cache between tests that change the environment. */
export function resetHealthSnapshotForTests(): void {
  healthSnapshot = null
}

export async function systemHealthSnapshot(
  pool: pg.Pool,
): Promise<Awaited<ReturnType<typeof collectSystemHealth>>> {
  const now = Date.now()
  if (healthSnapshot && now - healthSnapshot.at < HEALTH_SNAPSHOT_TTL_MS) return healthSnapshot.value
  const value = await collectSystemHealth(pool)
  healthSnapshot = { at: now, value }
  return value
}
