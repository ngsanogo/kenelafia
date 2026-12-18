import { useEffect, useRef, useState } from 'react'
import { PatientList } from '@/ui/patient/PatientList'
import { PatientForm } from '@/ui/patient/PatientForm'
import { PatientDetail } from '@/ui/patient/PatientDetail'
import { LabourWardBoard } from '@/ui/delivery/LabourWardBoard'
import { PregnancySection } from '@/ui/patient/PregnancySection'
import { ClinicalProgramsSection } from '@/ui/patient/ClinicalProgramsSection'
import { EncounterScreen } from '@/ui/patient/EncounterScreen'
import { programIdFromEncounterType } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import { localCodeOf } from '@kenelafia/domain/coding'
import { checkInAppointment } from '@/repo/appointments'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import { clinicalTimeline, resumableVisit, type ClinicalTimelineEntry } from '@/repo/clinicalTimeline'
import { encounterListAccessForSession } from '@/repo/clinical'
import { resolveMerged } from '@/repo/patients'
import type { Appointment, Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'
import type { ChartTabId } from '@/ui/patient/chartTabs'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import { sessionCan } from '@/auth/session'

/**
 * Core "patients" module screen. The only module with sub-navigation: it has its own
 * mini-router (list → chart → consultation). The shell (Workspace) ignores this sub-navigation
 * entirely; it only knows the "patients" tab.
 */
type DossierView =
  | { name: 'list' }
  | { name: 'labour-ward' }
  | { name: 'patient'; id: string; tab?: ChartTabId }
  | { name: 'patient-new' }
  | { name: 'patient-edit'; patient: Patient }
  | {
      name: 'encounter-new'
      patient: Patient
      programId: ProgramId
      pregnancy?: Pregnancy
      appointmentId?: string
    }
  | {
      name: 'encounter'
      patient: Patient
      pregnancy?: Pregnancy
      encounter: Encounter
      programId: ProgramId
    }

/** Initial view derived from cross-cutting intent received on mount (deep-link from Home/Agenda). */
function initialView(intent: ModuleScreenProps['intent']): DossierView {
  if (intent?.kind === 'open-patient') {
    return { name: 'patient', id: intent.patientId, tab: intent.tab }
  }
  // start-appointment: open patient detail while mount effect does check-in
  // then switch to consultation (avoids a list flash).
  if (intent?.kind === 'start-appointment') return { name: 'patient', id: intent.patient.id }
  return { name: 'list' }
}

export function PatientsScreen({ rt, session, site, intent, nav }: ModuleScreenProps) {
  const [view, setView] = useState<DossierView>(() => initialView(intent))

  async function startProgram(patient: Patient, programId: ProgramId, appointmentId?: string) {
    const pregnancy =
      programId === 'cpn'
        ? ((await getCurrentPregnancy(rt.db, rt.repos, patient.id)) ?? undefined)
        : undefined
    setView({ name: 'encounter-new', patient, programId, pregnancy, appointmentId })
  }

  async function startFromAppointment(appointment: Appointment, patient: Patient, programId: ProgramId) {
    if (appointment.status === 'booked') {
      await checkInAppointment(rt.db, rt.repos, appointment.id, session.ctx)
    }
    await startProgram(patient, programId, appointment.id)
  }

  function openEncounterFromTimeline(
    entry: ClinicalTimelineEntry,
    patient: Patient,
    pregnancy?: Pregnancy,
  ) {
    setView({
      name: 'encounter',
      patient,
      pregnancy,
      encounter: entry.encounter,
      programId: entry.programId,
    })
  }

  // Deep link "start from appointment": check-in + pregnancy before opening consultation.
  // Mount effect (deps []): the screen remounts on each tab entry (conditional render + Workspace
  // key), so intent is read once per entry. The `consumed` guard makes this idempotent: check-in is
  // an audited write, and React StrictMode double-invokes mount effects in dev — without the guard,
  // the appointment would be "checked in" twice. The ref resets on each real mount, so it still
  // re-triggers on a new tab entry.
  const consumed = useRef(false)
  useEffect(() => {
    if (consumed.current) return
    consumed.current = true
    if (intent?.kind === 'start-appointment') {
      void startFromAppointment(intent.appointment, intent.patient, intent.programId)
      return
    }
    if (intent?.kind === 'open-patient' && intent.resumeVisit && !intent.encounterId) {
      void (async () => {
        // The chip: back into this clinician's visit still in progress, else the chart (shown).
        const patient = await resolveMerged(rt.repos, intent.patientId)
        const open = patient
          ? await resumableVisit(
              rt.db,
              rt.repos,
              patient.id,
              session.ctx.userId,
              encounterListAccessForSession(session),
            )
          : undefined
        if (!patient || !open) return
        const preg = await getCurrentPregnancy(rt.db, rt.repos, patient.id)
        openEncounterFromTimeline(open, patient, preg ?? undefined)
      })()
      return
    }
    if (intent?.kind === 'open-patient' && intent.encounterId) {
      void (async () => {
        const patient = await resolveMerged(rt.repos, intent.patientId)
        if (!patient) {
          setView({ name: 'patient', id: intent.patientId, tab: intent.tab })
          return
        }
        const entries = await clinicalTimeline(
          rt.db,
          rt.repos,
          patient.id,
          encounterListAccessForSession(session),
        )
        const entry = entries.find((e) => e.encounter.id === intent.encounterId)
        if (!entry) {
          setView({ name: 'patient', id: intent.patientId, tab: intent.tab ?? 'documents' })
          return
        }
        const preg = await getCurrentPregnancy(rt.db, rt.repos, patient.id)
        openEncounterFromTimeline(entry, patient, preg ?? undefined)
      })()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (view.name === 'list') {
    return (
      <PatientList
        rt={rt}
        session={session}
        onOpen={(id) => setView({ name: 'patient', id })}
        // Offered only to who can finish it: a cashier filling the whole form would meet the role
        // refusal only on save.
        onNew={sessionCan(session, 'patient:write') ? () => setView({ name: 'patient-new' }) : undefined}
        // Labour ward is maternity on the patients module; the board reads deliveries.
        onLabourWard={
          sessionCan(session, 'clinical:read') ? () => setView({ name: 'labour-ward' }) : undefined
        }
      />
    )
  }

  if (view.name === 'labour-ward') {
    return (
      <LabourWardBoard
        rt={rt}
        session={session}
        onBack={() => setView({ name: 'list' })}
        onOpenPatient={(id) => setView({ name: 'patient', id, tab: 'delivery' })}
      />
    )
  }

  if (view.name === 'patient') {
    return (
      <PatientDetail
        rt={rt}
        session={session}
        site={site}
        nav={nav}
        patientId={view.id}
        initialTab={view.tab}
        onEdit={(patient) => setView({ name: 'patient-edit', patient })}
        onBack={() => setView({ name: 'list' })}
        onOpenPatient={(id) => setView({ name: 'patient', id })}
        onStartAppointment={(a, p, programId) => void startFromAppointment(a, p, programId)}
        onStartProgram={(p, programId) => void startProgram(p, programId)}
        onOpenEncounter={(entry, patient) => {
          void getCurrentPregnancy(rt.db, rt.repos, patient.id).then((preg) =>
            openEncounterFromTimeline(entry, patient, preg ?? undefined),
          )
        }}
        clinical={(patient, onRecordChanged) => (
          <div className="flex flex-col gap-8">
            <ClinicalProgramsSection
              rt={rt}
              session={session}
              patient={patient}
              onStartProgram={(programId, pregnancy) =>
                setView({ name: 'encounter-new', patient, programId, pregnancy })
              }
            />
            {/* Résumé: open/close pregnancy only — calendar, carnet, visits and history live on
                Dossier. */}
            <PregnancySection
              rt={rt}
              session={session}
              patient={patient}
              depth="summary"
              onChanged={onRecordChanged}
              onOpenEncounter={(encounter, pregnancy) =>
                setView({
                  name: 'encounter',
                  patient,
                  pregnancy,
                  encounter,
                  programId: programIdFromEncounterType(localCodeOf(encounter.type)),
                })
              }
            />
          </div>
        )}
        pregnancyDossier={(patient, onRecordChanged) => (
          <PregnancySection
            rt={rt}
            session={session}
            patient={patient}
            depth="full"
            onChanged={onRecordChanged}
            onOpenEncounter={(encounter, pregnancy) =>
              setView({
                name: 'encounter',
                patient,
                pregnancy,
                encounter,
                programId: programIdFromEncounterType(localCodeOf(encounter.type)),
              })
            }
          />
        )}
      />
    )
  }

  if (view.name === 'encounter-new') {
    return (
      <EncounterScreen
        key={`new-${view.programId}-${view.appointmentId ?? view.pregnancy?.id ?? view.patient.id}`}
        rt={rt}
        session={session}
        nav={nav}
        patient={view.patient}
        pregnancy={view.pregnancy}
        programId={view.programId}
        sourceAppointmentId={view.appointmentId}
        onBack={() => setView({ name: 'patient', id: view.patient.id })}
        onDone={() => setView({ name: 'patient', id: view.patient.id })}
      />
    )
  }

  if (view.name === 'encounter') {
    return (
      <EncounterScreen
        key={view.encounter.id}
        rt={rt}
        session={session}
        nav={nav}
        patient={view.patient}
        pregnancy={view.pregnancy}
        initialEncounter={view.encounter}
        programId={view.programId}
        onBack={() => setView({ name: 'patient', id: view.patient.id })}
        onDone={() => setView({ name: 'patient', id: view.patient.id })}
      />
    )
  }

  if (view.name === 'patient-new') {
    return (
      <PatientForm
        nationalIdName={site.nationalIdName}
        rt={rt}
        session={session}
        onSaved={(p) => setView({ name: 'patient', id: p.id })}
        onOpenExisting={(id) => setView({ name: 'patient', id })}
        onCancel={() => setView({ name: 'list' })}
      />
    )
  }

  // view.name === 'patient-edit'
  return (
    <PatientForm
      nationalIdName={site.nationalIdName}
      rt={rt}
      session={session}
      patient={view.patient}
      onSaved={(p) => setView({ name: 'patient', id: p.id })}
      onOpenExisting={(id) => setView({ name: 'patient', id })}
      onCancel={() => setView({ name: 'patient', id: view.patient.id })}
    />
  )
}
