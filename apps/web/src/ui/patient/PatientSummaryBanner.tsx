import { useCallback } from 'react'
import { AlertTriangle, Info } from 'lucide-react'
import { SectionHeading } from '@/ui/common/primitives'
import type { AppRuntime } from '@/app/runtime'
import type { Patient } from '@kenelafia/domain/entities'
import { latestPatientVitals, countFinishedEncounters } from '@/repo/patientSummary'
import type { PatientVitalsSummary, VitalSummaryField } from '@kenelafia/domain/vitalsSummary'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import { bloodPressureAlert, vitalAlertsByConcept } from '@/clinical/vitalAlerts'
import { clinicalSafetyDisabled } from '@/demo/config'
import { resolveAlertMessage, resolveAlertSource } from '@/clinical/alertCopy'
import type { Alert } from '@/clinical/alerts'
import type { AlertLevel } from '@/clinical/types'
import { S, getIntlLocaleTag } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { useLoadable } from '@/ui/common/useLoadable'
import { ConcurrentMeasuresBanner } from './ConcurrentMeasuresBanner'

/**
 * The chart's clinical summary, at the head of the summary tab: the latest vitals as one line of
 * quiet text (label in the second ink, figure in ink, figures tabular), then when they were taken,
 * the blood group and the visit count. Sex and age live in the identity band already.
 *
 * A value outside its clinical threshold keeps the figure visible and names the rule (message +
 * pack source) so "out of range" is never a colour-only shout without why.
 */
export function PatientSummaryBanner({ rt, patient }: { rt: AppRuntime; patient: Patient }) {
  const loadSummary = useCallback(async () => {
    const [vitals, visits, pregnancy] = await Promise.all([
      latestPatientVitals(rt.db, rt.repos, patient.id),
      countFinishedEncounters(rt.db, rt.repos, patient.id),
      getCurrentPregnancy(rt.db, rt.repos, patient.id),
    ])
    return { vitals, visits, pregnant: pregnancy != null }
  }, [rt, patient.id])
  // "No vitals recorded" is a statement about the chart, in its most visible place: it waits for the
  // read to settle, and a failed read says so instead.
  const { data: summary, loadError } = useLoadable(loadSummary, {
    fallbackMessage: S.summary.loadFailed,
  })
  const vitals = summary?.vitals ?? null
  const visits = summary?.visits ?? null

  const alertsByConcept =
    vitals && hasAnyVital(vitals) && !clinicalSafetyDisabled()
      ? vitalAlertsByConcept(vitals, {
          birthDate: patient.birthDate,
          sex: patient.gender,
          pregnant: summary?.pregnant ?? false,
        })
      : new Map<string, Alert>()
  // A value taken on another day than the latest measures says its own day.
  const dayOf = (field: VitalSummaryField): string | undefined => {
    const at = vitals?.takenAt?.[field]
    return at && vitals?.recordedAt && formatRecordedDay(at) !== formatRecordedDay(vitals.recordedAt)
      ? formatRecordedDay(at)
      : undefined
  }
  const taAlert = bloodPressureAlert(alertsByConcept)

  const metaBits: string[] = []
  if (vitals?.recordedAt) metaBits.push(`${S.summary.vitalsAt} ${formatRecordedDay(vitals.recordedAt)}`)
  if (patient.bloodGroup && patient.bloodGroup !== 'unknown') {
    metaBits.push(`${S.patient.bloodGroup} ${patient.bloodGroup}`)
  }
  if (visits != null) metaBits.push(`${S.summary.visits} ${visits}`)

  return (
    <section className="flex flex-col gap-2">
      <SectionHeading title={S.summary.title} />
      {loadError ? (
        <p role="alert" className="text-sm text-alert">
          {loadError}
        </p>
      ) : vitals && hasAnyVital(vitals) ? (
        <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {vitals.poids != null ? (
            <Vital
              label={S.summary.vitalWeight}
              value={`${num(vitals.poids)} kg`}
              day={dayOf('poids')}
            />
          ) : null}
          {vitals.taille != null ? (
            <Vital
              label={S.summary.vitalHeight}
              value={`${num(vitals.taille)} cm`}
              day={dayOf('taille')}
            />
          ) : null}
          {vitals.imc != null ? (
            <Vital
              label={S.summary.vitalBmi}
              value={num(vitals.imc)}
              alert={alertsByConcept.get('imc')}
              day={dayOf('imc')}
            />
          ) : null}
          {vitals.taSystolique != null && vitals.taDiastolique != null ? (
            <Vital
              label={S.summary.vitalBp}
              value={`${num(vitals.taSystolique)}/${num(vitals.taDiastolique)}`}
              alert={taAlert}
              day={dayOf('taSystolique')}
            />
          ) : null}
          {vitals.frequenceCardiaque != null ? (
            <Vital
              label={S.summary.vitalHr}
              value={`${num(vitals.frequenceCardiaque)}/min`}
              alert={alertsByConcept.get('frequence-cardiaque')}
              day={dayOf('frequenceCardiaque')}
            />
          ) : null}
          {vitals.temperature != null ? (
            <Vital
              label={S.summary.vitalTemp}
              value={`${num(vitals.temperature)} °C`}
              alert={alertsByConcept.get('temperature')}
              day={dayOf('temperature')}
            />
          ) : null}
          {vitals.spo2 != null ? (
            <Vital
              label={S.summary.vitalSpo2}
              value={`${num(vitals.spo2)} %`}
              alert={alertsByConcept.get('spo2')}
              day={dayOf('spo2')}
            />
          ) : null}
        </dl>
      ) : summary != null ? (
        <p className="text-sm text-muted">{S.summary.noVitals}</p>
      ) : null}
      {metaBits.length > 0 ? (
        <p className="text-sm text-muted tabular-nums">{metaBits.join(' · ')}</p>
      ) : null}
      <ConcurrentMeasuresBanner conceptCodes={vitals?.concurrentConcepts ?? []} copy="summary" />
    </section>
  )
}

