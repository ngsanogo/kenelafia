import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { ClinicalTimelineEntry } from '@/repo/clinicalTimeline'
import { clinicalTimeline } from '@/repo/clinicalTimeline'
import { encounterListAccessForSession } from '@/repo/clinical'
import type { UnifiedTimelineTarget } from '@/repo/unifiedClinicalTimeline'
import type { SharedRecord } from '@kenelafia/api-contract'
import { SharedRecordPanel } from '@/ecosystem/SharedRecordPanel'
import { PatientHistoryPanel } from '../PatientHistoryPanel'
import { PatientProblemsPanel } from '../PatientProblemsPanel'
import { PatientProceduresPanel } from '../PatientProceduresPanel'
import { PatientImmunizationsPanel } from '../PatientImmunizationsPanel'
import { ClinicalTimeline } from '../ClinicalTimeline'

export function PatientDetailClinicalTab({
  rt,
  session,
  site,
  patient,
  pregnancyDossier,
  loadShared,
  askShared,
  onRecordChanged,
  onOpenEncounter,
  onNavigateTarget,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  patient: Patient
  pregnancyDossier?: (p: Patient, onRecordChanged: () => void) => React.ReactNode
  loadShared: () => Promise<SharedRecord>
  askShared: (reason: string) => Promise<unknown>
  /** A panel wrote what the identity band shows. */
  onRecordChanged: () => void
  onOpenEncounter: (entry: ClinicalTimelineEntry, patient: Patient) => void
  onNavigateTarget: (target: UnifiedTimelineTarget) => void
}) {
  const openEncounterById = (encounterId: string) => {
    void clinicalTimeline(rt.db, rt.repos, patient.id, encounterListAccessForSession(session)).then(
      (entries) => {
        const entry = entries.find((e) => e.encounter.id === encounterId)
        if (entry) onOpenEncounter(entry, patient)
      },
    )
  }

  return (
    <>
      {sessionCan(session, 'clinical:read') ? (
        <SharedRecordPanel load={loadShared} ask={askShared} />
      ) : null}
      {/* Pregnancy detail first: calendar / carnet / visits belong with the slower clinical lists
, not under the start-care CTA on Résumé. */}
      {pregnancyDossier ? pregnancyDossier(patient, onRecordChanged) : null}
      {sessionCan(session, 'clinical:read') ? (
        <PatientHistoryPanel rt={rt} patientId={patient.id} onOpenEncounter={openEncounterById} />
      ) : null}
      {sessionCan(session, 'clinical:read') ? (
        <PatientProblemsPanel
          rt={rt}
          session={session}
          patientId={patient.id}
          onChanged={onRecordChanged}
          onOpenEncounter={openEncounterById}
        />
      ) : null}
      {sessionCan(session, 'clinical:read') ? (
        <PatientProceduresPanel rt={rt} session={session} patientId={patient.id} />
      ) : null}
      {sessionCan(session, 'clinical:read') ? (
        <PatientImmunizationsPanel rt={rt} session={session} patient={patient} />
      ) : null}
      {sessionCan(session, 'clinical:read') ? (
        <ClinicalTimeline
          rt={rt}
          session={session}
          site={site}
          patient={patient}
          onOpenEncounter={(e) => onOpenEncounter(e, patient)}
          onNavigateTarget={onNavigateTarget}
        />
      ) : null}
    </>
  )
}
