import { useCallback, useState } from 'react'
import { useLoadable } from '../common/useLoadable'
import { AlertTriangle, Database, HardDrive, RefreshCw, Save, Server } from 'lucide-react'
import {
  Alert,
  Badge,
  Button,
  Card,
  Table,
  TD_CLASS,
  TR_CLASS,
  type BadgeTone,
} from '@/ui/common/primitives'
import { S, getIntlLocaleTag } from '@/i18n'
import { formatTime } from '@/ui/agenda/agendaFormat'
import { fetchPlatformSystemHealth } from '@/api/platform'
import type { ComponentHealth, ComponentState } from '@kenelafia/api-contract'

const COMPONENT_ICON: Record<ComponentHealth['name'], typeof Database> = {
  database: Database,
  storage: HardDrive,
  backup: Save,
  disk: Server,
}

const STATE_TONE: Record<ComponentState, BadgeTone> = {
  up: 'success',
  down: 'error',
  disabled: 'default',
}

function componentLabel(name: ComponentHealth['name']): string {
  switch (name) {
    case 'database':
      return S.systemHealth.componentDatabase
    case 'storage':
      return S.systemHealth.componentStorage
    case 'backup':
      return S.systemHealth.componentBackup
    case 'disk':
      return S.systemHealth.componentDisk
  }
}

/** Reachability wording (database, storage): online / unreachable / not configured. */
function reachabilityLabel(state: ComponentState): string {
  switch (state) {
    case 'up':
      return S.systemHealth.stateUp
    case 'down':
      return S.systemHealth.stateDown
    case 'disabled':
      return S.systemHealth.stateDisabled
  }
}

/**
 * Badge wording, per component. Reachability terms fit db/storage; backup and disk speak their own
 * language (up to date / overdue / never run · sufficient / almost full). The BADGE TONE still comes
 * from the raw state (STATE_TONE), so the colour is consistent everywhere.
 */
function stateLabel(comp: ComponentHealth): string {
  switch (comp.name) {
    case 'backup':
      if (comp.state === 'up') return S.systemHealth.backupUpToDate
      if (comp.state === 'disabled') return S.systemHealth.stateDisabled
      // `down` with no age = never completed; with an age = stale.
      return comp.ageSeconds === undefined ? S.systemHealth.backupNever : S.systemHealth.backupStale
    case 'disk':
      if (comp.state === 'up') return S.systemHealth.diskOk
      if (comp.state === 'disabled') return S.systemHealth.stateDisabled
      return S.systemHealth.diskLow
    default:
      return reachabilityLabel(comp.state)
  }
}

/** Human, translated "3 h ago" from a duration in seconds. Bucketing here; wording in i18n. */
function formatAge(seconds: number): string {
  if (seconds < 60) return S.systemHealth.relativeNow
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return S.systemHealth.relativeMinutes(minutes)
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return S.systemHealth.relativeHours(hours)
  return S.systemHealth.relativeDays(Math.floor(hours / 24))
}

/** Locale-aware byte size ("8.2 GB" / "8,2 Go") — unit chosen by magnitude. */
function formatBytes(bytes: number): string {
  const gigabytes = bytes / 1e9
  if (gigabytes >= 1) {
    return new Intl.NumberFormat(getIntlLocaleTag(), {
      style: 'unit',
      unit: 'gigabyte',
      maximumFractionDigits: 1,
    }).format(gigabytes)
  }
  return new Intl.NumberFormat(getIntlLocaleTag(), {
    style: 'unit',
    unit: 'megabyte',
    maximumFractionDigits: 0,
  }).format(bytes / 1e6)
}

