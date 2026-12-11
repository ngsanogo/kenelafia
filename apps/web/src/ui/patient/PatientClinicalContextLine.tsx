import { useCallback, useState, type ReactNode } from 'react'
import { AlertOctagon, AlertTriangle } from 'lucide-react'
import type { AppRuntime } from '@/app/runtime'
import type { AllergyIntolerance, Patient } from '@kenelafia/domain/entities'
import { latestPatientVitals } from '@/repo/patientSummary'
import type { PatientVitalsSummary } from '@kenelafia/domain/vitalsSummary'
import { bloodPressureAlertLevel, vitalAlertLevels } from '@/clinical/vitalAlerts'
import type { AlertLevel } from '@/clinical/types'
import { listPregnancies } from '@/repo/pregnancy'
import { listActivePatientAllergies } from '@/repo/allergies'
import { listActiveProblems, type PatientProblem } from '@/repo/patientProblems'
import { listPatientHistory, type PatientHistoryItem } from '@/repo/patientHistory'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { S } from '@/i18n'

interface AbnormalVital {
  text: string
  level: AlertLevel
}

/** The five independent reads behind the clinical context line. */
type ContextPart = 'vitals' | 'pregnancy' | 'problems' | 'history' | 'allergies'

export interface PatientClinicalContextState {
  loading: boolean
  vitals: PatientVitalsSummary | null
  hasOngoingPregnancy: boolean
  problems: PatientProblem[]
  history: PatientHistoryItem[]
  allergies: AllergyIntolerance[]
  failed: readonly ContextPart[]
}

const EMPTY: PatientClinicalContextState = {
  loading: true,
  vitals: null,
  hasOngoingPregnancy: false,
  problems: [],
  history: [],
  allergies: [],
  failed: [],
}

/** A placeholder line, so the clinical line has a height before it has content. */
function ContextSkeleton() {
  return (
    <span className="inline-flex items-center gap-2" role="status" aria-label={S.patient.stripLoading}>
      {['w-24', 'w-16', 'w-28'].map((w) => (
        <span
          key={w}
          aria-hidden
          className={`inline-block h-4 animate-pulse rounded-sm bg-fill-strong ${w}`}
        />
      ))}
      <span className="sr-only">{S.patient.stripLoading}</span>
    </span>
  )
}

function ClinicalGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <span className="text-muted">{label}</span>
      <ul aria-label={label} className="flex min-w-0 flex-wrap items-baseline gap-x-1">
        {children}
      </ul>
    </div>
  )
}

function separator(index: number, count: number): string {
  return index < count - 1 ? ',' : ''
}

function listAbnormalVitals(
  vitals: PatientVitalsSummary | null,
  levels: Map<string, AlertLevel>,
): AbnormalVital[] {
  if (!vitals) return []
  const out: AbnormalVital[] = []
  const taLevel = bloodPressureAlertLevel(levels)
  if (taLevel && taLevel !== 'info' && vitals.taSystolique != null && vitals.taDiastolique != null) {
    out.push({ text: `TA ${vitals.taSystolique}/${vitals.taDiastolique}`, level: taLevel })
  }
  const tempLevel = levels.get('temperature')
  if (tempLevel && tempLevel !== 'info' && vitals.temperature != null) {
    out.push({ text: `T° ${vitals.temperature} °C`, level: tempLevel })
  }
  return out
}

/**
 * Loads allergies, active problems, history, vitals and pregnancy for the compact clinical line
 * shared by the chart and the visit screens.
 */
export function usePatientClinicalContext(
  rt: AppRuntime,
  patientId: string,
): PatientClinicalContextState {
  const [state, setState] = useState<PatientClinicalContextState>(EMPTY)

  const load = useCallback(async () => {
    const [vitals, pregnancy, problems, history, allergies] = await Promise.allSettled([
      latestPatientVitals(rt.db, rt.repos, patientId),
      listPregnancies(rt.db, rt.repos, patientId).then((ps) => ps.some((p) => p.status === 'ongoing')),
      listActiveProblems(rt.db, rt.repos, patientId),
      listPatientHistory(rt.db, rt.repos, patientId),
      listActivePatientAllergies(rt.db, rt.repos, patientId),
    ])
    const failed: ContextPart[] = []
    const mark = (part: ContextPart, ok: boolean): void => {
      if (!ok) failed.push(part)
    }
    mark('vitals', vitals.status === 'fulfilled')
    mark('pregnancy', pregnancy.status === 'fulfilled')
    mark('problems', problems.status === 'fulfilled')
    mark('history', history.status === 'fulfilled')
    mark('allergies', allergies.status === 'fulfilled')
    setState({
      loading: false,
      vitals: vitals.status === 'fulfilled' ? vitals.value : null,
      hasOngoingPregnancy: pregnancy.status === 'fulfilled' && pregnancy.value,
      problems: problems.status === 'fulfilled' ? problems.value.slice(0, 3) : [],
      history: history.status === 'fulfilled' ? history.value.slice(0, 3) : [],
      allergies: allergies.status === 'fulfilled' ? allergies.value.slice(0, 3) : [],
      failed,
    })
  }, [rt, patientId])

  useLoadEffect(load)
  return state
}