/**
 * A recorded value in the workstation's notation (a decimal comma where the locale uses one), never rounded: the shortest form
 * that reads back as the stored number, which is what the clinician entered.
 */
function num(value: number): string {
  return new Intl.NumberFormat(getIntlLocaleTag(), {
    maximumFractionDigits: 20,
    useGrouping: false,
  }).format(value)
}

function hasAnyVital(v: PatientVitalsSummary): boolean {
  return (
    v.poids != null ||
    v.taille != null ||
    v.imc != null ||
    v.taSystolique != null ||
    v.frequenceCardiaque != null ||
    v.temperature != null ||
    v.spo2 != null
  )
}

const LEVEL_TONE: Record<AlertLevel, string> = {
  critical: 'font-semibold text-alert',
  warning: 'font-semibold text-warn',
  info: 'text-ink',
}

function Vital({
  label,
  value,
  alert,
  day,
}: {
  label: string
  value: string
  alert?: Alert
  /** The day it was taken, when not the day of the latest measures. */
  day?: string
}) {
  const level = alert?.level
  const Icon = level === 'info' ? Info : AlertTriangle
  const why = alert ? resolveAlertMessage(alert) : ''
  const source = alert ? resolveAlertSource(alert) : undefined
  // One group div per vital: dt/dd must be its direct children (axe definition-list).
  return (
    <div className="flex max-w-xs flex-wrap items-baseline gap-x-2 gap-y-1">
      <dt className="text-muted">{label}</dt>
      <dd
        className={`min-w-0 flex-1 tabular-nums ${level ? LEVEL_TONE[level] : 'font-medium text-ink'}`}
      >
        {level ? (
          <span className="inline-flex items-baseline gap-1">
            <Icon size={14} aria-hidden className="shrink-0 self-center" />
            {value}
          </span>
        ) : (
          value
        )}
        {day ? <span className="font-normal text-muted"> ({day})</span> : null}
        {why ? <p className="mt-1 text-xs font-normal text-ink">{why}</p> : null}
        {source ? <p className="text-xs font-normal text-muted">{source}</p> : null}
      </dd>
    </div>
  )
}