/** The muted line next to a component: latency for db/storage, age for backup, usage for disk. */
function componentDetail(comp: ComponentHealth, backupMaxAgeSeconds: number): string | null {
  if (comp.name === 'backup') {
    if (comp.ageSeconds === undefined) return null
    return S.systemHealth.backupAgeWithThreshold(
      formatAge(comp.ageSeconds),
      formatAge(backupMaxAgeSeconds),
    )
  }
  if (comp.name === 'disk') {
    if (comp.freeBytes === undefined || comp.totalBytes === undefined || comp.totalBytes <= 0) {
      return null
    }
    const percentFree = Math.round((comp.freeBytes / comp.totalBytes) * 100)
    return S.systemHealth.diskUsage(
      formatBytes(comp.freeBytes),
      formatBytes(comp.totalBytes),
      percentFree,
    )
  }
  return comp.latencyMs === undefined ? null : S.systemHealth.latency(comp.latencyMs)
}

function formatCheckedAt(serverTime: string): string {
  const parsed = new Date(serverTime)
  return Number.isNaN(parsed.getTime()) ? serverTime : formatTime(serverTime)
}

/**
 * The shared server's health, in the operator console: database, attachment storage, backup
 * freshness and disk headroom, read without shell access. One instance serves every facility, so
 * this is the operator's view, never a facility's. A failed read is shown as a failure, never as a
 * blank "all good" report.
 */
export function PlatformHealthTab() {
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => fetchPlatformSystemHealth(), [])
  const {
    data: health,
    loadError,
    reload,
  } = useLoadable(load, {
    describeError: () => S.systemHealth.loadError,
  })

  async function refresh() {
    setBusy(true)
    try {
      await reload()
    } finally {
      setBusy(false)
    }
  }

  const degraded = health?.status === 'degraded'
  const storageDisabled = health?.components.some(
    (comp) => comp.name === 'storage' && comp.state === 'disabled',
  )
  const backupNever = health?.components.some(
    (comp) => comp.name === 'backup' && comp.state === 'down' && comp.ageSeconds === undefined,
  )

  return (
    <Card
      title={S.systemHealth.title}
      description={S.systemHealth.hint}
      action={
        health ? (
          <Badge tone={degraded ? 'warn' : 'success'}>
            {degraded ? S.systemHealth.overallDegraded : S.systemHealth.overallOk}
          </Badge>
        ) : null
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">{S.systemHealth.scopeHint}</p>

        {loadError !== null ? (
          <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
            {loadError}
          </Alert>
        ) : health === null ? (
          <p className="text-sm text-muted">{S.systemHealth.loading}</p>
        ) : (
          <>
            <Table caption={S.systemHealth.title} captionHidden>
              <tbody>
                {health.components.map((comp) => {
                  const Icon = COMPONENT_ICON[comp.name]
                  const detail = componentDetail(comp, health.backupMaxAgeSeconds)
                  return (
                    <tr key={comp.name} className={TR_CLASS}>
                      <td className={TD_CLASS}>
                        <span className="inline-flex items-center gap-2 font-medium text-ink">
                          <Icon size={16} className="shrink-0 text-muted" aria-hidden />
                          {componentLabel(comp.name)}
                        </span>
                      </td>
                      <td className={`${TD_CLASS} text-muted tabular-nums`}>{detail}</td>
                      <td className={`${TD_CLASS} text-right`}>
                        <Badge tone={STATE_TONE[comp.state]}>{stateLabel(comp)}</Badge>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </Table>
            {storageDisabled ? (
              <p className="text-sm text-muted">{S.systemHealth.storageDisabledHint}</p>
            ) : null}
            {backupNever ? <p className="text-sm text-muted">{S.systemHealth.backupNeverHint}</p> : null}
            <p className="text-sm text-muted">{S.systemHealth.offsiteNotMonitoredHint}</p>
            <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <span>
                {S.systemHealth.version} <span className="font-mono text-ink">{health.version}</span>
              </span>
              <span className="tabular-nums">
                {S.systemHealth.checkedAt(formatCheckedAt(health.serverTime))}
              </span>
            </p>
          </>
        )}

        <div>
          <Button variant="quiet" onPress={() => void refresh()} isDisabled={busy}>
            <RefreshCw size={16} aria-hidden />
            {S.systemHealth.refresh}
          </Button>
        </div>
      </div>
    </Card>
  )
}
