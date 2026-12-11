import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { ClinicalTimelineEntry } from '@/repo/clinicalTimeline'
import type { UnifiedTimelineTarget } from '@/repo/unifiedClinicalTimeline'
import { countActivePatientAllergies } from '@/repo/allergies'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { PatientAllergiesPanel } from '../PatientAllergiesPanel'
import { ChartOverview } from '../ChartOverview'
import { ClinicalTimeline } from '../ClinicalTimeline'
import { PatientSummaryBanner } from '../PatientSummaryBanner'
import { PathwaySection } from '../PathwaySection'
import { PatientTrendsPanel } from '../PatientTrendsPanel'
import { VISIT_LAUNCHER_ID } from './scrollToVisitLauncher'

export function PatientDetailResumeTab({
  rt,
  session,
  site,
  patient,
  clinical,
  onAllergyCountChange,
  onOpenEncounter,
  onNavigateTarget,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  patient: Patient
  clinical?: (p: Patient) => React.ReactNode
  onAllergyCountChange: (n: number) => void
  onOpenEncounter: (entry: ClinicalTimelineEntry, patient: Patient) => void
  onNavigateTarget: (target: UnifiedTimelineTarget) => void
}) {
  const directivesNote = patient.advanceDirectivesSummary?.trim()

  return (
    <>
      {/* Read in ten seconds, most decisive first: allergies, active problems, current
          treatments, the last visit — then the measures, the programmes and the trends. */}
      {sessionCan(session, 'clinical:read') && directivesNote ? (
        <Alert tone="warn" role="status">
          <p className="font-semibold text-ink">{S.patient.advanceDirectivesAlert}</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{directivesNote}</p>
        </Alert>
      ) : null}
      {sessionCan(session, 'clinical:read') ? (
        <PatientAllergiesPanel
          rt={rt}
          session={session}
          patientId={patient.id}
          onChanged={() => {
            void countActivePatientAllergies(rt.db, rt.repos, patient.id).then(onAllergyCountChange)
          }}
        />
      ) : null}
      {sessionCan(session, 'clinical:read') ? (
        <ChartOverview rt={rt} session={session} patient={patient} />
      ) : null}
      <PatientSummaryBanner rt={rt} patient={patient} />
      {/* Visit launcher on the overview: the clinician sees who the person is, then starts care
          without hunting a second tab. Header "Démarrer" scrolls here. */}
      {clinical ? <div id={VISIT_LAUNCHER_ID}>{clinical(patient)}</div> : null}
      {sessionCan(session, 'clinical:read') ? (
        <ClinicalTimeline
          rt={rt}
          session={session}
          site={site}
          patient={patient}
          compact
          onOpenEncounter={(e) => onOpenEncounter(e, patient)}
          onNavigateTarget={onNavigateTarget}
        />
      ) : null}
      {/* Where the patient stands in each open programme — above the trends, because "high risk
          since 12 March" changes how everything below it is read. */}
      <PathwaySection rt={rt} session={session} patientId={patient.id} />
      {sessionCan(session, 'clinical:read') ? (
        <PatientTrendsPanel rt={rt} session={session} patient={patient} />
      ) : null}
    </>
  )
}
