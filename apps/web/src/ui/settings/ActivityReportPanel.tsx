import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { DateField, Button, Card, Table, TD_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { RolledUpCounts } from '@kenelafia/domain/smallCounts'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { todayLocalIso } from '@/core/clock'
import {
  appointmentToActivitySlice,
  encounterToActivitySlice,
  loadActivityReportSources,
  unavailabilityToActivitySlice,
} from '@/repo/activity'
import { buildActivityReport } from '@/reports/activity'
import { publishActivityReport, type PublishedActivityReport } from '@/reports/activityPublish'
import { staffNames } from '@/auth/practitioners'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { appointmentTypeLabel } from '@/ui/appointment/appointmentLabels'

/** The report's key for visits with no clinician recorded (`reports/activity.ts`). */
const UNASSIGNED = 'unassigned'

/**
 * Activity dashboard: visits by day / clinician / type, average wait, patient no-shows
 * and staff absences. Offline aggregates from the encounter and appointment journals.
 */
export function ActivityReportPanel({ rt, site }: { rt: AppRuntime; site: SiteSingleton }) {
  const today = todayLocalIso()
  const monthStart = today.slice(0, 8) + '01'
  const [start, setStart] = useState(monthStart)
  const [end, setEnd] = useState(today)
  const [result, setResult] = useState<{
    report: PublishedActivityReport
    /** Account id → name, for the visits credited to each clinician. */
    clinicianNames: ReadonlyMap<string, string>
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function compute() {
    setBusy(true)
    setError(null)
    try {
      const { encounters, appointments, unavailabilities } = await loadActivityReportSources(
        rt.db,
        rt.repos,
        start,
        end,
      )
      // Suppression runs on the FINISHED report, after the period (and every other filter) has been
      // combined: the raw counts never reach the screen (SEC-EXP-4).
      const report = publishActivityReport(
        buildActivityReport({
          siteName: site.name,
          periodStart: start,
          periodEnd: end,
          encounters: encounters.map(encounterToActivitySlice),
          appointments: appointments.map(appointmentToActivitySlice),
          unavailabilities: unavailabilities.map(unavailabilityToActivitySlice),
        }),
      )
      // The report credits visits to an account id; the reader needs the person's name.
      const clinicianNames = await staffNames(
        rt,
        report.byClinician.rows.map((r) => r.key).filter((key) => key !== UNASSIGNED),
      )
      setResult({ report, clinicianNames })
    } catch {
      setResult(null)
      setError(S.activity.loadError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.activity.title} description={S.activity.subtitle}>
      <div className="mb-6 flex flex-wrap items-start gap-4">
        <DateField label={S.activity.from} value={start} onChange={setStart} />
        <DateField label={S.activity.to} value={end} onChange={setEnd} />
        <Button className="mt-6" onPress={() => void compute()} isDisabled={busy}>
          {busy ? S.activity.computing : S.activity.compute}
        </Button>
      </div>

      {error ? (
        <p className="flex items-start gap-1 text-sm text-alert" role="alert">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          {error}
        </p>
      ) : null}

      {result ? <ReportBody {...result} /> : null}
    </Card>
  )
}

function ReportBody({
  report,
  clinicianNames,
}: {
  report: PublishedActivityReport
  clinicianNames: ReadonlyMap<string, string>
}) {
  if (report.visitTotal === 0 && report.noShowCount === 0 && report.staffAbsenceWindows === 0) {
    return <p className="text-sm text-muted">{S.activity.empty}</p>
  }
  const shown = (n: number | null) =>
    n === null ? fmt(S.activity.belowFloor, { floor: report.floor }) : n

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-muted">{S.activity.visitTotal}</dt>
          <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
            {shown(report.visitTotal)}
          </dd>
        </div>
        <div>
          <dt className="text-muted">{S.activity.averageWait}</dt>
          <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
            {report.averageWaitMinutes == null
              ? S.activity.averageWaitNone
              : fmt(S.activity.averageWaitValue, { minutes: report.averageWaitMinutes })}
          </dd>
          {report.waitSampleSize !== null && report.waitSampleSize > 0 ? (
            <dd className="text-xs text-muted">
              {fmt(S.activity.waitSampleOnly, { sample: report.waitSampleSize })}
            </dd>
          ) : null}
        </div>
        <div>
          <dt className="text-muted">{S.activity.noShows}</dt>
          <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
            {shown(report.noShowCount)}
          </dd>
          {report.noShowPercent !== null ? (
            <dd className="text-xs text-muted">
              {fmt(S.activity.noShowRate, { percent: report.noShowPercent })}
            </dd>
          ) : null}
        </div>
        <div>
          <dt className="text-muted">{S.activity.staffAbsences}</dt>
          <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
            {shown(report.staffAbsenceWindows)}
          </dd>
        </div>
      </dl>

      <CountTable
        title={S.activity.byDay}
        counts={report.byDay}
        floor={report.floor}
        label={formatRecordedDate}
      />
      <CountTable
        title={S.activity.byClinician}
        counts={report.byClinician}
        floor={report.floor}
        label={(k) =>
          k === UNASSIGNED
            ? S.activity.unassigned
            : (clinicianNames.get(k) ?? S.activity.unknownClinician)
        }
      />
      <CountTable
        title={S.activity.byType}
        counts={report.byType}
        floor={report.floor}
        label={typeLabel}
      />
      <CountTable
        title={S.activity.byOrigin}
        counts={report.byOrigin}
        floor={report.floor}
        label={originLabel}
      />
      <CountTable
        title={S.activity.staffByReason}
        counts={report.staffAbsencesByReason}
        floor={report.floor}
        label={staffReasonLabel}
      />
      {report.anySuppressed ? (
        <p className="text-xs text-muted">{fmt(S.activity.suppressedNote, { floor: report.floor })}</p>
      ) : null}
    </div>
  )
}

function typeLabel(key: string): string {
  if (key === 'untyped') return S.activity.untyped
  const fromCatalog = appointmentTypeLabel(key)
  return fromCatalog || key
}

function originLabel(origin: string): string {
  switch (origin) {
    case 'online':
      return S.activity.originOnline
    case 'account':
      return S.activity.originAccount
    default:
      return S.activity.originDesk
  }
}

function staffReasonLabel(reason: string): string {
  switch (reason) {
    case 'leave':
      return S.unavailability.reasonLeave
    case 'on-call':
      return S.unavailability.reasonOnCall
    case 'training':
      return S.unavailability.reasonTraining
    case 'other':
      return S.unavailability.reasonOther
    default:
      return reason
  }
}

function CountTable({
  title,
  counts,
  floor,
  label,
}: {
  title: string
  counts: RolledUpCounts
  floor: number
  label: (key: string) => string
}) {
  const rows = counts.rows.map((r) => ({ key: r.key, label: label(r.key), value: String(r.count) }))
  if (counts.other) {
    rows.push({
      key: 'other-rolled-up',
      label: S.activity.otherRolledUp,
      value:
        'count' in counts.other ? String(counts.other.count) : fmt(S.activity.belowFloor, { floor }),
    })
  }
  if (rows.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <Table caption={title} captionHidden>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={TR_CLASS}>
              <td className={`${TD_CLASS} text-ink`}>{r.label}</td>
              <td className={`${TD_CLASS} text-right font-medium text-ink tabular-nums`}>{r.value}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  )
}