/**
 * Compact clinical context — allergies by name, active problems, history, abnormal vitals — without
 * duplicating the full dossier lists.
 */
export function PatientClinicalContextLine({
  patient,
  state,
  /** When true, the line sits inside the sticky identity band (desktop). */
  embeddedInBand,
}: {
  patient: Patient
  state: PatientClinicalContextState
  embeddedInBand: boolean
}) {
  const { loading, vitals, problems, history, allergies, failed } = state
  const allergiesUnreadable = failed.includes('allergies')
  const otherPartsUnreadable = failed.some((f) => f !== 'allergies')

  const alertLevels =
    vitals != null
      ? vitalAlertLevels(vitals, {
          birthDate: patient.birthDate,
          sex: patient.gender,
          pregnant: state.hasOngoingPregnancy,
        })
      : new Map<string, AlertLevel>()
  const abnormal = listAbnormalVitals(vitals, alertLevels)
  const allergyNames =
    allergies.length > 0
      ? allergies.map((a) => (a.reaction ? `${a.allergenLabel} (${a.reaction})` : a.allergenLabel))
      : patient.allergiesSummary?.trim()
        ? [patient.allergiesSummary.trim()]
        : []
  const hasLine =
    loading ||
    failed.length > 0 ||
    allergyNames.length > 0 ||
    problems.length > 0 ||
    history.length > 0 ||
    abnormal.length > 0

  if (!hasLine) return null

  return (
    <div
      className={`flex flex-wrap items-baseline gap-x-6 gap-y-2 text-sm text-ink ${embeddedInBand ? 'mt-3' : ''}`}
    >
      {loading ? <ContextSkeleton /> : null}
      {allergiesUnreadable ? (
        <p role="alert" className="flex items-start gap-1 font-semibold text-alert">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          <span>{S.patient.stripAllergyUnreadable}</span>
        </p>
      ) : null}
      {otherPartsUnreadable ? (
        <p role="alert" className="flex items-start gap-1 font-semibold text-warn">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          <span>{S.patient.stripIncomplete}</span>
        </p>
      ) : null}
      {allergyNames.length > 0 ? (
        <ClinicalGroup label={S.patient.allergies}>
          {allergyNames.map((name, i) => (
            <li key={`${name}-${i}`} className="font-semibold break-words text-alert">
              {name}
              {separator(i, allergyNames.length)}
            </li>
          ))}
        </ClinicalGroup>
      ) : null}
      {problems.length > 0 ? (
        <ClinicalGroup label={S.patient.stripProblems}>
          {problems.map((p, i) => (
            <li key={`${p.conceptCode}:${p.code}`} className="break-words">
              {p.label}
              {p.icd10 ? <span className="text-muted tabular-nums"> {p.icd10}</span> : null}
              {separator(i, problems.length)}
            </li>
          ))}
        </ClinicalGroup>
      ) : null}
      {history.length > 0 ? (
        <ClinicalGroup label={S.history.stripPrefix}>
          {history.map((h, i) => (
            <li key={`${h.conceptCode}:${h.code}`} className="break-words">
              {h.label}
              {separator(i, history.length)}
            </li>
          ))}
        </ClinicalGroup>
      ) : null}
      {abnormal.length > 0 ? (
        <ClinicalGroup label={S.patient.stripVitals}>
          {abnormal.map((line, i) => {
            const critical = line.level === 'critical'
            const Icon = critical ? AlertOctagon : AlertTriangle
            return (
              <li
                key={line.text}
                className={`inline-flex items-center gap-1 font-semibold tabular-nums ${
                  critical ? 'text-alert' : 'text-warn'
                }`}
              >
                <Icon size={16} aria-hidden />
                {line.text}
                <span className="font-normal">
                  ({critical ? S.encounter.levelCritical : S.encounter.levelWarning})
                </span>
                {separator(i, abnormal.length)}
              </li>
            )
          })}
        </ClinicalGroup>
      ) : null}
    </div>
  )
}

/** Structured allergy count for the identity flag when the read succeeded. */
export function clinicalContextAllergyCount(state: PatientClinicalContextState): number {
  return state.failed.includes('allergies') ? 0 : state.allergies.length
}
