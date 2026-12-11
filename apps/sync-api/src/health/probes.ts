import { readFile, statfs } from 'node:fs/promises'
import type pg from 'pg'
import type { ComponentHealth, ComponentState, SystemHealthResponse } from '@kenelafia/api-contract'
import { checkDb } from '../db/db.js'
import { checkStorage } from '../storage/s3.js'
import { backupMaxAgeSeconds, backupStatusPath, diskMinFreeRatio, diskMonitorPath } from '../config.js'
import { VERSION } from '../version.js'

/**
 * Shared infrastructure probes for System Status and `/metrics`. Fail-closed: on any doubt
 * (unreadable file, bad heartbeat, unreachable disk) answer `down`, never throw or guess `up`.
 */

interface BackupHeartbeat {
  epochSeconds?: unknown
  completedAt?: unknown
}

/** Unix seconds from a heartbeat, or throw so the caller fails closed. */
function resolveHeartbeatEpoch(parsed: BackupHeartbeat): number {
  if (typeof parsed.epochSeconds === 'number' && Number.isFinite(parsed.epochSeconds)) {
    return parsed.epochSeconds
  }
  if (typeof parsed.completedAt === 'string') {
    const ms = Date.parse(parsed.completedAt)
    if (!Number.isNaN(ms)) return Math.floor(ms / 1000)
  }
  throw new Error('backup heartbeat carries no usable timestamp')
}

/**
 * Last complete backup from the sidecar heartbeat (DB + attachments, `infra/scripts/backup-all.sh`).
 * `disabled` = no path configured; `down` = missing/bad/stale (no `ageSeconds` ⇒ never);
 * `up` = within max age.
 */
export async function probeBackup(nowMs: number = Date.now()): Promise<ComponentHealth> {
  const path = backupStatusPath()
  if (!path) return { name: 'backup', state: 'disabled' }

  let epochSeconds: number
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as BackupHeartbeat
    epochSeconds = resolveHeartbeatEpoch(parsed)
  } catch {
    // Omit ageSeconds so the UI can say "never", not a bogus duration.
    return { name: 'backup', state: 'down' }
  }

  const ageSeconds = Math.max(0, Math.floor(nowMs / 1000 - epochSeconds))
  const state: ComponentState = ageSeconds <= backupMaxAgeSeconds() ? 'up' : 'down'
  return { name: 'backup', state, ageSeconds }
}

/**
 * Free space on the monitored filesystem. Unreadable path → `down` (never ignore).
 * Uses `bavail` (writable by an unprivileged process), not `bfree`.
 */
export async function probeDisk(): Promise<ComponentHealth> {
  const path = diskMonitorPath()
  try {
    const stats = await statfs(path)
    const totalBytes = stats.blocks * stats.bsize
    const freeBytes = stats.bavail * stats.bsize
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
      return { name: 'disk', state: 'down' }
    }
    const state: ComponentState = freeBytes / totalBytes >= diskMinFreeRatio() ? 'up' : 'down'
    return { name: 'disk', state, freeBytes, totalBytes }
  } catch {
    return { name: 'disk', state: 'down' }
  }
}

/**
 * Full infrastructure snapshot (no patient data). `nowMs` is injectable for tests.
 * `degraded` iff any component is `down`; `disabled` does not degrade the whole status.
 */
export async function collectSystemHealth(
  pool: pg.Pool,
  nowMs: number = Date.now(),
): Promise<SystemHealthResponse> {
  const dbStartedAt = Date.now()
  const dbUp = await checkDb(pool)
  const database: ComponentHealth = {
    name: 'database',
    state: dbUp ? 'up' : 'down',
    latencyMs: Date.now() - dbStartedAt,
  }

  const storageStartedAt = Date.now()
  const storageState = await checkStorage()
  const storage: ComponentHealth = {
    name: 'storage',
    state: storageState,
    // Omit latency when disabled — a 0 ms figure would look like a successful probe.
    ...(storageState === 'disabled' ? {} : { latencyMs: Date.now() - storageStartedAt }),
  }

  const [backup, disk] = await Promise.all([probeBackup(nowMs), probeDisk()])

  const components: ComponentHealth[] = [database, storage, backup, disk]
  const status: SystemHealthResponse['status'] = components.every((c) => c.state !== 'down')
    ? 'ok'
    : 'degraded'

  return {
    status,
    version: VERSION,
    serverTime: new Date(nowMs).toISOString(),
    components,
    backupMaxAgeSeconds: backupMaxAgeSeconds(),
  }
}
