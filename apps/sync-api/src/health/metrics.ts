import type { ComponentHealth, SystemHealthResponse } from '@kenelafia/api-contract'
import { authSignalSamples } from '../auth/authSignals.js'

/**
 * Prometheus text exposition of the same snapshot System Status shows (no patient or per-site data).
 * Content type: `PROMETHEUS_CONTENT_TYPE`.
 */

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8'

type MetricType = 'gauge' | 'counter'

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}

function formatValue(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (Number.isInteger(value)) return String(value)
  return String(Number(value.toFixed(6)))
}

function labels(pairs: Record<string, string>): string {
  const parts = Object.entries(pairs).map(([k, v]) => `${k}="${escapeLabelValue(v)}"`)
  return parts.length ? `{${parts.join(',')}}` : ''
}

class Exposition {
  private readonly lines: string[] = []

  family(
    name: string,
    type: MetricType,
    help: string,
    samples: { labels?: Record<string, string>; value: number }[],
  ): void {
    if (samples.length === 0) return
    this.lines.push(`# HELP ${name} ${help}`)
    this.lines.push(`# TYPE ${name} ${type}`)
    for (const s of samples) {
      this.lines.push(`${name}${labels(s.labels ?? {})} ${formatValue(s.value)}`)
    }
  }

  toString(): string {
    return this.lines.join('\n') + '\n'
  }
}

function backupComponent(snapshot: SystemHealthResponse): ComponentHealth | undefined {
  return snapshot.components.find((c) => c.name === 'backup')
}

function diskComponent(snapshot: SystemHealthResponse): ComponentHealth | undefined {
  return snapshot.components.find((c) => c.name === 'disk')
}

export interface JobMetric {
  name: string
  active: boolean
  last_success_at: Date | null
}

export function renderPrometheus(
  snapshot: SystemHealthResponse,
  opts: { uptimeSeconds: number; residentMemoryBytes: number; jobs?: readonly JobMetric[] },
): string {
  const e = new Exposition()

  e.family('kenelafia_build_info', 'gauge', 'Server build, always 1 (version carried in the label).', [
    { labels: { version: snapshot.version }, value: 1 },
  ])

  e.family('kenelafia_system_ok', 'gauge', 'Whole system health (1 = ok, 0 = degraded).', [
    { value: snapshot.status === 'ok' ? 1 : 0 },
  ])

  e.family(
    'kenelafia_component_up',
    'gauge',
    'Component answered its probe and is healthy (1 = up, 0 = down or disabled).',
    snapshot.components.map((c) => ({ labels: { component: c.name }, value: c.state === 'up' ? 1 : 0 })),
  )

  e.family(
    'kenelafia_component_disabled',
    'gauge',
    'Component is intentionally not configured (1 = disabled). Alert on up==0 AND disabled==0.',
    snapshot.components.map((c) => ({
      labels: { component: c.name },
      value: c.state === 'disabled' ? 1 : 0,
    })),
  )

  const timed = snapshot.components.filter((c) => typeof c.latencyMs === 'number')
  e.family(
    'kenelafia_component_probe_latency_seconds',
    'gauge',
    'Probe round-trip per component, in seconds.',
    timed.map((c) => ({ labels: { component: c.name }, value: (c.latencyMs ?? 0) / 1000 })),
  )

  const backup = backupComponent(snapshot)
  if (backup && typeof backup.ageSeconds === 'number') {
    e.family('kenelafia_backup_age_seconds', 'gauge', 'Age of the last complete backup, in seconds.', [
      { value: backup.ageSeconds },
    ])
    const serverEpoch = Math.floor(Date.parse(snapshot.serverTime) / 1000)
    if (Number.isFinite(serverEpoch)) {
      e.family(
        'kenelafia_backup_last_success_timestamp_seconds',
        'gauge',
        'Unix time of the last complete backup (Grafana: time() - this = age).',
        [{ value: serverEpoch - backup.ageSeconds }],
      )
    }
  }

  // Timestamps (not ages) so operators alert with `time() - this`. Never emit 0 for "never ran"
  // (that is 1970); a missing sample beside `kenelafia_job_active=1` means not yet succeeded.
  const jobs = opts.jobs ?? []
  if (jobs.length > 0) {
    e.family(
      'kenelafia_job_active',
      'gauge',
      'Background job is enabled in the registry (1 = active, 0 = paused).',
      jobs.map((j) => ({ labels: { job: j.name }, value: j.active ? 1 : 0 })),
    )
    const succeeded = jobs.filter((j) => j.last_success_at !== null)
    if (succeeded.length > 0) {
      e.family(
        'kenelafia_job_last_success_timestamp_seconds',
        'gauge',
        'Unix time of the last successful run of a background job (Grafana: time() - this = age).',
        succeeded.map((j) => ({
          labels: { job: j.name },
          value: Math.floor(j.last_success_at!.getTime() / 1000),
        })),
      )
    }
  }

  const disk = diskComponent(snapshot)
  if (disk && typeof disk.freeBytes === 'number' && typeof disk.totalBytes === 'number') {
    e.family('kenelafia_disk_free_bytes', 'gauge', 'Free bytes on the monitored filesystem.', [
      { value: disk.freeBytes },
    ])
    e.family('kenelafia_disk_total_bytes', 'gauge', 'Total bytes of the monitored filesystem.', [
      { value: disk.totalBytes },
    ])
    if (disk.totalBytes > 0) {
      e.family(
        'kenelafia_disk_free_ratio',
        'gauge',
        'Free fraction of the monitored filesystem (0–1).',
        [{ value: disk.freeBytes / disk.totalBytes }],
      )
    }
  }

  e.family('kenelafia_process_uptime_seconds', 'gauge', 'Seconds since the sync-api process started.', [
    { value: opts.uptimeSeconds },
  ])

  e.family(
    'kenelafia_process_resident_memory_bytes',
    'gauge',
    'Resident set size of the sync-api process, in bytes (watch for leaks).',
    [{ value: opts.residentMemoryBytes }],
  )

  const authSignals = authSignalSamples()
  if (authSignals.length > 0) {
    e.family(
      'kenelafia_auth_refusals_total',
      'counter',
      'Auth problem codes refused since process start (low-cardinality code label; no identifiers).',
      authSignals,
    )
  }

  return e.toString()
}
