import { useCallback } from 'react'
import { useLoadable } from '../common/useLoadable'
import { AlertTriangle, CircleCheck, RefreshCw, Zap } from 'lucide-react'
import { Alert, Button, Card } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { listTelemetry } from '@/telemetry/summary'
import { readRecentFailures, telemetryWriteFailures } from '@/telemetry/install'
import { fetchEstablishmentTelemetry } from '@/sync/telemetryPush'
import { ListSkeleton } from '@/ui/common/ListSkeleton'

/**
 * "Stability of this workstation": is the app crashing where clinicians actually use it. The counters
 * are local, technical and aggregated — no patient data and no user names, by construction of the
 * vocabulary rather than by filtering here.
 */
export function StabilityPanel({ rt, siteId }: { rt: AppRuntime; siteId: string }) {
  // Two INDEPENDENT reads, deliberately two hooks: the local counters must stay readable when the
  // server is unreachable (normal degraded mode here, not an anomaly), and the facility read failing
  // must not hide them. Each failure is shown as a failure, never as a blank panel meaning "all good".
  const loadLocal = useCallback(async () => {
    const [summary, recent] = await Promise.all([listTelemetry(rt.db), readRecentFailures(rt.db)])
    return { summary, recent }
  }, [rt])
  const local = useLoadable(loadLocal, { fallbackMessage: S.stability.loadError })
  // Facility: a failure does not masquerade as "no workstation reported". Read with this
  // workstation's credentials for this facility: called bare, it carried none and every Settings
  // load answered 401.
  const loadEstablishment = useCallback(() => fetchEstablishmentTelemetry({ siteId }), [siteId])
  const establishmentRead = useLoadable(loadEstablishment, {
    fallbackMessage: S.stability.establishmentError,
  })
  const refresh = () => {
    void local.reload()
    void establishmentRead.reload()
  }
  const summary = local.data?.summary ?? null
  const recent = local.data?.recent ?? []
  const establishment = establishmentRead.data

  const writeFailures = telemetryWriteFailures()

  return (
    <Card
      title={S.stability.title}
      description={S.stability.hint}
      action={
        <Button variant="quiet" onPress={refresh}>
          <RefreshCw size={16} aria-hidden />
          {S.stability.refresh}
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        {writeFailures > 0 ? (
          <Alert tone="warn" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
            {S.stability.writeFailures(writeFailures)}
          </Alert>
        ) : null}

        {local.loadError ? (
          <p role="alert" className="flex items-start gap-1 text-sm text-alert">
            <span className="flex h-5 shrink-0 items-center">
              <AlertTriangle size={16} aria-hidden />
            </span>
            {local.loadError}
          </p>
        ) : local.data === null ? (
          <ListSkeleton rows={3} />
        ) : summary === null || summary.total === 0 ? (
          /**
           * "No data" and "zero crashes" are DIFFERENT and must read differently. A freshly
           * commissioned workstation has nothing to show; a workstation that ran all week without
           * an incident has something reassuring to show. Collapsing the two would quietly turn
           * a broken collector into good news.
           */
          <p className="text-sm text-muted">{S.stability.empty}</p>
        ) : (
          <>
            <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-3">
              <Metric label={S.stability.crashes} value={summary.crashes} alert />
              <Metric label={S.stability.uncleanRestarts} value={summary.uncleanRestarts} alert />
              <Metric label={S.stability.reloads} value={summary.reloads} />
              <Metric label={S.stability.syncFailures} value={summary.syncFailures} alert />
              <Metric label={S.stability.syncPartials} value={summary.syncPartials} />
              <Metric label={S.stability.slowScreens} value={summary.slowScreens} />
            </dl>

            {summary.crashes + summary.uncleanRestarts + summary.syncFailures === 0 ? (
              <p className="flex items-center gap-1 text-sm text-ink">
                <CircleCheck size={16} aria-hidden className="shrink-0" />
                {S.stability.noIncident}
              </p>
            ) : null}

            <Breakdown title={S.stability.topErrors} rows={summary.topErrors} />
            <Breakdown title={S.stability.modulesUsed} rows={summary.topModules} />

            {recent.length > 0 ? (
              <section className="flex flex-col gap-1">
                <h3 className="text-sm font-semibold text-ink">{S.stability.recentFailures}</h3>
                <ol className="flex flex-col gap-1 text-sm text-muted">
                  {recent
                    .slice()
                    .reverse()
                    .map((e, i) => (
                      <li key={`${e.at}-${i}`} className="font-mono break-words">
                        {e.code}
                        {e.module ? ` · ${e.module}` : ''}
                        {e.errorName && e.errorName !== '-' ? ` · ${e.errorName}` : ''}
                      </li>
                    ))}
                </ol>
              </section>
            ) : null}

            {summary.dropped > 0 ? (
              <p className="text-sm text-warn">{S.stability.droppedHint(summary.dropped)}</p>
            ) : null}

            <section className="flex flex-col gap-2">
              <div>
                <h3 className="text-sm font-semibold text-ink">{S.stability.establishmentTitle}</h3>
                <p className="mt-1 text-sm text-muted">{S.stability.establishmentHint}</p>
              </div>
              {establishmentRead.loadError ? (
                <p role="alert" className="flex items-start gap-1 text-sm text-alert">
                  <span className="flex h-5 shrink-0 items-center">
                    <AlertTriangle size={16} aria-hidden />
                  </span>
                  {establishmentRead.loadError}
                </p>
              ) : establishment === null ? null : establishment.length === 0 ? (
                <p className="text-sm text-muted">{S.stability.establishmentEmpty}</p>
              ) : (
                <ul className="flex flex-col gap-1 text-sm text-muted">
                  {establishment.slice(0, 10).map((c, i) => (
                    <li key={`${c.day}-${c.code}-${i}`} className="break-words">
                      <span className="font-mono text-ink">{c.code}</span>
                      {c.module !== '-' ? ` · ${c.module}` : ''}
                      {c.errorName !== '-' ? ` · ${c.errorName}` : ''} — {S.stability.times(c.count)}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <p className="flex items-center gap-2 text-sm text-muted">
              <Zap size={16} className="shrink-0" aria-hidden />
              {S.stability.localOnly}
            </p>
          </>
        )}
      </div>
    </Card>
  )
}

function Metric({ label, value, alert }: { label: string; value: number; alert?: boolean }) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd
        className={`mt-1 flex items-center gap-1 text-lg font-semibold tabular-nums ${alert && value > 0 ? 'text-alert' : 'text-ink'}`}
        data-testid={`stability-${label}`}
      >
        {value}
        {alert && value > 0 ? <AlertTriangle size={16} aria-hidden /> : null}
      </dd>
    </div>
  )
}

function Breakdown({ title, rows }: { title: string; rows: { label: string; count: number }[] }) {
  if (rows.length === 0) return null
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <ul className="flex flex-col gap-1 text-sm text-muted">
        {rows.map((r) => (
          <li key={r.label} className="break-words">
            <span className="text-ink">{r.label}</span> — {S.stability.times(r.count)}
          </li>
        ))}
      </ul>
    </section>
  )
}
